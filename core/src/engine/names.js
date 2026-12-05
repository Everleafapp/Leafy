/**
 * names.js — name, symbol and metadata link for coins we first met through a
 * trade (so we never saw their create event). Read from the mint account's
 * Token-2022 metadata extension with one getAccountInfo call.
 *
 * Coins on the old token program keep their name in a separate Metaplex
 * account; those stay unnamed here.
 *
 * Everything returned is attacker-chosen text: display data only.
 */
import { SOL_RPCS } from "../chain/rpcs.js";
import { createSolRpc } from "../chain/sol-rpc.js";

export const DEFAULT_RPC_HTTP = SOL_RPCS.http[0];

/** Turn a ws(s) RPC URL into its http form; leave http(s) alone. */
export function httpUrlOf(url) {
  if (!url) return DEFAULT_RPC_HTTP;
  const u = String(url).trim();
  if (u.startsWith("https://") || u.startsWith("http://")) return u;
  if (u.startsWith("wss://")) return "https://" + u.slice(6);
  if (u.startsWith("ws://")) return "http://" + u.slice(5);
  return DEFAULT_RPC_HTTP;
}

const clean = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "").trim().slice(0, n) : "");

/** Pull { name, symbol, uri } out of a jsonParsed getAccountInfo result, or null. */
export function parseMintInfo(result) {
  const info = result?.value?.data?.parsed?.info;
  const ext = Array.isArray(info?.extensions) ? info.extensions.find((e) => e?.extension === "tokenMetadata") : null;
  const s = ext?.state;
  if (!s || typeof s !== "object") return null;
  const name = clean(s.name, 64), symbol = clean(s.symbol, 24), uri = clean(s.uri, 300);
  if (!name && !symbol) return null;
  return { name, symbol, ...(uri ? { uri } : {}) };
}

/**
 * A small queue: each mint is asked for once, at most `perSec` requests a
 * second, `concurrency` at a time, over the own endpoint first and the public ones after it
 * (chain/sol-rpc.js). When every endpoint is rate limited the queue pauses for a while.
 */
export function createNameFetcher({ getRpcUrl = async () => null, onName, perSec = 3, concurrency = 2, maxQueue = 200, timeoutMs = 6000, fetchImpl = (...a) => globalThis.fetch(...a), sol = null, log = () => {} }) {
  const pool = sol || createSolRpc({ getOwnUrl: async () => { const u = await getRpcUrl(); return u ? httpUrlOf(u) : null; }, fetchImpl, timeoutMs });
  const tried = new Set(), queue = [];
  let active = 0, pausedUntil = 0, lastAt = 0, timer = null, stopped = false;
  const st = { asked: 0, named: 0, failed: 0, limited: 0 };

  async function one(mint) {
    st.asked++;
    let j;
    try { j = await pool.request("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]); } catch (e) {
      if (e?.status === 429) { st.limited++; pausedUntil = Date.now() + 15_000; tried.delete(mint); return; }
      st.failed++; return;
    }
    if (j?.error) { st.failed++; return; }
    const m = parseMintInfo(j?.result);
    if (m) { st.named++; onName(mint, m); }
  }

  function pump() {
    timer = null;
    if (stopped) return;
    const now = Date.now();
    const gap = 1000 / perSec;
    while (queue.length && active < concurrency && now >= pausedUntil && now - lastAt >= gap) {
      const mint = queue.shift();
      lastAt = Date.now(); active++;
      one(mint).catch(() => { st.failed++; }).finally(() => { active--; schedule(); });
      break; // one per tick keeps the spacing
    }
    schedule();
  }
  function schedule() {
    if (timer || stopped || !queue.length) return;
    const wait = Math.max(1000 / perSec, pausedUntil - Date.now(), 0);
    timer = setTimeout(pump, wait);
    timer.unref?.();
  }

  return {
    enqueue(mint) {
      if (stopped || typeof mint !== "string" || tried.has(mint) || queue.length >= maxQueue) return false;
      tried.add(mint);
      if (tried.size > 20_000) tried.clear();
      queue.push(mint);
      schedule();
      return true;
    },
    stop() { stopped = true; clearTimeout(timer); queue.length = 0; },
    stats: () => ({ ...st, queued: queue.length }),
    inUse: () => pool.inUse(),
  };
}
