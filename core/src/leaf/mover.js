/**
 * mover.js — Vault Mover: moves funds out of wallets whose public key is exposed, into the
 * owner's Leaf Vault, one chain (one batch) at a time, after the owner approves that batch.
 *
 *   scan()   every wallet Leafy holds a key for (the EVM wallet, the Solana vault and bundle
 *            wallets), on every chain the RPC registry can read: is its public key exposed
 *            (EVM: it has sent, nonce > 0; Solana: always, the address is the key) and what it
 *            holds (the native coin, and the stablecoins priced at $1). On demand only; the
 *            answer is kept for 60 s.
 *   plan()   one batch per vault chain (LEAF_CHAINS: Elysium, BNB Chain), toward the vault on
 *            that chain. Exposed wallets only, the largest first; tokens before the native coin,
 *            whose last part stays behind to pay the network fees. Each vault takes at most
 *            DEPOSIT_CAP_USD (less what it holds already); the rest stays and the plan says so.
 *            Every other chain: "no vault on this chain yet". Nothing is bridged.
 *   approve(id)  a one-time approval token for one batch (2 minutes), Mac only.
 *   run(id, approval)  executes that one batch: each step is signed with the wallet's own key
 *            and sent through the chain's failover pool, then waited for. It stops at the first
 *            failure. Refused with E_NOT_LIVE unless liveOn(chain). Every step is written to the
 *            mover log (leaf_mover_log) and announced on the bus (mover.*).
 *
 * The batch id is a hash of what it does (chain, vault, every step), so an approval is for those
 * exact transfers: a new plan that differs gets a new id and needs its own approval.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { encTransfer, encBalanceOf, decUint } from "./abi.js";

export const SCAN_TTL_MS = 60_000;
export const PLAN_TTL_MS = 10 * 60_000;
export const APPROVAL_TTL_MS = 2 * 60_000;
const NATIVE_GAS = 21_000n;
const TOKEN_GAS = 100_000n;
const GAS_HEADROOM = (x) => (x * 3n) / 2n; // fees are reserved at 1.5× today's price
const WEI = 10n ** 18n;

/** Stablecoins the mover can price cheaply (at $1). BNB Chain's are 18 decimals. */
export const STABLES = {
  bsc: [
    { symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
    { symbol: "USDC", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
  ],
};
/** Natives that are dollars. */
const DOLLAR_NATIVES = new Set(["USDC", "USDT0"]);

const units = (raw, decimals = 18) => Number(raw) / 10 ** decimals;
const r2 = (x) => Math.round(x * 100) / 100;
const lc = (a) => String(a || "").toLowerCase();

export const MOVER_LOG_SQL = "CREATE TABLE leaf_mover_log (id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL, chain TEXT NOT NULL, step INTEGER NOT NULL, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, asset TEXT NOT NULL, amount TEXT NOT NULL, usd REAL, status TEXT NOT NULL, tx TEXT, error TEXT, by TEXT NOT NULL, at INTEGER NOT NULL)";

/**
 * createMover(o)
 *   chains          [{ id, name, native, chainId, evm }]  every chain the registry can read
 *   vaultChains     { [id]: { name, native, chainId } }   chains with Leaf Vaults (LEAF_CHAINS)
 *   evmWallets()    [{ index, address, label }]           EVM wallets Leafy holds keys for
 *   solWallets()    [{ address, label }]                  Solana wallets Leafy holds keys for
 *   rpcFor(chain)   read pool (evm-rpc createChainRpc shape: call(method, params))
 *   solBalances(addresses) → Map address → lamports
 *   priceUsd(symbol) → number | null
 *   vaultOf(chain)  the vault address on that chain, or null
 *   liveOn(chain)   is moving open on that chain (LEAF_VAULT_LIVE && factory live)
 *   refreshLive()   re-read the factories before a run
 *   signEvm(index, address, tx) → { raw, hash }
 *   senderFor(chain) → { send(raw) → { hash, host } }
 *   capUsd, db, bus, now, sleep, err(code, message), log
 */
export function createMover(o) {
  const { chains, vaultChains, evmWallets, solWallets, rpcFor, solBalances, priceUsd, vaultOf, liveOn, refreshLive = async () => {}, signEvm, senderFor, capUsd, db, bus, err } = o;
  const now = o.now || Date.now;
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o.log || (() => {});
  const receiptWaitMs = o.receiptWaitMs ?? 120_000;

  let scanCache = null; // { at, value }
  let scanning = null;
  const plans = new Map(); // batch id → { batch, at }
  const approvals = new Map(); // batch id → { digest, exp }
  let running = null;

  /* ───────────── scan ───────────── */

  async function scanEvmChain(c, wallets) {
    const rpc = rpcFor(c.id);
    if (!rpc) return wallets.map((w) => ({ chain: c.id, name: c.name, native: c.native, kind: "evm", wallet: w.address, label: w.label, index: w.index, exposed: null, error: "Leafy cannot read this chain." }));
    const stables = STABLES[c.id] || [];
    return Promise.all(wallets.map(async (w) => {
      try {
        const [nonceHex, balHex, ...toks] = await Promise.all([
          rpc.call("eth_getTransactionCount", [w.address, "latest"]),
          rpc.call("eth_getBalance", [w.address, "latest"]),
          ...stables.map((t) => rpc.call("eth_call", [{ to: t.address, data: encBalanceOf(w.address) }, "latest"]).then(decUint).catch(() => 0n)),
        ]);
        const nonce = Number(BigInt(nonceHex || "0x0"));
        const tokens = stables.map((t, i) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals, raw: toks[i].toString(), units: units(toks[i], t.decimals), usd: r2(units(toks[i], t.decimals)) })).filter((t) => t.raw !== "0");
        return {
          chain: c.id, name: c.name, native: c.native, kind: "evm", wallet: w.address, label: w.label, index: w.index,
          exposed: nonce > 0, nonce, reason: nonce > 0 ? `It has sent ${nonce} transaction${nonce === 1 ? "" : "s"} on ${c.name}, so its public key is on-chain.` : `It has never sent on ${c.name}; its public key is not on this chain.`,
          nativeRaw: BigInt(balHex || "0x0").toString(), tokens,
        };
      } catch (e) {
        return { chain: c.id, name: c.name, native: c.native, kind: "evm", wallet: w.address, label: w.label, index: w.index, exposed: null, error: `${c.name} did not answer: ${String(e?.message || e).slice(0, 100)}` };
      }
    }));
  }

  async function scanSol(c, wallets) {
    if (!wallets.length) return [];
    try {
      const m = await solBalances(wallets.map((w) => w.address));
      return wallets.map((w) => ({
        chain: c.id, name: c.name, native: c.native, kind: "sol", wallet: w.address, label: w.label, exposed: true,
        reason: "A Solana address is its public key, so it is always exposed.", nativeRaw: String(m.get(w.address) ?? 0), tokens: [], decimals: 9,
      }));
    } catch (e) {
      return wallets.map((w) => ({ chain: c.id, name: c.name, native: c.native, kind: "sol", wallet: w.address, label: w.label, exposed: true, reason: "A Solana address is its public key, so it is always exposed.", error: `Solana did not answer: ${String(e?.message || e).slice(0, 100)}` }));
    }
  }

  async function doScan() {
    const evm = evmWallets();
    const sol = solWallets();
    const groups = await Promise.all(chains.map((c) => (c.evm ? scanEvmChain(c, evm) : scanSol(c, sol))));
    const rows = groups.flat();
    // prices only for what is held
    const held = new Set(rows.filter((r) => r.nativeRaw && r.nativeRaw !== "0").map((r) => r.native));
    const price = {};
    await Promise.all([...held].map(async (sym) => {
      if (DOLLAR_NATIVES.has(sym)) { price[sym] = 1; return; }
      try { const p = await priceUsd(sym); price[sym] = Number.isFinite(p) && p > 0 ? p : null; } catch { price[sym] = null; }
    }));
    for (const r of rows) {
      if (r.error) { r.valueUsd = null; continue; }
      const dec = r.decimals ?? 18;
      r.nativeUnits = units(BigInt(r.nativeRaw), dec);
      r.nativePriceUsd = price[r.native] ?? null;
      r.nativeUsd = r.nativeRaw === "0" ? 0 : r.nativePriceUsd == null ? null : r2(r.nativeUnits * r.nativePriceUsd);
      const tokUsd = r.tokens.reduce((s, t) => s + (t.usd || 0), 0);
      r.valueUsd = r.nativeUsd == null ? (tokUsd ? r2(tokUsd) : null) : r2(r.nativeUsd + tokUsd);
      r.priced = r.nativeUsd != null;
    }
    // what is shown: anything held, an exposed EVM wallet, or an error; empty Solana and never-used EVM rows are counted only
    const shown = rows.filter((r) => r.error || (r.nativeRaw && r.nativeRaw !== "0") || r.tokens?.length || (r.kind === "evm" && r.exposed));
    const byChain = chains.map((c) => {
      const all = rows.filter((r) => r.chain === c.id);
      const list = shown.filter((r) => r.chain === c.id);
      return {
        chain: c.id, name: c.name, native: c.native, vault: !!vaultChains[c.id], rows: list, empty: all.length - list.length,
        exposedUsd: r2(list.filter((r) => r.exposed).reduce((s, r) => s + (r.valueUsd || 0), 0)),
        errors: list.filter((r) => r.error).length,
      };
    });
    return {
      at: now(), wallets: { evm: evm.map((w) => w.address), sol: sol.length },
      chains: byChain,
      totals: { exposedUsd: r2(byChain.reduce((s, c) => s + c.exposedUsd, 0)), chainsWithFunds: byChain.filter((c) => c.rows.some((r) => r.valueUsd)).length },
      prices: price,
    };
  }

  async function scan({ refresh = false } = {}) {
    if (!refresh && scanCache && now() - scanCache.at < SCAN_TTL_MS) return { ...scanCache.value, cached: true };
    if (scanning) return scanning;
    scanning = doScan().then((v) => { scanCache = { at: now(), value: v }; return { ...v, cached: false }; }).finally(() => { scanning = null; });
    return scanning;
  }

  /* ───────────── plan ───────────── */

  const idOf = (b) => createHash("sha256").update(JSON.stringify({ c: b.chain, v: lc(b.to), s: b.steps.map((s) => [lc(s.from), s.asset, lc(s.token || ""), s.amountRaw]) })).digest("hex").slice(0, 16);

  async function vaultHeldUsd(chain, to, nativePrice) {
    if (!to) return 0;
    const rpc = rpcFor(chain);
    let usd = 0;
    try {
      const bal = BigInt(await rpc.call("eth_getBalance", [to, "latest"]));
      if (bal > 0n) usd += nativePrice == null ? 0 : units(bal) * nativePrice;
      for (const t of STABLES[chain] || []) {
        try { usd += units(decUint(await rpc.call("eth_call", [{ to: t.address, data: encBalanceOf(to) }, "latest"])), t.decimals); } catch { /* not held */ }
      }
    } catch { /* unknown: counted as empty */ }
    return r2(usd);
  }

  async function planChain(c, rows, prices = {}) {
    const vc = vaultChains[c.chain];
    const to = vaultOf(c.chain);
    const live = !!liveOn(c.chain);
    const base = { chain: c.chain, name: c.name, native: c.native, to, live, capUsd };
    const exposed = rows.filter((r) => r.exposed && !r.error && r.kind === "evm").sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
    const stays = rows.filter((r) => !r.error && (r.nativeRaw !== "0" || r.tokens?.length) && !r.exposed).map((r) => ({ wallet: r.wallet, label: r.label, what: "everything", usd: r.valueUsd, reason: "Not exposed: it has never sent on this chain, so its key is not public here." }));
    if (!to) {
      return { ...base, id: null, status: "no_vault", note: `Your Leaf Vault's address on ${vc.name} is not known yet: plant the vault in Grove; the address appears once the factory is on ${vc.name}.`, steps: [], stays, movesUsd: 0, staysUsd: r2(exposed.reduce((s, r) => s + (r.valueUsd || 0), 0)) };
    }
    const rpc = rpcFor(c.chain);
    let gasPrice;
    try { gasPrice = BigInt(await rpc.call("eth_gasPrice", [])); } catch (e) {
      return { ...base, id: null, status: "error", note: `${vc.name} did not answer for the gas price: ${String(e?.message || e).slice(0, 80)}`, steps: [], stays, movesUsd: 0, staysUsd: 0 };
    }
    const price = prices[c.native] ?? exposed.find((r) => r.nativePriceUsd != null)?.nativePriceUsd ?? null;
    const held = await vaultHeldUsd(c.chain, to, price);
    let room = Math.max(0, capUsd - held);
    const steps = [];
    let movesUsd = 0;
    const leave = (r, what, usd, reason) => stays.push({ wallet: r.wallet, label: r.label, what, usd: usd == null ? null : r2(usd), reason });
    for (const r of exposed) {
      const bal = BigInt(r.nativeRaw || "0");
      const tokens = r.tokens || [];
      // the fee reserve for every transfer this wallet might make
      const reserve = GAS_HEADROOM((NATIVE_GAS + TOKEN_GAS * BigInt(tokens.length)) * gasPrice);
      if (bal <= reserve) {
        for (const t of tokens) leave(r, `${t.units} ${t.symbol}`, t.usd, `Not enough ${c.native} in this wallet to pay the network fee for it.`);
        if (bal > 0n) leave(r, `${units(bal)} ${c.native}`, r.nativePriceUsd == null ? null : units(bal) * r.nativePriceUsd, "Kept to pay network fees (too little to move).");
        continue;
      }
      let feeLeft = reserve;
      const mine = [];
      for (const t of tokens) {
        if (room <= 0) { leave(r, `${t.units} ${t.symbol}`, t.usd, `Over the $${capUsd} beta cap for this vault.`); continue; }
        let amount = BigInt(t.raw), usd = t.usd;
        if (usd > room) {
          amount = (amount * BigInt(Math.floor(room * 1e6))) / BigInt(Math.max(1, Math.round(usd * 1e6)));
          leave(r, `${units(BigInt(t.raw) - amount, t.decimals)} ${t.symbol}`, usd - room, `Over the $${capUsd} beta cap for this vault.`);
          usd = room;
        }
        if (amount <= 0n) continue;
        room -= usd; movesUsd += usd;
        mine.push({ from: r.wallet, index: r.index, label: r.label, asset: t.symbol, token: t.address, decimals: t.decimals, amountRaw: amount.toString(), units: units(amount, t.decimals), usd: r2(usd), gas: TOKEN_GAS.toString(), to: t.address, value: "0", data: encTransfer(to, amount) });
      }
      // native last: what is left after the fee reserve for this wallet's own steps
      const myFees = GAS_HEADROOM((NATIVE_GAS + TOKEN_GAS * BigInt(mine.length)) * gasPrice);
      feeLeft = myFees;
      let movable = bal - feeLeft;
      if (movable > 0n) {
        const p = r.nativePriceUsd;
        if (p == null) { leave(r, `${units(movable)} ${c.native}`, null, `No ${c.native} price right now, so the $${capUsd} cap cannot be checked.`); movable = 0n; }
        else {
          let usd = units(movable) * p;
          if (room <= 0) { leave(r, `${units(movable)} ${c.native}`, usd, `Over the $${capUsd} beta cap for this vault.`); movable = 0n; }
          else if (usd > room) {
            const cut = (movable * BigInt(Math.floor(room * 1e6))) / BigInt(Math.max(1, Math.round(usd * 1e6)));
            leave(r, `${units(movable - cut)} ${c.native}`, usd - room, `Over the $${capUsd} beta cap for this vault.`);
            movable = cut; usd = room;
          }
          if (movable > 0n) {
            room -= usd; movesUsd += usd;
            mine.push({ from: r.wallet, index: r.index, label: r.label, asset: c.native, token: null, decimals: 18, amountRaw: movable.toString(), units: units(movable), usd: r2(usd), gas: NATIVE_GAS.toString(), to, value: movable.toString(), data: "0x" });
          }
        }
      }
      leave(r, `${units(feeLeft)} ${c.native}`, r.nativePriceUsd == null ? null : units(feeLeft) * r.nativePriceUsd, "Kept in the wallet for the network fees.");
      steps.push(...mine);
    }
    steps.forEach((s, i) => { s.n = i + 1; });
    const batch = {
      ...base, status: steps.length ? "ready" : "nothing", steps, stays,
      gasPrice: gasPrice.toString(), vaultHeldUsd: held, roomUsd: r2(Math.max(0, capUsd - held)),
      movesUsd: r2(movesUsd), staysUsd: r2(stays.reduce((s, x) => s + (x.usd || 0), 0)),
      note: !steps.length ? (exposed.length ? "Nothing can move from here right now." : "No exposed wallet holds anything on this chain.") : live ? "Approve to sign and send these transfers, one after another." : "Moving opens when the vault factory on this chain goes live (beta, unaudited, up to $500 per vault).",
    };
    batch.id = steps.length ? idOf(batch) : null;
    if (batch.id) plans.set(batch.id, { batch, at: now() });
    return batch;
  }

  async function plan({ refresh = false } = {}) {
    await refreshLive().catch(() => {});
    const s = await scan({ refresh });
    for (const [id, p] of plans) if (now() - p.at > PLAN_TTL_MS) plans.delete(id);
    const batches = [], elsewhere = [];
    for (const c of s.chains) {
      if (vaultChains[c.chain]) batches.push(await planChain(c, c.rows, s.prices));
      else if (c.rows.some((r) => !r.error && (r.nativeRaw !== "0" || r.tokens?.length))) {
        elsewhere.push({
          chain: c.chain, name: c.name, native: c.native, exposedUsd: c.exposedUsd,
          rows: c.rows.filter((r) => !r.error).map((r) => ({ wallet: r.wallet, label: r.label, exposed: r.exposed, valueUsd: r.valueUsd })),
          note: "No vault on this chain yet.",
          later: `Leaf Vaults are on ${Object.values(vaultChains).map((v) => v.name).join(" and ")} first. Leafy has no route from ${c.name} to them yet, so nothing moves from here in this build.`,
          route: null,
        });
      }
    }
    return { at: now(), scannedAt: s.at, capUsd, batches, elsewhere, totals: s.totals };
  }

  /* ───────────── approve and run ───────────── */

  const digest = (t) => createHash("sha256").update(String(t)).digest();

  function approve(batchId) {
    const p = plans.get(String(batchId || ""));
    if (!p || now() - p.at > PLAN_TTL_MS) throw err("E_NOT_FOUND", "That batch is not in the current plan. Plan again.");
    if (!liveOn(p.batch.chain)) throw err("E_NOT_LIVE", "Moving opens when the vault factory on this chain goes live (beta, unaudited, up to $500 per vault). Nothing was approved.");
    const token = randomBytes(24).toString("hex");
    approvals.set(p.batch.id, { digest: digest(token), exp: now() + APPROVAL_TTL_MS });
    return { batchId: p.batch.id, approval: token, expiresAt: now() + APPROVAL_TTL_MS, steps: p.batch.steps.length, movesUsd: p.batch.movesUsd };
  }

  function takeApproval(id, token) {
    const a = approvals.get(id);
    approvals.delete(id); // one try per approval
    if (!a || now() > a.exp || typeof token !== "string" || !token) return false;
    const d = digest(token);
    return d.length === a.digest.length && timingSafeEqual(d, a.digest);
  }

  const writeLog = (b, s, status, { tx = null, error = null, by }) => {
    try { db.run("INSERT INTO leaf_mover_log (batch, chain, step, from_addr, to_addr, asset, amount, usd, status, tx, error, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", b.id, b.chain, s.n, s.from, b.to, s.asset, s.amountRaw, s.usd ?? null, status, tx, error ? String(error).slice(0, 300) : null, by, now()); } catch { /* the log never blocks a move */ }
  };

  async function waitMined(rpc, hash) {
    const until = now() + receiptWaitMs;
    for (;;) {
      const r = await rpc.call("eth_getTransactionReceipt", [hash]).catch(() => null);
      if (r) return r.status === "0x1" ? "confirmed" : "reverted";
      if (now() >= until) return "timeout";
      await sleep(2000);
    }
  }

  async function run({ batchId, approval, by = "owner" } = {}) {
    const p = plans.get(String(batchId || ""));
    if (!p || now() - p.at > PLAN_TTL_MS) throw err("E_NOT_FOUND", "That batch is not in the current plan. Plan again, then approve it.");
    const b = p.batch;
    await refreshLive().catch(() => {});
    if (!liveOn(b.chain)) throw err("E_NOT_LIVE", "Moving opens when the vault factory on this chain goes live (beta, unaudited, up to $500 per vault). Nothing was moved.");
    if (!takeApproval(b.id, approval)) throw err("E_FORBIDDEN", "This batch needs your approval first (Approve and move). Nothing was moved.");
    if (running) throw err("E_BUSY", "Another batch is moving. Wait for it to finish.");
    if (!b.to || vaultOf(b.chain)?.toLowerCase() !== b.to.toLowerCase()) throw err("E_CONFLICT", "The vault address changed since this plan. Plan again. Nothing was moved.");
    const vc = vaultChains[b.chain];
    running = b.id;
    plans.delete(b.id); // a batch runs once
    const rpc = rpcFor(b.chain);
    const sender = senderFor(b.chain);
    const out = [];
    const emit = (name, d) => { try { bus.emit(name, d); } catch { /* */ } };
    emit("mover.started", { batchId: b.id, chain: b.chain, steps: b.steps.length, movesUsd: b.movesUsd });
    log(`moving batch ${b.id} on ${vc.name}: ${b.steps.length} transfer(s) to the Leaf Vault`);
    try {
      const nonces = new Map();
      for (const s of b.steps) {
        const step = { n: s.n, of: b.steps.length, from: s.from, asset: s.asset, amountRaw: s.amountRaw, usd: s.usd };
        try {
          if (!nonces.has(s.from)) nonces.set(s.from, BigInt(await rpc.call("eth_getTransactionCount", [s.from, "pending"])));
          const nonce = nonces.get(s.from);
          const gasPrice = BigInt(await rpc.call("eth_gasPrice", []));
          if (gasPrice > GAS_HEADROOM(BigInt(b.gasPrice))) throw err("E_GAS", `Network fees on ${vc.name} rose by more than half since the plan. Plan again.`);
          const gas = BigInt(s.gas);
          const bal = BigInt(await rpc.call("eth_getBalance", [s.from, "pending"]));
          let value = BigInt(s.value);
          if (bal < value + gas * gasPrice) {
            if (s.token) throw err("E_FUNDS", `Not enough ${b.native} left to pay the fee.`);
            value = bal - GAS_HEADROOM(gas * gasPrice); // the native coin moves what is left after this step's fee
            if (value <= 0n) throw err("E_FUNDS", `The wallet's ${b.native} balance changed since the plan. Plan again.`);
          }
          emit("mover.step", { batchId: b.id, chain: b.chain, ...step, status: "signing" });
          const signed = await signEvm(s.index, s.from, { chainId: vc.chainId, nonce, gasPrice, gas, to: s.to, value, data: s.data });
          const { hash } = await sender.send(signed.raw);
          nonces.set(s.from, nonce + 1n);
          writeLog(b, s, "sent", { tx: hash, by });
          emit("mover.step", { batchId: b.id, chain: b.chain, ...step, status: "sent", txHash: hash });
          const st = await waitMined(rpc, hash);
          if (st !== "confirmed") {
            const why = st === "reverted" ? "The transfer was reverted on-chain." : "The transfer was not confirmed in time. Check the wallet before moving again.";
            writeLog(b, s, st === "reverted" ? "failed" : "unconfirmed", { tx: hash, error: why, by });
            out.push({ ...step, status: st === "reverted" ? "failed" : "unconfirmed", txHash: hash, error: why });
            emit("mover.step", { batchId: b.id, chain: b.chain, ...step, status: "failed", txHash: hash, error: why });
            break;
          }
          writeLog(b, s, "confirmed", { tx: hash, by });
          out.push({ ...step, status: "confirmed", txHash: hash, valueRaw: (s.token ? BigInt(s.amountRaw) : value).toString() });
          emit("mover.step", { batchId: b.id, chain: b.chain, ...step, status: "confirmed", txHash: hash });
        } catch (e) {
          const why = String(e?.message || e).slice(0, 200);
          writeLog(b, s, "failed", { error: why, by });
          out.push({ ...step, status: "failed", error: why });
          emit("mover.step", { batchId: b.id, chain: b.chain, ...step, status: "failed", error: why });
          break;
        }
      }
    } finally { running = null; scanCache = null; }
    const failed = out.find((x) => x.status !== "confirmed") || null;
    const res = { batchId: b.id, chain: b.chain, to: b.to, ok: !failed && out.length === b.steps.length, done: out.filter((x) => x.status === "confirmed").length, of: b.steps.length, steps: out, stoppedAt: failed ? failed.n : null, error: failed?.error || null };
    emit(res.ok ? "mover.done" : "mover.failed", res);
    log(`batch ${b.id} on ${vc.name}: ${res.done} of ${res.of} moved${failed ? ", stopped at step " + failed.n : ""}`);
    return res;
  }

  const history = (limit = 50) => db.all("SELECT batch, chain, step, from_addr AS \"from\", to_addr AS \"to\", asset, amount, usd, status, tx, error, by, at FROM leaf_mover_log ORDER BY id DESC LIMIT ?", Math.max(1, Math.min(500, Number(limit) || 50)));

  return { scan, plan, approve, run, history, _plans: plans };
}

export const _test = { GAS_HEADROOM, NATIVE_GAS, TOKEN_GAS, WEI };
