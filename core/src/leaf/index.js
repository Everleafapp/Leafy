/**
 * leaf — the Leaf Vault on the Mac: a smart-contract wallet whose only signer is a Merkle tree of
 * one-time hash-based (WOTS+) keys. Every leaf signs once; at 64 leaves left the tree regrows with
 * one signature from a reserved leaf. A relayer sends each signed batch and the vault repays the
 * gas, capped by the fee the leaf signed.
 *
 *   wots.js    the signature scheme (matches the contracts' reference model and test vectors)
 *   tree.js    builds a tree's 4,096 leaves on worker threads
 *   ledger.js  the write-ahead leaf ledger (SQLite + Keychain), the only caller of the signer
 *   seed.js    the 24-word phrase (Keychain secret "leaf_seed", never in a file or a log)
 *   chain.js / abi.js / digest.js   on-chain reads, encodings, what a leaf signs
 *   relay.js   the site's scan, vault and relay endpoints
 *   trade.js   the trader's executor when it trades from a vault
 *   mover.js   Vault Mover: exposed wallets → the vault, one approved batch per chain
 *
 * LEAF_VAULT_LIVE (chains.js) is off in this release: nothing is ever sent to a relayer. The phrase,
 * the tree, the Grove, the scanner and the move plan all work; spending waits for the factories.
 *
 *   ctx.services.leaf  { status, leavesLeft, tradesFor, executor, execute, scan, planMove }
 */
import { isMac, isAgent, isRemote } from "../policy.js";
import { createChainRpc } from "../chain/evm-rpc.js";
import { pubSeedOf, buildLevels, authPath, leafFromSig, rootFromPath, toHex, fromHex, KIND_MAIN, LEAVES, RESERVED_START } from "./wots.js";
import { execDigest, isAddress } from "./digest.js";
import { buildLeaves } from "./tree.js";
import { createLedger, LeafError } from "./ledger.js";
import { newLeafPhrase, isLeafPhrase, normalizePhrase, phraseToSeed } from "./seed.js";
import { SEL, encPredict, encIsVault, encSetRoot, decUint, decBytes32, decBool } from "./abi.js";
import { createLeafRelay, RelayError } from "./relay.js";
import { LEAF_CHAINS, LEAF_VAULT_LIVE, DEPOSIT_CAP_USD, REGROW_AT, RESTORE_GAP, RESTORE_GAP_RESERVED, isLeafChain, envFactory } from "./chains.js";
import { createLeafExecutor } from "./trade.js";
import { DEFAULT_MARKET_URL } from "../market/client.js";
import { KEYCHAIN } from "../platform.js";
import { createMover, MOVER_LOG_SQL } from "./mover.js";
import { EVM_RPCS, SOL_RPCS } from "../chain/rpcs.js";
import { createEvmSender } from "../chain/evm-send.js";
import { internalsFor } from "../vault/signer.js";
import { fetchSolUsd } from "../engine/solprice.js";

export const REVEAL_PHRASE = "SHOW LEAF WORDS";
const SIGNING_LEAVES = RESERVED_START; // 4,080 per tree

const MIGRATIONS = [
  // One row per (chain, vault). Public data only: addresses, roots, the public seed (the factory salt).
  "CREATE TABLE leaf_vaults (chain TEXT NOT NULL, address TEXT NOT NULL, pub_seed TEXT NOT NULL, first_root TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (chain))",
  // Leaf hashes of built trees (public: the compressed WOTS+ public keys), so a tree is built once.
  "CREATE TABLE leaf_trees (tree TEXT PRIMARY KEY, root TEXT NOT NULL, leaves BLOB NOT NULL, built_at INTEGER NOT NULL)",
  // Regrow history: each new root a vault took, and when.
  "CREATE TABLE leaf_regrows (chain TEXT NOT NULL, epoch INTEGER NOT NULL, root TEXT NOT NULL, leaf INTEGER, tx TEXT, at INTEGER NOT NULL, PRIMARY KEY (chain, epoch))",
  // Vault Mover: one row per transfer step of an approved batch (public data: addresses, amounts, hashes).
  MOVER_LOG_SQL,
];

/** hooks (tests): { fetch, now, rpcFor(chain), ledger: ledger hooks, threads, mover: createMover overrides } */
export async function register(ctx, hooks = {}) {
  const { db, keys, rpc, config, bus, RpcError } = ctx;
  const log = ctx.log.child("leaf");
  const now = hooks.now || Date.now;
  db.migrate("leaf_vault", MIGRATIONS);
  const ledger = createLedger({ db, keys, hooks: hooks.ledger || {} });

  config.define("leaf", { chain: "elysium", tradeFromVault: false, autoRegrow: true, backedUp: false });
  const cfg = () => config.get("leaf");

  const relay = createLeafRelay({
    baseUrl: () => ctx.services.market?.base?.().url || DEFAULT_MARKET_URL,
    fetch: hooks.fetch || ((...a) => globalThis.fetch(...a)),
    userAgent: `Everleaf-agent/${ctx.version || "0"}`,
  });
  const rpcs = new Map();
  const rpcFor = hooks.rpcFor || ((chain) => {
    if (!rpcs.has(chain)) rpcs.set(chain, createChainRpc({ chain, keys, pool: LEAF_CHAINS[chain].pool })); // the owner's own node first, the public ones while it fails or lags
    return rpcs.get(chain);
  });

  const err = (code, m) => new RpcError(code, m);
  const E = (e) => {
    if (e instanceof LeafError || e instanceof RelayError) return err(e.code, e.message);
    return e;
  };
  const chainArg = (c) => {
    const id = c === undefined || c === null || c === "" ? cfg().chain : c;
    if (!isLeafChain(id)) throw err("E_BAD_REQUEST", "Leaf Vaults are planned on Elysium and BNB Chain first.");
    return id;
  };
  const macOnly = (meta, what) => { if (!isMac(meta)) throw err("E_FORBIDDEN", `You can only ${what} on this computer (the Everleaf app or the terminal).`); };

  /* ───────────── the phrase ───────────── */

  async function seed() {
    const p = await keys.getSecret("leaf_seed");
    if (!p) return null;
    if (!isLeafPhrase(p)) throw err("E_NOT_READY", `The Leaf Vault phrase in the ${KEYCHAIN} is not valid.`);
    return phraseToSeed(p);
  }
  async function needSeed() {
    const s = await seed();
    if (!s) throw err("E_NOT_READY", "There is no Leaf Vault on this computer yet.");
    return s;
  }

  /* ───────────── trees ───────────── */

  const S = { building: null, progress: 0, factories: {}, configAt: 0, chainState: {} };
  const treeKey = (pubSeed, kind, epoch) => `${toHex(pubSeed).slice(2, 18)}/${kind}/${epoch}`;
  const memo = new Map(); // treeKey → levels

  async function levelsFor(s, pubSeed, kind, epoch) {
    const k = treeKey(pubSeed, kind, epoch);
    if (memo.has(k)) return memo.get(k);
    const row = db.get("SELECT root, leaves FROM leaf_trees WHERE tree = ?", k);
    let leaves;
    if (row) {
      const b = new Uint8Array(row.leaves);
      leaves = Array.from({ length: LEAVES }, (_, i) => b.slice(i * 32, i * 32 + 32));
    } else {
      if (S.building) await S.building.catch(() => {});
      if (memo.has(k)) return memo.get(k);
      S.progress = 0;
      bus.emit("leaf.tree", { building: true, progress: 0 });
      S.building = buildLeaves({ seed: s, pubSeed, kind, epoch, threads: hooks.threads, onProgress: (p) => { S.progress = p; bus.emit("leaf.tree", { building: true, progress: p }); } });
      try { leaves = await S.building; } finally { S.building = null; }
      const blob = new Uint8Array(LEAVES * 32);
      leaves.forEach((l, i) => blob.set(l, i * 32));
      const levels0 = buildLevels(leaves, pubSeed, kind, epoch);
      db.run("INSERT OR REPLACE INTO leaf_trees (tree, root, leaves, built_at) VALUES (?, ?, ?, ?)", k, toHex(levels0[12][0]), blob, now());
      bus.emit("leaf.tree", { building: false, progress: 1 });
    }
    const levels = buildLevels(leaves, pubSeed, kind, epoch);
    memo.set(k, levels);
    return levels;
  }

  /* ───────────── factories and on-chain state ───────────── */

  async function factories(force = false) {
    if (!force && now() - S.configAt < 10 * 60_000 && S.configAt) return S.factories;
    const out = {};
    for (const id of Object.keys(LEAF_CHAINS)) out[id] = { factory: envFactory(id), relayer: null, status: envFactory(id) ? "live" : "soon" };
    try {
      const c = await relay.config();
      for (const id of Object.keys(LEAF_CHAINS)) {
        const x = c?.chains?.[id];
        if (x && !envFactory(id)) out[id] = { factory: isAddress(x.factory) ? x.factory : null, relayer: isAddress(x.relayer) ? x.relayer : null, status: ["live", "soon", "none"].includes(x.status) ? x.status : "soon" };
      }
      S.configAt = now();
    } catch { /* the site may be unreachable: keep what is known */ }
    S.factories = out;
    return out;
  }
  const liveOn = (chain) => LEAF_VAULT_LIVE && !!S.factories[chain]?.factory && S.factories[chain].status === "live";

  async function call(chain, to, data) { return rpcFor(chain).call("eth_call", [{ to, data }, "latest"]); }

  /** The vault's counters on-chain; a vault not deployed yet reads as fresh. */
  async function onChain(chain, address) {
    const code = await rpcFor(chain).call("eth_getCode", [address, "latest"]).catch(() => "0x");
    if (!code || code === "0x") return { deployed: false, epoch: 0, nextLeaf: 0, nextReserved: RESERVED_START, root: null };
    const [epoch, nextLeaf, nextReserved, root, guardianRoot] = await Promise.all([
      call(chain, address, SEL.epoch), call(chain, address, SEL.nextLeaf), call(chain, address, SEL.nextReserved), call(chain, address, SEL.root), call(chain, address, SEL.guardianRoot),
    ]);
    return { deployed: true, epoch: Number(decUint(epoch)), nextLeaf: Number(decUint(nextLeaf)), nextReserved: Number(decUint(nextReserved)), root: decBytes32(root), guardianRoot: decBytes32(guardianRoot) };
  }

  const vaultRow = (chain) => db.get("SELECT * FROM leaf_vaults WHERE chain = ?", chain);

  /** Status of one chain's vault, with the leaves left from the ledger and the chain together. */
  async function vaultStatus(chain, { refresh = false } = {}) {
    const row = vaultRow(chain);
    if (!row) return null;
    const pubSeed = fromHex(row.pub_seed, 32);
    let st = S.chainState[chain];
    if (refresh || !st) {
      try { st = await onChain(chain, row.address); S.chainState[chain] = { ...st, at: now() }; } catch { st = st || { deployed: false, epoch: 0, nextLeaf: 0, nextReserved: RESERVED_START, root: null, unknown: true }; }
    }
    const epoch = st.epoch || 0;
    const next = Math.max(st.nextLeaf || 0, await ledger.next({ pubSeed, epoch, region: "main" }));
    const nextReserved = Math.max(st.nextReserved || RESERVED_START, await ledger.next({ pubSeed, epoch, region: "reserved" }));
    const regrows = db.all("SELECT epoch, root, leaf, tx, at FROM leaf_regrows WHERE chain = ? ORDER BY epoch", chain);
    return {
      chain, address: row.address, deployed: !!st.deployed, epoch, root: st.root || (epoch === 0 ? row.first_root : regrows.find((r) => r.epoch === epoch)?.root || null),
      nextLeaf: next, leavesLeft: Math.max(0, SIGNING_LEAVES - next), reservedLeft: Math.max(0, LEAVES - nextReserved),
      guardian: { set: !!(st.guardianRoot && !/^0x0+$/.test(st.guardianRoot)) }, regrows, chainUnknown: !!st.unknown,
    };
  }

  async function status({ chain, refresh = false } = {}) {
    const f = await factories(refresh);
    const has = !!(await keys.getSecret("leaf_seed").catch(() => null));
    const id = isLeafChain(chain) ? chain : cfg().chain;
    const vaults = {};
    for (const c of Object.keys(LEAF_CHAINS)) vaults[c] = await vaultStatus(c, { refresh: refresh && c === id }).catch(() => null);
    return {
      live: LEAF_VAULT_LIVE, beta: true, audited: false, depositCapUsd: DEPOSIT_CAP_USD, regrowAt: REGROW_AT,
      notice: LEAF_VAULT_LIVE ? "Beta, unaudited, deposit limits apply." : "Coming soon. Beta, unaudited, deposit limits apply.",
      hasPhrase: has, backedUp: !!cfg().backedUp, chain: id, tradeFromVault: !!cfg().tradeFromVault, autoRegrow: cfg().autoRegrow !== false,
      building: S.building ? { progress: Math.round(S.progress * 100) / 100 } : null,
      chains: Object.values(LEAF_CHAINS).map((c) => ({ chain: c.id, name: c.name, native: c.native, factory: f[c.id]?.factory || null, status: f[c.id]?.status || "soon", live: liveOn(c.id) })),
      vaults,
    };
  }

  /* ───────────── making a vault (counterfactual: free, nothing is sent) ───────────── */

  async function predictAddress(chain, root, salt) {
    const f = (await factories())[chain]?.factory;
    if (!f) return null;
    try { const a = decBytes32(await call(chain, f, encPredict(root, salt))); return a ? "0x" + a.slice(26) : null; } catch { return null; }
  }

  async function ensureVaultRows(s) {
    const pubSeed = pubSeedOf(s);
    const levels = await levelsFor(s, pubSeed, KIND_MAIN, 0);
    const root = toHex(levels[12][0]);
    const salt = toHex(pubSeed);
    const made = [];
    for (const chain of Object.keys(LEAF_CHAINS)) {
      if (vaultRow(chain)) continue;
      const address = await predictAddress(chain, root, salt);
      if (!address) continue; // no factory yet on this chain: the address is known once it is deployed
      db.run("INSERT INTO leaf_vaults (chain, address, pub_seed, first_root, created_at) VALUES (?, ?, ?, ?, ?)", chain, address, salt, root, now());
      made.push(chain);
    }
    return { root, salt, made };
  }

  /* ───────────── spending: one leaf per batch (gated) ───────────── */

  const locks = new Map();
  const serial = (k, fn) => { const p = (locks.get(k) || Promise.resolve()).then(fn, fn); locks.set(k, p.catch(() => {})); return p; };

  async function gasCap(chain) {
    const gp = BigInt(await rpcFor(chain).call("eth_gasPrice", []));
    return (gp * 650_000n * 3n) / 2n; // a vault transfer is about 350k gas; the vault repays the real cost, never more than this
  }

  /**
   * Signs `calls` with the next main-tree leaf (or a reserved one for a regrow) and hands the batch
   * to the relay. → { txHash, leaf, leavesLeft }. Only when LEAF_VAULT_LIVE and the chain's factory is live.
   */
  async function execute(chain, calls, { purpose = "send", region = "main", maxRelayFee } = {}) {
    chain = chainArg(chain);
    await factories();
    if (!liveOn(chain)) throw err("E_NOT_LIVE", "Leaf Vault spending is not live yet (coming soon: beta, unaudited, deposit limits apply).");
    if (!Array.isArray(calls) || !calls.length || calls.length > 16) throw err("E_BAD_REQUEST", "A batch has 1 to 16 calls.");
    for (const c of calls) if (!isAddress(c?.to) || !/^\d{1,78}$/.test(String(c.value ?? "0")) || !/^0x(?:[0-9a-fA-F]{2})*$/.test(String(c.data || "0x"))) throw err("E_BAD_REQUEST", "A call needs an address, a value in wei and hex data.");
    return serial("sign", async () => {
      const s = await needSeed();
      const row = vaultRow(chain);
      if (!row) throw err("E_NOT_READY", "This chain has no vault yet.");
      const pubSeed = fromHex(row.pub_seed, 32);
      const st = await onChain(chain, row.address);
      const levels = await levelsFor(s, pubSeed, KIND_MAIN, st.epoch);
      const root = toHex(levels[12][0]);
      if (st.deployed && st.root && st.root !== root) throw err("E_CONFLICT", "The vault's tree on-chain is not the one this phrase grows. Nothing was signed.");
      const fee = maxRelayFee !== undefined ? BigInt(maxRelayFee) : await gasCap(chain);
      const deadline = Math.floor(now() / 1000) + 15 * 60;
      const clean = calls.map((c) => ({ to: c.to, value: String(c.value ?? "0"), data: String(c.data || "0x") }));
      let digest;
      const { leaf, sig } = await ledger.signOnce({
        seed: s, pubSeed, epoch: st.epoch, region, chain, vault: row.address, purpose,
        minLeaf: region === "main" ? st.nextLeaf : st.nextReserved,
        digestFor: (leafIndex) => (digest = execDigest({ chainId: LEAF_CHAINS[chain].chainId, vault: row.address, epoch: st.epoch, leafIndex, calls: clean, maxRelayFee: fee, deadline })),
      });
      s.fill(0);
      const scope = { pubSeed, epoch: st.epoch, region };
      // Check our own work before it leaves: the signature must recover the leaf, and the leaf the root.
      const path = authPath(levels, leaf);
      const lf = leafFromSig(sig, pubSeed, KIND_MAIN, st.epoch, leaf, digest);
      if (toHex(rootFromPath(lf, leaf, path, pubSeed, KIND_MAIN, st.epoch)) !== root) { ledger.mark(scope, leaf, "failed"); throw err("E_INTERNAL", "The signature did not check out, so it was not sent. That leaf is spent."); }
      const body = {
        vault: row.address, sig: "0x" + sig.map((x) => Buffer.from(x).toString("hex")).join(""), leafIndex: leaf, authPath: path.map(toHex), calls: clean,
        maxRelayFee: fee.toString(), deadline, ...(st.deployed ? {} : { deployRoot: row.first_root, salt: row.pub_seed }),
      };
      try {
        const { txHash } = await relay.relay(chain, body);
        ledger.mark(scope, leaf, "sent", txHash);
        log(`leaf ${leaf} of tree ${st.epoch} signed a ${purpose} on ${LEAF_CHAINS[chain].name}`);
        const left = Math.max(0, SIGNING_LEAVES - (region === "main" ? leaf + 1 : st.nextLeaf));
        bus.emit("leaf.signed", { chain, leaf, epoch: st.epoch, purpose, txHash, leavesLeft: left });
        delete S.chainState[chain];
        if (region === "main" && left <= REGROW_AT && cfg().autoRegrow !== false) queueMicrotask(() => regrow(chain).catch((e) => log.warn("regrow: " + e.message)));
        return { txHash, leaf, leavesLeft: left };
      } catch (e) {
        ledger.mark(scope, leaf, "failed");
        throw E(e);
      }
    }).catch((e) => { throw E(e); });
  }

  /** Regrow: build tree epoch+1 and install its root with one reserved leaf. */
  async function regrow(chain) {
    chain = chainArg(chain);
    const s = await needSeed();
    const row = vaultRow(chain);
    if (!row) throw err("E_NOT_READY", "This chain has no vault yet.");
    const pubSeed = fromHex(row.pub_seed, 32);
    const st = await onChain(chain, row.address);
    const next = await levelsFor(s, pubSeed, KIND_MAIN, st.epoch + 1);
    s.fill(0);
    const newRoot = toHex(next[12][0]);
    const r = await execute(chain, [{ to: row.address, value: "0", data: encSetRoot(newRoot) }], { purpose: "regrow", region: "reserved" });
    db.run("INSERT OR REPLACE INTO leaf_regrows (chain, epoch, root, leaf, tx, at) VALUES (?, ?, ?, ?, ?, ?)", chain, st.epoch + 1, newRoot, r.leaf, r.txHash, now());
    bus.emit("leaf.regrown", { chain, epoch: st.epoch + 1 });
    return { ...r, epoch: st.epoch + 1 };
  }

  /* ───────────── scanning and moving ───────────── */

  async function scan(chain, address) {
    if (typeof chain !== "string" || !/^[a-z0-9]{2,12}$/.test(chain)) throw err("E_BAD_REQUEST", "Give a chain.");
    if (typeof address !== "string" || address.length < 26 || address.length > 64 || !/^[0-9A-Za-z]+$/.test(address)) throw err("E_BAD_REQUEST", "That is not an address.");
    try { return await relay.scan(chain, address); } catch (e) { throw E(e); }
  }

  /** The plan for "move everything to my vault": what the owner's EVM wallet holds, and where it would go. */
  async function planMove({ chain } = {}) {
    chain = chainArg(chain);
    const from = ctx.services.vault?.evmAddress?.() || null;
    const row = vaultRow(chain);
    const s = from ? await scan(chain, from).catch(() => null) : null;
    return {
      chain, from, to: row?.address || null, live: liveOn(chain), notice: liveOn(chain) ? "Beta, unaudited, deposit limits apply." : "Coming soon. Beta, unaudited, deposit limits apply.",
      exposure: s?.exposure || null, valueUsd: s?.valueUsd ?? null, holdings: s?.holdings || [], depositCapUsd: DEPOSIT_CAP_USD,
      steps: [
        "Scan the wallet: is its public key exposed?",
        row ? "Your vault's address is ready (nothing is deployed until its first spend)." : "Make the vault: free, its address is known before it exists.",
        "Send every coin from the exposed wallet to the vault. The exposed wallet signs one last time; after that the funds rest under leaves.",
      ],
      overCap: s?.valueUsd != null && s.valueUsd > DEPOSIT_CAP_USD,
    };
  }

  /* ───────────── trading from a vault ───────────── */

  const executors = new Map();
  const tradesFor = (chain) => !!(cfg().tradeFromVault && liveOn(chain) && vaultRow(chain) && LEAF_CHAINS[chain]?.router);
  function executor(chain) {
    if (!executors.has(chain)) executors.set(chain, createLeafExecutor({ chain, rpc: () => rpcFor(chain), vault: () => vaultRow(chain)?.address, execute: (calls, o) => execute(chain, calls, o), now, RpcError }));
    return executors.get(chain);
  }

  const leavesLeft = async (chain) => (await vaultStatus(chainArg(chain)))?.leavesLeft ?? null;

  /* ───────────── Vault Mover ───────────── */

  // Reads for chains without a vault go through the same registry (own endpoint first); made on first use only.
  const readRpcs = new Map();
  const readFor = (chain) => {
    if (isLeafChain(chain)) return rpcFor(chain);
    if (hooks.rpcFor) return hooks.rpcFor(chain) || null;
    if (!EVM_RPCS[chain]) return null;
    if (!readRpcs.has(chain)) readRpcs.set(chain, createChainRpc({ chain, keys }));
    return readRpcs.get(chain);
  };
  const priceCache = new Map(); // symbol → { at, usd }
  async function priceUsd(symbol) {
    const c = priceCache.get(symbol);
    if (c && now() - c.at < 60_000) return c.usd;
    const r = await fetchSolUsd({ symbol, fetchImpl: hooks.fetch || ((...a) => globalThis.fetch(...a)) }).catch(() => null);
    priceCache.set(symbol, { at: now(), usd: r?.usd ?? null });
    return r?.usd ?? null;
  }
  const senders = new Map();
  const mover = createMover({
    chains: [...Object.values(EVM_RPCS).map((c) => ({ id: c.id, name: c.name, native: c.native, chainId: c.chainId, evm: true })), { id: "sol", name: SOL_RPCS.name, native: SOL_RPCS.native, evm: false }],
    vaultChains: LEAF_CHAINS,
    evmWallets: () => internalsFor(ctx)?.evmWallets?.() || [],
    solWallets: () => (internalsFor(ctx)?.wallets?.() || []).map((w) => ({ address: w.address, label: w.label })),
    rpcFor: readFor,
    solBalances: async (addrs) => {
      const sol = ctx.services.vault?.solana;
      if (!sol) throw new Error("the Solana wallets are not ready");
      const out = new Map();
      const r = await sol.call("getMultipleAccounts", [addrs, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
      addrs.forEach((a, i) => out.set(a, Number(r?.value?.[i]?.lamports ?? 0)));
      return out;
    },
    priceUsd,
    vaultOf: (chain) => vaultRow(chain)?.address || null,
    liveOn,
    refreshLive: () => factories(),
    signEvm: async (index, address, tx) => {
      const v = internalsFor(ctx);
      if (!v?.signEvm) throw err("E_NOT_READY", "The wallets are not ready.");
      return v.signEvm(index, address, tx);
    },
    senderFor: (chain) => {
      if (!senders.has(chain)) senders.set(chain, createEvmSender({ chain, keys, pool: LEAF_CHAINS[chain]?.pool, fetchImpl: hooks.fetch || ((...a) => globalThis.fetch(...a)) }));
      return senders.get(chain);
    },
    capUsd: DEPOSIT_CAP_USD,
    db, bus, now, err, log,
    // tests may swap the network-facing parts; never the live gate (liveOn) or the signer
    ...Object.fromEntries(Object.entries(hooks.mover || {}).filter(([k]) => ["priceUsd", "sleep", "receiptWaitMs", "solBalances", "senderFor", "chains"].includes(k))),
  });
  const ownerOnly = (meta, what) => {
    if (isAgent(meta)) throw err("E_FORBIDDEN", `The agent cannot ${what}. Only you can, on this computer.`);
    macOnly(meta, what);
  };

  /* ───────────── RPC ───────────── */

  rpc.handle("leaf.status", async ({ chain, refresh } = {}) => status({ chain, refresh: !!refresh }));

  /** The Grove: one tree drawn as a plant. Per leaf: spent (fallen), next (lit) or waiting. */
  rpc.handle("leaf.grove", async ({ chain } = {}) => {
    const id = chainArg(chain);
    const v = await vaultStatus(id);
    const row = vaultRow(id);
    const spent = [];
    if (row) {
      const pubSeed = fromHex(row.pub_seed, 32);
      for (const u of ledger.used({ pubSeed, epoch: v.epoch, region: "main" })) spent.push({ leaf: u.leaf, state: u.state, purpose: u.purpose, chain: u.chain, at: u.at, tx: u.tx || null });
    }
    return { chain: id, name: LEAF_CHAINS[id].name, vault: v, spent, leaves: SIGNING_LEAVES, reserved: LEAVES - SIGNING_LEAVES, regrowAt: REGROW_AT, live: liveOn(id), notice: (await status({ chain: id })).notice };
  });

  /** Make the phrase and the first tree (Mac only). Free: the vault's address is known before it exists. */
  rpc.handle("leaf.create", async (_p, meta) => {
    macOnly(meta, "make a Leaf Vault");
    let s = await seed();
    let created = false;
    if (!s) {
      const words = newLeafPhrase();
      try { await keys.createSecret("leaf_seed", words); } catch (e) { throw err("E_CONFLICT", "A Leaf Vault phrase already exists on this computer."); }
      s = phraseToSeed(words);
      created = true;
      log(`made a new Leaf Vault phrase and saved it in the ${KEYCHAIN}`);
    }
    const r = await ensureVaultRows(s);
    s.fill(0);
    return { ...(await status({})), created, root: r.root, made: r.made };
  });

  /** Restore from the 24 words: read each vault's counter on-chain, then skip a safety gap. */
  rpc.handle("leaf.restore", async ({ words } = {}, meta) => {
    macOnly(meta, "restore a Leaf Vault");
    if (!isLeafPhrase(words)) throw err("E_BAD_REQUEST", "That is not a valid 24-word recovery phrase.");
    if (await keys.getSecret("leaf_seed")) throw err("E_CONFLICT", "This computer already has a Leaf Vault phrase.");
    await keys.createSecret("leaf_seed", normalizePhrase(words)).catch(() => { throw err("E_CONFLICT", "This computer already has a Leaf Vault phrase."); });
    const s = phraseToSeed(words);
    const r = await ensureVaultRows(s);
    s.fill(0);
    const skipped = [];
    for (const chain of Object.keys(LEAF_CHAINS)) {
      const row = vaultRow(chain);
      if (!row) continue;
      const st = await onChain(chain, row.address).catch(() => null);
      if (!st) { skipped.push({ chain, error: "the chain did not answer: restore again before spending" }); continue; }
      const pubSeed = fromHex(row.pub_seed, 32);
      await ledger.raiseFloor({ pubSeed, epoch: st.epoch, region: "main" }, st.nextLeaf + RESTORE_GAP, "restore");
      await ledger.raiseFloor({ pubSeed, epoch: st.epoch, region: "reserved" }, st.nextReserved + RESTORE_GAP_RESERVED, "restore");
      skipped.push({ chain, epoch: st.epoch, from: st.nextLeaf, next: st.nextLeaf + RESTORE_GAP });
    }
    log("a Leaf Vault phrase was restored on this computer");
    return { root: r.root, restored: skipped };
  });

  rpc.handle("leaf.phrase.reveal", async ({ confirm } = {}, meta) => {
    macOnly(meta, "show the Leaf Vault phrase");
    if (confirm !== REVEAL_PHRASE) throw err("E_FORBIDDEN", `To show the phrase, type ${REVEAL_PHRASE} to confirm.`);
    const p = await keys.getSecret("leaf_seed");
    if (!p) throw err("E_NOT_READY", "There is no Leaf Vault on this computer yet.");
    log("the Leaf Vault phrase was shown on this computer");
    return { words: p.split(" ") };
  });

  rpc.handle("leaf.phrase.confirm", async ({ words } = {}, meta) => {
    macOnly(meta, "check the Leaf Vault phrase");
    const p = await keys.getSecret("leaf_seed");
    if (!p) throw err("E_NOT_READY", "There is no Leaf Vault on this computer yet.");
    if (!words || typeof words !== "object" || Array.isArray(words)) throw err("E_BAD_REQUEST", "Give the words asked for, by their place in the phrase.");
    const real = p.split(" ");
    const entries = Object.entries(words).map(([k, v]) => [Number(k), String(v ?? "").trim().toLowerCase()]);
    if (entries.length < 3 || entries.some(([k]) => !Number.isInteger(k) || k < 1 || k > 24)) throw err("E_BAD_REQUEST", "Give at least three words, each with its place (1 to 24).");
    const ok = entries.every(([k, v]) => real[k - 1] === v);
    if (ok) config.set("leaf", { backedUp: true });
    return { ok };
  });

  rpc.handle("leaf.settings.set", async ({ patch } = {}, meta) => {
    macOnly(meta, "change Leaf Vault settings");
    if (!patch || typeof patch !== "object") throw err("E_BAD_REQUEST", "Give a patch.");
    const out = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k === "chain") { if (!isLeafChain(v)) throw err("E_BAD_REQUEST", "Leaf Vaults are on Elysium and BNB Chain first."); out.chain = v; }
      else if (k === "tradeFromVault" || k === "autoRegrow") out[k] = !!v;
      else throw err("E_BAD_REQUEST", "unknown setting: " + String(k).slice(0, 30));
    }
    config.set("leaf", out);
    return status({});
  });

  rpc.handle("leaf.scan", async ({ chain, address } = {}) => scan(chain, address));
  rpc.handle("leaf.move.plan", async ({ chain } = {}) => planMove({ chain }));
  rpc.handle("leaf.move.start", async ({ chain } = {}, meta) => {
    if (!(isMac(meta) || (isRemote(meta) && meta?.otp === true))) throw err("E_FORBIDDEN", "Moving funds to the vault is started on this computer, or on your phone with an authenticator code.");
    const id = chainArg(chain);
    await factories();
    if (!liveOn(id)) throw err("E_NOT_LIVE", "Moving to a Leaf Vault is coming soon (beta, unaudited, deposit limits apply). The plan is ready: nothing was moved.");
    throw err("E_NOT_LIVE", "Moving to a Leaf Vault opens with the vault factory on this chain. Nothing was moved.");
  });
  /** Vault Mover. scan and plan only read; approve and run are the owner's, on this computer, one batch at a time. */
  rpc.handle("leaf.mover.scan", async ({ refresh } = {}) => mover.scan({ refresh: !!refresh }));
  rpc.handle("leaf.mover.plan", async ({ refresh } = {}) => mover.plan({ refresh: !!refresh }));
  rpc.handle("leaf.mover.approve", async ({ batchId } = {}, meta) => {
    ownerOnly(meta, "approve a move to the Leaf Vault");
    return mover.approve(batchId);
  });
  rpc.handle("leaf.mover.run", async ({ batchId, approval } = {}, meta) => {
    ownerOnly(meta, "move funds to the Leaf Vault");
    return mover.run({ batchId, approval, by: meta?.client === "cli" ? "cli" : "desktop" });
  });
  rpc.handle("leaf.mover.log", async ({ limit } = {}) => mover.history(limit));
  rpc.handle("leaf.regrow", async ({ chain } = {}, meta) => {
    if (isAgent(meta)) throw err("E_FORBIDDEN", "The agent does not regrow trees by hand; it happens on its own at 64 leaves left.");
    macOnly(meta, "regrow the tree");
    return regrow(chain);
  });

  ctx.services.leaf = { status, leavesLeft, tradesFor, executor, execute, scan, planMove, mover, regrowAt: REGROW_AT };

  return {
    // The vault config is read when a Leaf screen or a trade asks for it. Only with Leaf Vaults live is it read
    // ahead, so a vault trade never waits on it; while they are off an idle Leafy makes no call here.
    start() { if (LEAF_VAULT_LIVE) factories().catch(() => {}); },
  };
}
