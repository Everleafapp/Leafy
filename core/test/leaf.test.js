/**
 * The Leaf Vault signer against the contracts' test vectors (copied from the contracts' reference
 * model into fixtures/leaf-vectors), the 24-word phrase, and the write-ahead leaf ledger, including
 * a crash in the middle of a signature.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { keccak_256 } from "@noble/hashes/sha3.js";

const here = dirname(fileURLToPath(import.meta.url));
process.env.LEAFY_KEYCHAIN = "memory";
const W = await import("../src/leaf/wots.js");
const D = await import("../src/leaf/digest.js");
const { buildLeaves } = await import("../src/leaf/tree.js");
const { createLedger, treeId } = await import("../src/leaf/ledger.js");
const seedMod = await import("../src/leaf/seed.js");
const { openDb } = await import("../src/db.js");

const V = (n) => JSON.parse(readFileSync(join(here, "fixtures", "leaf-vectors", n + ".json"), "utf8"));
const wots = V("wots"), dig = V("digest"), tree = V("tree");
const h = (x) => W.toHex(x);
const b = (x) => W.fromHex(x, 32);
const callsOf = (list) => list.map((c) => ({ to: c.target, value: c.value, data: c.data }));

test("vectors: parameters match the contracts' (n 32, w 16, 67 chains, height 12, reserved from 4080)", () => {
  assert.deepEqual(wots.params, { n: W.N, w: W.W, len1: W.LEN1, len2: W.LEN2, len: W.LEN, height: W.HEIGHT, reservedStart: W.RESERVED_START });
});

test("vectors: keccak256", () => {
  for (const k of wots.keccak) assert.equal(h(W.keccak(W.fromHex(k.in))), k.out);
});

test("vectors: public seed, derivation labels, leaf keys, digits, signatures and leaf hashes", () => {
  assert.equal(h(W.pubSeedOf(b(wots.seed))), wots.pubSeed);
  const ps = b(wots.pubSeed);
  for (const c of wots.cases) {
    const s = b(c.seed);
    assert.equal(W.leafLabel(c.kind, c.epoch, c.leaf), c.label, "the label is fixed forever");
    assert.equal(h(W.leafKey(s, c.kind, c.epoch, c.leaf)), c.leafKey);
    assert.deepEqual(W.digits(b(c.digest)), c.digits);
    const sig = W.wotsSign(s, ps, c.kind, c.epoch, c.leaf, b(c.digest));
    assert.deepEqual(sig.map(h), c.sig, c.label);
    assert.equal(h(W.wotsLeaf(s, ps, c.kind, c.epoch, c.leaf)), c.leafHash);
    assert.equal(h(W.leafFromSig(sig, ps, c.kind, c.epoch, c.leaf, b(c.digest))), c.leafHash, "the signature recovers the leaf");
  }
});

test("vectors: call hashes, the execute and recover digests", () => {
  assert.equal(h(D.CALL_TAG), dig.tags.call);
  assert.equal(h(D.EXECUTE_TAG), dig.tags.execute);
  assert.equal(h(D.RECOVER_TAG), dig.tags.recover);
  const calls = callsOf(dig.calls);
  assert.deepEqual(calls.map((c) => h(D.callHash(c))), dig.callHashes);
  assert.equal(h(D.callsHash(calls)), dig.callsHash);
  assert.equal(h(D.callsHash([])), dig.emptyCallsHash);
  assert.equal(h(D.execDigest({ ...dig.exec, calls })), dig.exec.digest);
  assert.equal(h(D.recoverDigest(dig.recover)), dig.recover.digest);
});

test("vectors: the full 4,096-leaf tree (built on worker threads), its root, leaves, paths and a signed execute", async () => {
  const seed = b(tree.seed), ps = b(tree.pubSeed);
  const leaves = await buildLeaves({ seed, pubSeed: ps, kind: tree.kind, epoch: tree.epoch });
  for (const [i, v] of Object.entries(tree.leaves)) assert.equal(h(leaves[Number(i)]), v, "leaf " + i);
  const levels = W.buildLevels(leaves, ps, tree.kind, tree.epoch);
  assert.equal(h(levels[W.HEIGHT][0]), tree.root);
  for (const [i, p] of Object.entries(tree.paths)) {
    assert.deepEqual(W.authPath(levels, Number(i)).map(h), p, "path " + i);
    assert.equal(h(W.rootFromPath(leaves[Number(i)], Number(i), p.map(b), ps, tree.kind, tree.epoch)), tree.root);
  }
  const s = tree.signed;
  const dg = D.execDigest({ chainId: 99901, vault: dig.exec.vault, epoch: 0, leafIndex: s.leafIndex, calls: callsOf(dig.calls), maxRelayFee: "1000000000000000", deadline: 1900000000 });
  assert.equal(h(dg), s.digest);
  assert.deepEqual(W.wotsSign(seed, ps, 0, 0, s.leafIndex, dg).map(h), s.sig);
  assert.equal(h(W.leafFromSig(s.sig.map(b), ps, 0, 0, s.leafIndex, dg)), h(leaves[s.leafIndex]));
});

test("the 24-word phrase: 256 bits of entropy are the seed; anything else is refused", () => {
  const p = seedMod.newLeafPhrase();
  assert.equal(p.split(" ").length, 24);
  assert.equal(seedMod.isLeafPhrase(p), true);
  const s = seedMod.phraseToSeed("  " + p.toUpperCase().replace(/ /g, "   ") + " ");
  assert.equal(s.length, 32);
  assert.deepEqual(s, seedMod.phraseToSeed(p));
  const twelve = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  assert.equal(seedMod.isLeafPhrase(twelve), false, "12 words are the trading phrase, not this one");
  assert.throws(() => seedMod.phraseToSeed(p.replace(/\S+$/, "zoo")));
  const all = "abandon ".repeat(23) + "art";
  assert.equal(h(seedMod.phraseToSeed(all)), "0x" + "00".repeat(32));
});

/* ───────────── the ledger ───────────── */

function memKeys() {
  const m = new Map();
  let fail = false;
  return {
    m, setFail: (v) => { fail = v; },
    getSecret: async (n) => m.get(n) || null,
    setSecret: async (n, v) => { if (fail) throw new Error("keychain write failed"); m.set(n, v); return true; },
  };
}
const SEED = b(tree.seed), PS = b(tree.pubSeed);
const digestOf = (s) => keccak_256(new TextEncoder().encode(s));

test("ledger: a leaf is written to SQLite and the Keychain before its signature exists, and never signs twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "el-led-"));
  const db = openDb(join(dir, "t.db"));
  const keys = memKeys();
  const seen = [];
  const ledger = createLedger({ db, keys, hooks: {
    afterSqlite: (leaf) => seen.push(["sqlite", leaf, db.get("SELECT state FROM leaf_ledger WHERE leaf = ?", leaf)?.state, keys.m.get("leaf_ledger") || null]),
    afterWriteAhead: (leaf) => seen.push(["keychain", leaf, JSON.parse(keys.m.get("leaf_ledger"))[treeId({ pubSeed: PS, epoch: 0, region: "main" })]]),
  } });
  try {
    const a = await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("one"), purpose: "test" });
    assert.equal(a.leaf, 0);
    assert.deepEqual(seen, [["sqlite", 0, "claimed", null], ["keychain", 0, 1]], "SQLite first, then the Keychain, then the signature");
    assert.equal(h(W.leafFromSig(a.sig, PS, 0, 0, 0, digestOf("one"))), tree.leaves["0"]);
    // The same digest again still takes a new leaf: a leaf never signs twice, not even the same thing.
    const b2 = await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("one"), purpose: "test" });
    assert.equal(b2.leaf, 1);
    // Ten at once: ten different leaves.
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("m" + i), purpose: "test" })));
    assert.deepEqual(many.map((x) => x.leaf).sort((x, y) => x - y), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // The vault's own counter wins when it is ahead (skip-forward is allowed on-chain).
    const c = await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", minLeaf: 40, digest: digestOf("c"), purpose: "test" });
    assert.equal(c.leaf, 40);
    assert.equal(await ledger.next({ pubSeed: PS, epoch: 0, region: "main" }), 41);
    // Regions are kept apart; a reserved leaf starts at 4080. Another epoch is another tree.
    assert.equal((await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "reserved", digest: digestOf("r"), purpose: "regrow" })).leaf, 4080);
    assert.equal((await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 1, region: "main", digest: digestOf("e1"), purpose: "test" })).leaf, 0);
    // The last signing leaf is 4079; after it the tree refuses.
    await ledger.raiseFloor({ pubSeed: PS, epoch: 2, region: "main" }, 4079, "test");
    assert.equal((await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 2, region: "main", digest: digestOf("last"), purpose: "test" })).leaf, 4079);
    await assert.rejects(ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 2, region: "main", digest: digestOf("none"), purpose: "test" }), (e) => e.code === "E_NO_LEAVES");
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("ledger: no Keychain copy, no signature (the leaf is spent anyway); a locked Keychain stops signing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "el-led-"));
  const db = openDb(join(dir, "t.db"));
  const keys = memKeys();
  const ledger = createLedger({ db, keys });
  try {
    await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("a"), purpose: "t" });
    keys.setFail(true);
    await assert.rejects(ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("b"), purpose: "t" }), (e) => e.code === "E_KEYCHAIN");
    assert.equal(db.get("SELECT state FROM leaf_ledger WHERE leaf = 1").state, "claimed", "leaf 1 is burnt, never signed");
    keys.setFail(false);
    assert.equal((await ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("c"), purpose: "t" })).leaf, 2);
    // A Keychain that reads empty after this Mac has written to it is locked, not empty: nothing is signed.
    const saved = keys.m.get("leaf_ledger");
    keys.m.delete("leaf_ledger");
    await assert.rejects(ledger.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("d"), purpose: "t" }), (e) => e.code === "E_KEYCHAIN");
    keys.m.set("leaf_ledger", saved);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("ledger: a database restored from an old backup still never reuses a leaf (the Keychain copy is ahead)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "el-led-"));
  const keys = memKeys();
  try {
    const db1 = openDb(join(dir, "a.db"));
    const l1 = createLedger({ db: db1, keys });
    for (let i = 0; i < 5; i++) await l1.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("x" + i), purpose: "t" });
    db1.close();
    const db2 = openDb(join(dir, "fresh.db")); // the database is gone; the Keychain is not
    const l2 = createLedger({ db: db2, keys });
    assert.equal((await l2.signOnce({ seed: SEED, pubSeed: PS, epoch: 0, region: "main", digest: digestOf("y"), purpose: "t" })).leaf, 5);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ledger: a crash in the middle of a signature burns the leaf and leaks nothing (real process, real Keychain code path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "el-crash-"));
  const kc = join(dir, "keychain.json");
  writeFileSync(kc, "{}");
  const child = join(dir, "child.mjs");
  const src = join(here, "..", "src");
  writeFileSync(child, `
    const { createLedger } = await import(${JSON.stringify(join(src, "leaf", "ledger.js"))});
    const keys = await import(${JSON.stringify(join(src, "keychain.js"))});
    const { openDb } = await import(${JSON.stringify(join(src, "db.js"))});
    const W = await import(${JSON.stringify(join(src, "leaf", "wots.js"))});
    const db = openDb(process.env.DB);
    const crashAt = process.env.CRASH;
    const ledger = createLedger({ db, keys, hooks: {
      afterSqlite: (leaf) => { if (crashAt === "sqlite") process.exit(9); },
      afterWriteAhead: (leaf) => { if (crashAt === "keychain") process.exit(9); },
    } });
    const r = await ledger.signOnce({ seed: W.fromHex(process.env.SEED, 32), pubSeed: W.fromHex(process.env.PS, 32), epoch: 0, region: "main", digest: W.keccak(new TextEncoder().encode(process.env.MSG)), purpose: "t" });
    process.stdout.write(JSON.stringify({ leaf: r.leaf, sig0: W.toHex(r.sig[0]) }));
  `);
  const env = { ...process.env, LEAFY_HOME: dir, DB: join(dir, "l.db"), SEED: tree.seed, PS: tree.pubSeed, FAKE_KEYCHAIN_FILE: kc, LEAFY_TEST_SECURITY_BIN: join(here, "helpers", "fake-security.js") };
  delete env.LEAFY_KEYCHAIN;
  env.NODE_TEST_CONTEXT ||= "child"; // the fake `security` is honoured only under the test runner
  const run = (crash, msg) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", child], { env: { ...env, CRASH: crash, MSG: msg }, encoding: "utf8" });
  try {
    const tid = treeId({ pubSeed: PS, epoch: 0, region: "main" });
    // 1. Killed right after SQLite holds the claim: no signature came out, leaf 0 is spent.
    let r = run("sqlite", "first");
    assert.equal(r.status, 9, r.stderr);
    assert.equal(r.stdout, "", "no signature left the process");
    // 2. Killed after the Keychain copy too: leaf 1 is spent in both places.
    r = run("keychain", "second");
    assert.equal(r.status, 9, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(JSON.parse(JSON.parse(readFileSync(kc, "utf8"))["everleaf\u0000everleaf.leaf_ledger"])[tid], 2);
    // 3. The next run signs with leaf 2: neither burnt leaf is ever offered again.
    r = run("none", "third");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).leaf, 2);
    const db = openDb(join(dir, "l.db"));
    assert.deepEqual(db.all("SELECT leaf, state FROM leaf_ledger ORDER BY leaf").map((x) => ({ ...x })), [{ leaf: 0, state: "claimed" }, { leaf: 1, state: "claimed" }, { leaf: 2, state: "signed" }]);
    db.close();
    // 4. Even with the database lost, the Keychain copy alone keeps leaves 0..2 spent.
    rmSync(join(dir, "l.db"), { force: true }); rmSync(join(dir, "l.db-wal"), { force: true }); rmSync(join(dir, "l.db-shm"), { force: true });
    r = run("none", "fourth");
    assert.equal(JSON.parse(r.stdout).leaf, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
