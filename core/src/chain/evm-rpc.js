/**
 * evm-rpc.js — read-only JSON-RPC over a pool of endpoints with failover. Nothing here can
 * send a transaction: the method allow-list below has no eth_sendRawTransaction /
 * eth_sendTransaction / personal_* / eth_sign*.
 *
 * Each endpoint keeps a health score, learned from real calls only (nothing is probed in the
 * background). On a network error, a timeout, HTTP 429/5xx or a JSON-RPC error that means
 * "this node will not do it" (limit exceeded, range too large, method disabled) a call moves
 * to the next endpoint. An endpoint that refuses eth_getLogs is not asked for logs again for
 * 10 minutes. An endpoint that fails is cooled down for a while with backoff.
 *
 * The owner's own (or paid) endpoint, marked `own`, is asked first. It steps aside while it
 * cools down: after a failure or a timeout, when its smoothed answer time goes over `lagMs`
 * (~1.5 s), and for one call when it has not answered within `hedgeMs` (~1.2 s): then the best
 * public endpoint is asked too and the first good answer wins. The public endpoints answer in
 * turn while it cools (with backoff); the first good answer after the cooldown makes it first
 * again. Without an own endpoint the public ones are used as before: the one that answered
 * last stays first, or in turn with `rotate`.
 *
 * An endpoint marked `lastResort` is only asked when every other ready one has failed for this
 * call (kept for callers that want the old order).
 *
 * The chain lists live in rpcs.js (checked 2026-12-05).
 */
import { EVM_RPCS, publicPool, hostOf, ownEvmEndpoints } from "./rpcs.js";

export const BSC_HTTP_POOL = publicPool("bsc");
export const BSC_WS_URL = EVM_RPCS.bsc.ws[0];

/** Elysium (Kinetiq's Hyperliquid Layer 2, chain id 99901, gas coin HYPE). */
export const ELYSIUM = { id: "elysium", name: "Elysium", native: "HYPE", chainId: 99901, chainIdHex: "0x1863d" };
export const ELYSIUM_HTTP_POOL = publicPool("elysium");

/** Public pool first, the owner's own endpoints after it, marked as the last resort (the old order). */
export const withOwnEndpoints = (pool, own = []) => [...pool, ...own.map((e) => ({ maxRange: 500, ...(typeof e === "string" ? { url: e } : e), own: false, lastResort: true }))];
/** The owner's own endpoints first (marked `own`), the public pool after them. */
export const withOwnFirst = (pool, own = []) => [...own.map((e) => ({ maxRange: 500, ...(typeof e === "string" ? { url: e } : e), own: true, lastResort: false })), ...pool.filter((p) => !own.some((o) => (typeof o === "string" ? o : o.url) === p.url))];

const READ_METHODS = new Set(["eth_blockNumber", "eth_getLogs", "eth_call", "eth_getBalance", "eth_chainId", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getCode", "eth_gasPrice", "eth_getTransactionCount", "eth_estimateGas"]);

export class RpcPoolError extends Error {
  constructor(message, { code = "E_RPC", tried = [] } = {}) { super(message); this.code = code; this.tried = tried; }
}

/** Errors that say "ask someone else", not "your request is wrong". */
export function isNodeRefusal(err) {
  const m = String(err?.message || "").toLowerCase();
  return err?.code === -32005 || err?.code === -32601 || err?.code === 429 || /limit exceeded|range|too many|rate|not supported|disabled|unavailable|timeout|capacity|exceed|try again|block range|is limited/.test(m);
}
const isLogsRefusal = (err) => { const m = String(err?.message || "").toLowerCase(); return err?.code === -32005 || /limit exceeded|range|is limited|block range|too many/.test(m); };

/**
 * createEvmRpc({ endpoints, fetchImpl, timeoutMs, now, rotate, lagMs, hedgeMs })
 *   call(method, params)   → result (throws RpcPoolError when every endpoint failed)
 *   getLogs(filter)        → logs, split into chunks the chosen endpoint accepts
 *   blockNumber(), ethCall(to, data, block), balance(address)
 *   health()               → [{ url, host, own, ok, fails, calls, cooldownMs, logs, lagging, answerMs }]
 *   inUse()                → { host, own } of the endpoint that answered last (host only), or null
 */
export function createEvmRpc({ endpoints = BSC_HTTP_POOL, fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 6000, now = Date.now, rotate = false, lagMs = 1500, hedgeMs = 1200 } = {}) {
  const eps = endpoints.map((e) => (typeof e === "string" ? { url: e, maxRange: 500 } : { maxRange: 500, ...e })).map((e) => ({
    ...e, own: !!e.own, lastResort: !!e.lastResort && !e.own, fails: 0, okAt: 0, failAt: 0, usedAt: 0, coolUntil: 0, logsOffUntil: e.maxRange === 0 ? Infinity : 0, calls: 0,
    ema: 0, lagStrikes: 0, lagging: false, hedges: 0,
  }));
  const hasOwn = eps.some((e) => e.own);
  const turn = rotate || hasOwn; // the public endpoints take turns while the own one cools down
  let tick = 0;
  let id = 1;
  let last = null;

  const order = (needLogs) => {
    const t = now();
    const usable = eps.filter((e) => !needLogs || e.logsOffUntil <= t);
    const rank = (e) => (e.own ? 0 : e.lastResort ? 2 : 1);
    const ready = usable.filter((e) => e.coolUntil <= t).sort((a, b) => rank(a) - rank(b) || a.fails - b.fails || (turn && !a.own ? a.usedAt - b.usedAt : b.okAt - a.okAt));
    const cooling = usable.filter((e) => e.coolUntil > t).sort((a, b) => Number(a.lastResort) - Number(b.lastResort) || a.coolUntil - b.coolUntil);
    return [...ready, ...cooling]; // a cooling endpoint is asked after every ready one, not never
  };
  const fail = (e) => { e.fails++; e.failAt = now(); e.coolUntil = now() + Math.min(60_000, 1000 * 2 ** Math.min(6, e.fails)); e.ema = 0; };
  const ok = (e, ms) => {
    e.fails = 0; e.okAt = now(); e.coolUntil = 0; last = e;
    if (!e.own || !(ms >= 0)) return;
    e.ema = e.ema ? e.ema * 0.7 + ms * 0.3 : ms;
    if (e.ema > lagMs) {
      // answers, but slowly: the public endpoints carry the calls for a while (backoff), then it is asked again
      e.lagStrikes++; e.lagging = true; e.ema = 0;
      e.coolUntil = now() + Math.min(120_000, 5000 * 2 ** Math.min(5, e.lagStrikes - 1));
    } else if (ms <= lagMs) { e.lagStrikes = 0; e.lagging = false; }
  };

  async function once(e, method, params) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    e.calls++;
    e.usedAt = ++tick;
    try {
      const r = await fetchImpl(e.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }), signal: ac.signal });
      if (!r.ok) { const err = new Error("HTTP " + r.status); err.code = r.status === 429 ? 429 : -32000; err.http = r.status; throw err; }
      const j = await r.json();
      if (j?.error) { const err = new Error(String(j.error.message || "rpc error")); err.code = j.error.code; err.rpc = true; throw err; }
      if (!j || !("result" in j)) { const err = new Error("no result"); err.code = -32000; throw err; }
      return j.result;
    } catch (err) {
      if (err?.name === "AbortError") { const t = new Error("timeout"); t.code = -32000; throw t; }
      throw err;
    } finally { clearTimeout(timer); }
  }

  /** One endpoint, with its bookkeeping. → { ok, value } | { fatal: RpcPoolError } | { next: true } */
  async function attempt(e, method, params, tried) {
    const t0 = now();
    try {
      const value = await once(e, method, params);
      ok(e, now() - t0);
      return { ok: true, value };
    } catch (err) {
      tried.push({ host: hostOf(e.url), url: e.url, error: String(err.message || err).slice(0, 120) });
      if (method === "eth_getLogs" && isLogsRefusal(err)) { e.logsOffUntil = now() + 600_000; return { next: true }; }
      // a plain JSON-RPC error that is about the request (bad params, execution reverted) is the answer
      if (err?.rpc && !isNodeRefusal(err)) { ok(e, now() - t0); return { fatal: new RpcPoolError(err.message, { code: "E_RPC_ERROR", tried }) }; }
      fail(e);
      return { next: true };
    }
  }

  /** The own endpoint first; with no answer in hedgeMs the best public one is asked too, first good answer wins. */
  function hedged(e, alt, method, params, tried) {
    return new Promise((resolve) => {
      let done = false, pending = 1, altOn = false;
      const finish = (r) => { done = true; clearTimeout(timer); resolve(r); };
      const settle = (r) => {
        if (done) return;
        pending--;
        if (r.ok || r.fatal) finish(r);
        else if (!altOn) startAlt(); // the own one failed before the hedge time: ask the public one at once
        else if (pending === 0) finish(r);
      };
      const startAlt = () => {
        if (altOn || done) return;
        altOn = true; pending++; e.hedges++; clearTimeout(timer);
        attempt(alt, method, params, tried).then(settle);
      };
      const timer = setTimeout(startAlt, hedgeMs);
      timer.unref?.();
      attempt(e, method, params, tried).then(settle);
    });
  }

  async function call(method, params = [], { logs = false, span = 0 } = {}) {
    if (!READ_METHODS.has(method)) throw new RpcPoolError("method not allowed here: " + method, { code: "E_FORBIDDEN" });
    const tried = [];
    const needLogs = logs || method === "eth_getLogs";
    const list = order(needLogs);
    const asked = new Set();
    for (const e of list) {
      if (asked.has(e)) continue;
      asked.add(e);
      let r;
      const alt = e.own && hedgeMs > 0 && e.coolUntil <= now() ? list.find((x) => !x.own && !asked.has(x) && x.coolUntil <= now() && (!span || x.maxRange >= span)) : null;
      if (alt) { asked.add(alt); r = await hedged(e, alt, method, params, tried); } // both failed: on down the list
      else r = await attempt(e, method, params, tried);
      if (r.ok) return r.value;
      if (r.fatal) throw r.fatal;
    }
    throw new RpcPoolError("every RPC endpoint failed for " + method, { code: "E_RPC_DOWN", tried });
  }

  /** eth_getLogs over [from, to], chunked to what the endpoints accept. */
  async function getLogs({ fromBlock, toBlock, address, topics }) {
    const from = Number(fromBlock), to = Number(toBlock);
    if (!(to >= from)) return [];
    const out = [];
    let b = from;
    while (b <= to) {
      const best = order(true)[0];
      const span = Math.max(1, Math.min(best?.maxRange || 50, to - b + 1));
      const filter = { fromBlock: "0x" + b.toString(16), toBlock: "0x" + (b + span - 1).toString(16), address };
      if (topics) filter.topics = topics;
      out.push(...((await call("eth_getLogs", [filter], { logs: true, span })) || []));
      b += span;
    }
    return out;
  }

  return {
    call,
    getLogs,
    blockNumber: async () => Number.parseInt(await call("eth_blockNumber", []), 16),
    ethCall: (to, data, block = "latest") => call("eth_call", [{ to, data }, block]),
    balance: async (address) => BigInt(await call("eth_getBalance", [address, "latest"])),
    health: () => eps.map((e) => ({ url: e.url, host: hostOf(e.url), own: e.own, lastResort: e.lastResort, ok: e.coolUntil <= now() && e.fails === 0, fails: e.fails, calls: e.calls, cooldownMs: Math.max(0, e.coolUntil - now()), logs: e.logsOffUntil <= now(), lagging: e.lagging && e.coolUntil > now(), answerMs: Math.round(e.ema), hedges: e.hedges })),
    inUse: () => (last ? { host: hostOf(last.url), own: last.own } : null),
  };
}

/**
 * createChainRpc({ chain, keys, extra, pool, recheckMs, ...createEvmRpc options })
 * One chain's pool with the owner's own endpoint first: the chain's key in the secure store
 * (rpcs.js ownKey) and any `extra()` https URLs. The own endpoints are looked up again at most
 * every `recheckMs` (the store answers from its memory cache), and the pool is rebuilt only when
 * they changed. Same calls as createEvmRpc; health() and inUse() show hosts only.
 */
export function createChainRpc({ chain, keys = null, extra = () => [], pool = publicPool(chain), recheckMs = 5000, ...opts }) {
  let cur = null, sig = null, at = 0, own = 0;
  async function get() {
    if (cur && Date.now() - at < recheckMs) return cur;
    let mine = [];
    try { mine = await ownEvmEndpoints(chain, keys, extra() || []); } catch { /* none */ }
    at = Date.now();
    const s = mine.map((e) => e.url).join("\n");
    if (!cur || s !== sig) { sig = s; own = mine.length; cur = createEvmRpc({ endpoints: withOwnFirst(pool, mine), ...opts }); }
    return cur;
  }
  return {
    get,
    call: async (...a) => (await get()).call(...a),
    getLogs: async (...a) => (await get()).getLogs(...a),
    blockNumber: async () => (await get()).blockNumber(),
    ethCall: async (...a) => (await get()).ethCall(...a),
    balance: async (...a) => (await get()).balance(...a),
    health: () => (cur ? cur.health().map(({ url, ...h }) => h) : []), // no URLs out of here: they may carry a key
    inUse: () => cur?.inUse() ?? null,
    ownCount: () => own,
    publicCount: () => pool.length,
  };
}
