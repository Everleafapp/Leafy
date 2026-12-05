/**
 * evm-send.js — hands one already-signed EVM transaction to the network, with failover over the
 * chain's pool: the owner's own endpoint first (rpcs.js ownKey, from the secure store), then the
 * public ones in the registry's order. The only method here is eth_sendRawTransaction; reads stay
 * in evm-rpc.js, which cannot send.
 *
 * Sending the same signed bytes twice is safe (same nonce, same hash): a node that already has
 * them ("already known") counts as a success. The hash is worked out here from the bytes, so a
 * node that answers with a different hash is not believed and the next one is asked.
 * Only hosts are ever reported (a URL may carry a key).
 */
import { publicPool, hostOf, ownEvmEndpoints } from "./rpcs.js";
import { txHashOf } from "./evm-tx.js";

export class SendError extends Error {
  constructor(message, { code = "E_SEND", tried = [], refused = false } = {}) { super(message); this.code = code; this.tried = tried; this.refused = refused; }
}

/** Answers that mean the node already has these exact bytes. */
const KNOWN = /already known|known transaction|already imported|alreadyknown|transaction already exists/i;
/** Answers about the transaction itself (every node would say the same): stop, do not ask the next. */
const REFUSED = /nonce too low|insufficient funds|intrinsic gas|gas limit|exceeds block gas|invalid sender|invalid signature|replacement transaction underpriced|underpriced|execution reverted|tx fee .* exceeds/i;

/**
 * createEvmSender({ chain, keys, pool, fetchImpl, timeoutMs })
 *   send(raw) → { hash, host }   throws SendError (refused: true when the network said no to the transaction itself)
 */
export function createEvmSender({ chain, keys = null, pool = publicPool(chain), fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 10_000 } = {}) {
  let id = 1;
  async function endpoints() {
    let own = [];
    try { own = await ownEvmEndpoints(chain, keys); } catch { /* none */ }
    const urls = [...own.map((e) => e.url), ...pool.map((e) => (typeof e === "string" ? e : e.url))];
    return [...new Set(urls)];
  }
  async function post(url, raw) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "eth_sendRawTransaction", params: [raw] }), signal: ac.signal });
      if (!r.ok) return { next: "HTTP " + r.status };
      const j = await r.json().catch(() => null);
      if (!j || typeof j !== "object") return { next: "unreadable answer" };
      if (j.error) return { error: String(j.error.message || "rpc error").slice(0, 160) };
      return { result: j.result };
    } catch (e) {
      return { next: e?.name === "AbortError" ? "timeout" : "network error" };
    } finally { clearTimeout(t); }
  }
  return {
    async send(raw) {
      if (!/^0x[0-9a-fA-F]+$/.test(String(raw || ""))) throw new SendError("not signed transaction bytes", { code: "E_BAD_REQUEST" });
      const hash = txHashOf(raw);
      const tried = [];
      for (const url of await endpoints()) {
        const host = hostOf(url);
        const a = await post(url, raw);
        if (a.result !== undefined) {
          if (String(a.result).toLowerCase() === hash) return { hash, host };
          tried.push({ host, error: "answered with another hash" });
          continue;
        }
        if (a.error && KNOWN.test(a.error)) return { hash, host };
        if (a.error && REFUSED.test(a.error)) throw new SendError("The network refused the transaction: " + a.error, { code: "E_REFUSED", tried: [...tried, { host, error: a.error }], refused: true });
        tried.push({ host, error: a.next || a.error });
      }
      throw new SendError("Every endpoint failed to take the transaction.", { code: "E_RPC_DOWN", tried });
    },
  };
}
