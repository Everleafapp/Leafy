/**
 * client.js — the website's funded-account routes, read through the market relay (the same host as market data:
 * the market setting, else the phone-link relay's host, else everleaf-app.xyz). Only the public routes are called,
 * GET only, nothing about the owner is sent:
 *
 *   /api/funded/config        tiers and their rules, phase, flags, eligibility
 *   /api/funded/leaderboard   trimmed public rows (?tier=<id> for one tier)
 *
 * The account routes (/api/funded/me, entering, paper trades) need a site sign-in that the desktop does not hold.
 *
 * Every answer is untrusted: size-capped, parsed in a try, copied field by field into known shapes. Answers are
 * cached (config 60 s, leaderboard 20 s), the same request in flight is shared, and an older copy is served
 * (marked stale) while the site does not answer, so the Funded screen never goes blank because of a hiccup.
 */

export const FUNDED_TTL = { config: 60_000, board: 20_000 };
const MAX_BODY = 1024 * 1024;
const STALE_FOR = 30 * 60_000;

export class FundedError extends Error {
  constructor(code, message, status = 0) { super(message); this.code = code; this.status = status; }
}

const n = (v, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const nOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v, max = 80) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "");
const sOrNull = (v, max) => { const x = s(v, max); return x || null; };
const MODES = new Set(["paper", "own"]);
const STATUS = new Set(["active", "passed", "failed", "quit"]);
const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

export function cleanTier(t) {
  if (!t || typeof t !== "object" || !ID.test(String(t.id))) return null;
  return {
    id: t.id, name: s(t.name, 40) || t.id, chain: s(t.chain, 16),
    modes: (Array.isArray(t.modes) ? t.modes : []).filter((m) => MODES.has(m)).slice(0, 2),
    accountSize: n(t.accountSize), minOwnBalance: n(t.minOwnBalance), targetPct: n(t.targetPct), maxDrawdownPct: n(t.maxDrawdownPct),
    dailyLossPct: n(t.dailyLossPct), minTrades: Math.max(0, Math.round(n(t.minTrades))), minDays: Math.max(0, Math.round(n(t.minDays))),
    maxDays: Math.max(1, Math.round(n(t.maxDays, 30))), minLiquidityUsd: n(t.minLiquidityUsd), minCoinAgeHours: n(t.minCoinAgeHours),
    fundedSizeUsd: n(t.fundedSizeUsd), active: t.active !== false,
  };
}

export function cleanRow(r) {
  if (!r || typeof r !== "object" || !s(r.id, 64)) return null;
  return {
    id: s(r.id, 64), publicName: s(r.publicName, 64) || "Unnamed", tierName: s(r.tierName, 40), chain: s(r.chain, 16),
    mode: MODES.has(r.mode) ? r.mode : "paper", status: STATUS.has(r.status) ? r.status : "active", wallet: sOrNull(r.wallet, 64),
    pnlPct: n(r.pnlPct), maxDrawdownPct: Math.abs(n(r.maxDrawdownPct)), worstDayPct: Math.abs(n(r.worstDayPct)),
    trades: Math.max(0, Math.round(n(r.trades))), days: Math.max(0, Math.round(n(r.days))),
    startedAt: n(r.startedAt), endedAt: nOrNull(r.endedAt), tradesRoot: /^0x[0-9a-fA-F]{64}$/.test(r.tradesRoot) ? r.tradesRoot : "",
  };
}

export function cleanConfig(c) {
  if (!c || typeof c !== "object") throw new FundedError("E_UPSTREAM", "The site sent funded settings Leafy could not read.");
  const st = c.stake && typeof c.stake === "object" ? c.stake : {};
  const el = c.eligibility && typeof c.eligibility === "object" ? c.eligibility : {};
  return {
    live: c.live === true, phase: [1, 2, 3].includes(c.phase) ? c.phase : 1,
    tiers: (Array.isArray(c.tiers) ? c.tiers : []).slice(0, 50).map(cleanTier).filter(Boolean),
    stake: { leafLaunched: st.leafLaunched === true, token: sOrNull(st.token, 64), twapDays: n(st.twapDays, 7) },
    attester: sOrNull(c.attester, 64), attestChain: s(c.attestChain, 16),
    eligibility: { allowed: el.allowed !== false, country: sOrNull(el.country, 2), reason: sOrNull(el.reason, 200) },
  };
}

export function cleanBoard(b) {
  if (!b || typeof b !== "object") throw new FundedError("E_UPSTREAM", "The site sent a leaderboard Leafy could not read.");
  return { rows: (Array.isArray(b.rows) ? b.rows : []).slice(0, 500).map(cleanRow).filter(Boolean), ts: n(b.ts) };
}

async function readCapped(res) {
  if (!res.body?.getReader) return (await res.text()).slice(0, MAX_BODY);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel().catch(() => {}); throw new FundedError("E_UPSTREAM", "The site's answer was too large."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return "the site"; } };

/**
 * createFundedClient({ baseUrl: () => string, fetch?, now?, timeoutMs?, userAgent? })
 * → { config({fresh}), board({tier, fresh}), status() }; answers carry { at, stale }.
 */
export function createFundedClient({ baseUrl, fetch: doFetch = globalThis.fetch, now = Date.now, timeoutMs = 8000, userAgent = "Leafy-agent" } = {}) {
  const cache = new Map(); // path -> { value, at }
  const inflight = new Map();
  const st = { base: "", okAt: null, error: null };

  async function fetchJson(path) {
    const base = baseUrl();
    if (base !== st.base) { st.base = base; cache.clear(); st.okAt = null; st.error = null; }
    let res;
    try {
      res = await doFetch(base + path, { method: "GET", headers: { accept: "application/json", "user-agent": userAgent }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
      throw new FundedError("E_RELAY_DOWN", timeout ? `${hostOf(base)} did not answer in ${Math.round(timeoutMs / 1000)} s.` : `Could not reach ${hostOf(base)}.`);
    }
    const text = await readCapped(res);
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (res.ok && body && typeof body === "object") return body;
    if (res.status === 404) throw new FundedError("E_NOT_FOUND", `${hostOf(base)} has no funded accounts yet.`, 404);
    if (res.status === 429) throw new FundedError("E_RATE", `${hostOf(base)} asked Leafy to slow down.`, 429);
    const msg = s(body?.error?.message, 200);
    throw new FundedError(res.ok ? "E_UPSTREAM" : "E_UPSTREAM", msg || `${hostOf(base)} answered ${res.status}.`, res.status);
  }

  async function get(path, ttl, shape, fresh) {
    const t = now();
    const hit = cache.get(path);
    if (hit && !fresh && t - hit.at < ttl) return { ...hit.value, at: hit.at, stale: false };
    if (inflight.has(path)) return inflight.get(path);
    const p = (async () => {
      try {
        const value = shape(await fetchJson(path));
        const at = now();
        cache.set(path, { value, at });
        st.okAt = at; st.error = null;
        return { ...value, at, stale: false };
      } catch (e) {
        st.error = e instanceof FundedError ? e.message : "The funded routes could not be read.";
        if (hit && now() - hit.at < STALE_FOR) return { ...hit.value, at: hit.at, stale: true };
        throw e instanceof FundedError ? e : new FundedError("E_UPSTREAM", st.error);
      } finally { inflight.delete(path); }
    })();
    inflight.set(path, p);
    return p;
  }

  return {
    config: ({ fresh = false } = {}) => get("/api/funded/config", FUNDED_TTL.config, cleanConfig, fresh),
    board: ({ tier, fresh = false } = {}) => {
      if (tier !== undefined && tier !== null && tier !== "" && !ID.test(String(tier))) throw new FundedError("E_BAD", "That is not a tier id.");
      return get("/api/funded/leaderboard" + (tier ? "?tier=" + encodeURIComponent(tier) : ""), FUNDED_TTL.board, cleanBoard, fresh);
    },
    status: () => ({ base: st.base || baseUrl(), okAt: st.okAt, error: st.error }),
  };
}
