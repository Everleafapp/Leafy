/**
 * sol-rpc.js — Solana JSON-RPC over the owner's own endpoint first, then the public ones.
 *
 *   createSolRpc({ getOwnUrl, publics, refuses, ws, fetchImpl, timeoutMs, lagMs, now })
 *     request(method, params, { send, timeoutMs }) → the JSON-RPC answer object ({ result } or { error })
 *     call(method, params, opts)                     → result, or throws SolRpcError
 *     wsUrls()                                       → [own ws URL?, ...public ws URLs]
 *     health(), inUse(), hasOwn()
 *
 * A call goes to the own endpoint (the `rpc_url` key) when it is ready, else to the public ones
 * in turn. HTTP 429, 5xx, a network error, a timeout, an unreadable answer or a JSON-RPC error
 * that means "this node will not do it" moves on to the next one. A method an endpoint refuses
 * (listed in rpcs.js, or learned from a -32601 "method not found") is not asked of it again for
 * that method. A failing endpoint cools down with backoff; the own one also steps aside while its
 * smoothed answer time is over `lagMs` and comes back with the first good answer after that.
 * Health is learned from real calls only; nothing is probed in the background.
 *
 * Sending (send: true) also goes own first; a public endpoint is asked with the same signed bytes
 * only when the own one did not take it (network error, 429/5xx). A JSON-RPC error about the
 * transaction itself is the answer and is never resent.
 *
 * URLs may carry an API key: errors, health and inUse() carry the host only.
 */
import { SOL_RPCS, hostOf } from "./rpcs.js";

export class SolRpcError extends Error {
  constructor(message, { code, data, network = false, status = 0, tried = [] } = {}) { super(message); this.name = "SolRpcError"; this.rpcCode = code; this.data = data; this.network = network; this.status = status; this.tried = tried; }
}

/** Turn a ws(s) URL into its http twin; http(s) stays. null for anything else. */
export function httpOf(url) {
  const u = String(url || "").trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (/^wss:\/\//i.test(u)) return "https://" + u.slice(6);
  if (/^ws:\/\//i.test(u)) return "http://" + u.slice(5);
  return null;
}
/** Turn an http(s) URL into its websocket twin; ws(s) stays. null for anything else. */
export function wsOf(url) {
  const u = String(url || "").trim();
  if (/^wss?:\/\//i.test(u)) return u;
  if (/^https:\/\//i.test(u)) return "wss://" + u.slice(8);
  if (/^http:\/\//i.test(u)) return "ws://" + u.slice(7);
  return null;
}

/** A JSON-RPC error that says "ask another node", not "your request is wrong". */
const nodeRefusal = (err) => {
  const m = String(err?.message || "").toLowerCase();
  return err?.code === -32601 || err?.code === -32005 || err?.code === 429 || /method not found|not supported|disabled|not available|unavailable|rate limit|too many requests|capacity|try again later|timed out|timeout/.test(m);
};

export function createSolRpc({ getOwnUrl = async () => null, publics = SOL_RPCS.http, refuses = SOL_RPCS.refuses, ws = SOL_RPCS.ws, fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 8000, lagMs = 1500, now = Date.now } = {}) {
  const state = new Map(); // url -> health
  const st = (url, own) => {
    let s = state.get(url);
    if (!s) { s = { url, own, fails: 0, coolUntil: 0, usedAt: 0, okAt: 0, calls: 0, ema: 0, lagStrikes: 0, lagging: false, off: new Map((refuses?.[url] || []).map((m) => [m, Infinity])) }; state.set(url, s); }
    s.own = own;
    return s;
  };
  let tick = 0, id = 1, last = null;

  async function ownUrl() { try { return httpOf(await getOwnUrl()); } catch { return null; } }

  async function order(method) {
    const t = now();
    const own = await ownUrl();
    const list = [...(own ? [st(own, true)] : []), ...publics.filter((u) => u !== own).map((u) => st(u, false))];
    const usable = list.filter((s) => !((s.off.get(method) || 0) > t));
    const ready = usable.filter((s) => s.coolUntil <= t).sort((a, b) => Number(b.own) - Number(a.own) || a.fails - b.fails || a.usedAt - b.usedAt);
    const cooling = usable.filter((s) => s.coolUntil > t).sort((a, b) => a.coolUntil - b.coolUntil);
    return [...ready, ...cooling];
  }
  const fail = (s, status) => { s.fails++; s.ema = 0; s.coolUntil = now() + Math.max(status === 429 ? 15_000 : 0, Math.min(60_000, 1000 * 2 ** Math.min(6, s.fails))); };
  const ok = (s, ms) => {
    s.fails = 0; s.okAt = now(); s.coolUntil = 0; last = s;
    if (!s.own) return;
    s.ema = s.ema ? s.ema * 0.7 + ms * 0.3 : ms;
    if (s.ema > lagMs) { s.lagStrikes++; s.lagging = true; s.ema = 0; s.coolUntil = now() + Math.min(120_000, 5000 * 2 ** Math.min(5, s.lagStrikes - 1)); }
    else if (ms <= lagMs) { s.lagStrikes = 0; s.lagging = false; }
  };

  async function once(s, body, ms) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    s.calls++; s.usedAt = ++tick;
    try {
      const res = await fetchImpl(s.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ac.signal });
      if (res.status === 429 || res.status >= 500 || !res.ok) return { bad: true, status: res.status, why: "HTTP " + res.status };
      let j;
      try { j = await res.json(); } catch { return { bad: true, status: res.status, why: "unreadable answer" }; }
      if (!j || typeof j !== "object" || (!("result" in j) && !j.error)) return { bad: true, status: res.status, why: "no result" };
      return { j };
    } catch (e) {
      return { bad: true, status: 0, why: e?.name === "AbortError" ? "timeout" : "network error" };
    } finally { clearTimeout(timer); }
  }

  /** → the JSON-RPC answer object. Throws SolRpcError (network: true) when no endpoint answered. */
  async function request(method, params = [], { send = false, timeoutMs: tms = timeoutMs } = {}) {
    const tried = [];
    let lastStatus = 0;
    for (const s of await order(method)) {
      const t0 = now();
      const r = await once(s, { jsonrpc: "2.0", id: id++, method, params }, tms);
      if (r.bad) {
        tried.push({ host: hostOf(s.url), own: s.own, error: r.why });
        lastStatus = r.status || lastStatus;
        fail(s, r.status);
        continue;
      }
      const err = r.j.error;
      if (err && nodeRefusal(err)) {
        tried.push({ host: hostOf(s.url), own: s.own, error: String(err.message || "refused").slice(0, 80) });
        if (err.code === -32601 || /method not found|not supported|disabled/i.test(String(err.message || ""))) s.off.set(method, now() + 3_600_000);
        else fail(s, 429);
        continue;
      }
      ok(s, now() - t0);
      return r.j;
    }
    const busy = lastStatus === 429;
    throw new SolRpcError(busy ? "the Solana network is busy (rate limited), try again in a moment" : lastStatus >= 500 ? `the Solana network had an error (${lastStatus})` : `could not reach the Solana network${send ? " to send" : ""}`, { network: true, status: lastStatus, tried });
  }

  async function call(method, params = [], opts = {}) {
    const j = await request(method, params, opts);
    if (j.error) throw new SolRpcError(String(j.error.message || "rpc error").slice(0, 200), { code: j.error.code, data: j.error.data });
    return j.result;
  }

  return {
    request,
    call,
    hasOwn: async () => !!(await ownUrl()),
    /** Websocket URLs to try in turn: the own endpoint's twin first, then the public ones. */
    async wsUrls() {
      let own = null;
      try { own = wsOf(await getOwnUrl()); } catch { /* none */ }
      return [...(own ? [own] : []), ...ws.filter((u) => u !== own)];
    },
    health: () => [...state.values()].map((s) => ({ host: hostOf(s.url), own: s.own, ok: s.coolUntil <= now() && s.fails === 0, fails: s.fails, calls: s.calls, cooldownMs: Math.max(0, s.coolUntil - now()), lagging: s.lagging && s.coolUntil > now(), answerMs: Math.round(s.ema), refuses: [...s.off.entries()].filter(([, u]) => u > now()).map(([m]) => m) })),
    inUse: () => (last ? { host: hostOf(last.url), own: last.own } : null),
  };
}

/**
 * A websocket URL rotator for a long-lived subscription: own first; after `maxFails` connects in a
 * row that never got subscribed it moves to the next URL. A connection that was up and later drops
 * goes back to the first (own) URL once it has been away from it for `homeAfterMs`.
 */
export function createWsRotation({ urls, maxFails = 2, homeAfterMs = 10 * 60_000, now = Date.now }) {
  let i = 0, fails = 0, leftHomeAt = null;
  let list = [];
  return {
    async next() {
      list = (await urls()) || [];
      if (!list.length) return null;
      if (i >= list.length) i = 0;
      return list[i];
    },
    /** The connect never reached a subscription. */
    failed() {
      if (++fails >= maxFails && list.length > 1) { fails = 0; i = (i + 1) % list.length; if (i === 0) leftHomeAt = null; else if (leftHomeAt === null) leftHomeAt = now(); }
    },
    subscribed() { fails = 0; },
    /** An established connection dropped. */
    dropped() { if (i !== 0 && leftHomeAt !== null && now() - leftHomeAt > homeAfterMs) { i = 0; leftHomeAt = null; fails = 0; } },
    index: () => i,
    current: () => list[i] || null,
  };
}
