/**
 * ledger.js — the leaf ledger. A WOTS+ leaf that signs two different messages gives its key away,
 * so every leaf signs at most once, ever. This file is the only caller of wotsSign.
 *
 * WRITE-AHEAD RULE. Before a signature exists anywhere, "leaf N is used" is written to:
 *   1. SQLite (table leaf_ledger, committed with synchronous = FULL, so it survives a power cut), and
 *   2. the macOS Keychain (secret "leaf_ledger": the next free leaf of every tree, a second copy that
 *      outlives a lost or restored database).
 * Only then is the signature computed and returned. A crash anywhere after step 1 burns the leaf
 * (it is never offered again, even though nothing was signed or sent); that is the safe direction.
 * If the Keychain copy cannot be written, nothing is signed.
 *
 * The next leaf of a tree is the largest of: one past the highest leaf used in SQLite, the floor
 * kept in SQLite (raised by a restore), the Keychain copy, and the vault's own counter on-chain.
 *
 * Trees are keyed by the WOTS+ public seed, not by the vault: the same phrase on two chains makes
 * the same trees, so a leaf used on one chain is used on every chain.
 *
 * Regions: "main" = main-tree leaves 0..4079 (any batch), "reserved" = 4080..4095 (regrow and
 * guardian settings only), "guardian" = the guardian tree, 0..4095.
 */
import { wotsSign, toHex, LEAVES, RESERVED_START, KIND_MAIN, KIND_GUARDIAN } from "./wots.js";
import { KEYCHAIN } from "../platform.js";

export const MIGRATIONS = [
  "CREATE TABLE leaf_ledger (tree TEXT NOT NULL, leaf INTEGER NOT NULL, state TEXT NOT NULL, purpose TEXT NOT NULL, digest TEXT, chain TEXT, vault TEXT, tx TEXT, at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (tree, leaf))",
  "CREATE TABLE leaf_floor (tree TEXT PRIMARY KEY, next INTEGER NOT NULL, why TEXT NOT NULL, at INTEGER NOT NULL)",
  // "mirror": set once the Keychain copy has been written; from then on an empty read means a locked Keychain.
  "CREATE TABLE leaf_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

export const REGIONS = {
  main: { kind: KIND_MAIN, start: 0, end: RESERVED_START },
  reserved: { kind: KIND_MAIN, start: RESERVED_START, end: LEAVES },
  guardian: { kind: KIND_GUARDIAN, start: 0, end: LEAVES },
};

export class LeafError extends Error { constructor(code, message) { super(message); this.code = code; } }

/** The id of one region of one tree: "<first 16 hex of the public seed>/<kind>/<epoch>/<region>". */
export function treeId({ pubSeed, epoch, region }) {
  const R = REGIONS[region];
  if (!R) throw new LeafError("E_BAD_REQUEST", "unknown leaf region");
  if (!Number.isInteger(epoch) || epoch < 0 || epoch >= 2 ** 32) throw new LeafError("E_BAD_REQUEST", "bad tree epoch");
  return `${toHex(pubSeed).slice(2, 18)}/${R.kind}/${epoch}/${region}`;
}

/**
 * hooks (tests only): afterSqlite(leaf) runs once SQLite holds the claim, afterWriteAhead(leaf) once the
 * Keychain does too; both run before the signature is made (a crash at either must burn the leaf); now().
 */
export function createLedger({ db, keys, hooks = {} }) {
  const now = hooks.now || Date.now;
  db.migrate("leaf", MIGRATIONS);

  const SECRET = "leaf_ledger";
  async function readMirror() {
    const raw = await keys.getSecret(SECRET);
    if (!raw) return null;
    try { const j = JSON.parse(raw); return j && typeof j === "object" ? j : {}; } catch { return {}; }
  }
  /** Has this Mac ever written the Keychain copy? Then an empty read means "locked", not "none". */
  const mirrorExpected = () => !!db.get("SELECT 1 AS x FROM leaf_meta WHERE key = 'mirror'");

  function localNext(tree, R) {
    const used = db.get("SELECT MAX(leaf) AS m FROM leaf_ledger WHERE tree = ?", tree)?.m;
    const floor = db.get("SELECT next FROM leaf_floor WHERE tree = ?", tree)?.next;
    return Math.max(R.start, used == null ? 0 : used + 1, floor || 0);
  }

  /** The next leaf this Mac may use in a region (without the on-chain counter). */
  async function next(scope) {
    const R = REGIONS[scope.region];
    const tree = treeId(scope);
    const mirror = (await readMirror()) || {};
    return Math.max(localNext(tree, R), Number(mirror[tree]) || 0);
  }

  /** Raise a region's floor (a restore: the on-chain counter plus a safety gap). Never lowers it. */
  async function raiseFloor(scope, value, why) {
    const R = REGIONS[scope.region];
    const tree = treeId(scope);
    const v = Math.min(R.end, Math.max(R.start, Math.floor(value)));
    const cur = db.get("SELECT next FROM leaf_floor WHERE tree = ?", tree)?.next || 0;
    if (v > cur) db.run("INSERT INTO leaf_floor (tree, next, why, at) VALUES (?, ?, ?, ?) ON CONFLICT(tree) DO UPDATE SET next = excluded.next, why = excluded.why, at = excluded.at", tree, v, String(why || "restore").slice(0, 80), now());
    await writeMirror(tree, v);
    return next(scope);
  }

  async function writeMirror(tree, value) {
    const m = await readMirror();
    if (m === null && mirrorExpected()) throw new LeafError("E_KEYCHAIN", `The ${KEYCHAIN} copy of the leaf ledger could not be read. Unlock the ${KEYCHAIN} and try again; nothing was signed.`);
    const merged = { ...(m || {}) };
    if ((Number(merged[tree]) || 0) >= value) return;
    merged[tree] = value;
    try { await keys.setSecret(SECRET, JSON.stringify(merged)); }
    catch { throw new LeafError("E_KEYCHAIN", `The leaf could not be written to the ${KEYCHAIN}, so nothing was signed. That leaf is spent; the next one will be used.`); }
    db.run("INSERT OR IGNORE INTO leaf_meta (key, value) VALUES ('mirror', '1')");
  }

  /**
   * The one way to sign. Picks the next leaf (at least `minLeaf`, the vault's on-chain counter),
   * writes it down in SQLite and the Keychain, and only then signs `digest` (or `digestFor(leaf)`)
   * with it. Calls run one at a time.
   * → { leaf, sig: Uint8Array[67] }
   */
  const signOnce = (o) => { const p = queue.then(() => signOnceNow(o)); queue = p.catch(() => {}); return p; };
  let queue = Promise.resolve();
  async function signOnceNow({ seed, pubSeed, epoch, region, minLeaf = 0, digest, digestFor, purpose, chain = null, vault = null }) {
    const R = REGIONS[region];
    if (!R) throw new LeafError("E_BAD_REQUEST", "unknown leaf region");
    const tree = treeId({ pubSeed, epoch, region });
    const mirror = (await readMirror());
    if (mirror === null && mirrorExpected()) throw new LeafError("E_KEYCHAIN", `The ${KEYCHAIN} copy of the leaf ledger could not be read. Unlock the ${KEYCHAIN} and try again; nothing was signed.`);
    const leaf = Math.max(localNext(tree, R), Number(mirror?.[tree]) || 0, Math.floor(minLeaf) || 0);
    if (leaf >= R.end) throw new LeafError("E_NO_LEAVES", region === "main" ? "This tree has no signing leaves left. Regrow it first." : "No leaves are left in this part of the tree.");
    // The digest may name the leaf (the vault's execute digest does), so it is made once the leaf is chosen.
    if (typeof digestFor === "function") digest = digestFor(leaf);
    if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new LeafError("E_BAD_REQUEST", "a digest is 32 bytes");

    // 1. SQLite, durably. The primary key makes a second claim on the same leaf fail here.
    db.exec("PRAGMA synchronous = FULL");
    try {
      db.tx(() => {
        db.run("INSERT INTO leaf_ledger (tree, leaf, state, purpose, digest, chain, vault, at, updated_at) VALUES (?, ?, 'claimed', ?, ?, ?, ?, ?, ?)", tree, leaf, String(purpose || "sign").slice(0, 40), toHex(digest), chain, vault, now(), now());
      });
    } catch (e) {
      throw new LeafError("E_LEAF_TAKEN", "That leaf was already used; nothing was signed. " + (e?.message || ""));
    } finally { db.exec("PRAGMA synchronous = NORMAL"); }
    await hooks.afterSqlite?.(leaf);
    // 2. The Keychain copy. A failure leaves the leaf burnt in SQLite and signs nothing.
    await writeMirror(tree, leaf + 1);
    await hooks.afterWriteAhead?.(leaf);
    // 3. Only now: the signature.
    const sig = wotsSign(seed, pubSeed, R.kind, epoch, leaf, digest);
    db.run("UPDATE leaf_ledger SET state = 'signed', updated_at = ? WHERE tree = ? AND leaf = ?", now(), tree, leaf);
    return { leaf, sig };
  }

  /** Record what happened to a signed leaf: "sent" (with the tx), "failed" (still spent), "confirmed". */
  function mark(scope, leaf, state, tx = null) {
    if (!["sent", "failed", "confirmed"].includes(state)) throw new LeafError("E_BAD_REQUEST", "bad state");
    db.run("UPDATE leaf_ledger SET state = ?, tx = COALESCE(?, tx), updated_at = ? WHERE tree = ? AND leaf = ?", state, tx, now(), treeId(scope), leaf);
  }

  /** Every leaf used in a region, oldest first: { leaf, state, purpose, chain, tx, at }. No secrets. */
  const used = (scope) => db.all("SELECT leaf, state, purpose, chain, tx, at FROM leaf_ledger WHERE tree = ? ORDER BY leaf", treeId(scope));

  return { next, raiseFloor, signOnce, mark, used };
}
