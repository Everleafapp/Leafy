/**
 * relay.js — the site's public Leaf endpoints, used read-only except for POST /api/relay/:chain.
 *   GET  /api/scan/:chain/:address    is a wallet's public key exposed?
 *   GET  /api/vault/config            factories and relayers per chain (the live truth)
 *   GET  /api/vault/:chain/:address   a vault's state (?root=&salt= for one not deployed yet)
 *   POST /api/relay/:chain            submit a signed batch; the vault repays the gas, capped
 * Anyone can relay a signed batch, so this server is a convenience, not a gatekeeper. Nothing secret
 * is ever sent: a signature is public the moment it is used.
 */
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export class RelayError extends Error { constructor(code, message, status = 0) { super(message); this.code = code; this.status = status; } }

export function createLeafRelay({ baseUrl, fetch = globalThis.fetch, timeoutMs = 12_000, userAgent = "Everleaf-agent" }) {
  async function req(path, { method = "GET", body } = {}) {
    const base = String(baseUrl() || "").replace(/\/+$/, "");
    if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) throw new RelayError("E_CONFIG", "The relay address must start with https://.");
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    let r;
    try {
      r = await fetch(base + path, { method, signal: ac.signal, headers: { accept: "application/json", "user-agent": userAgent, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new RelayError("E_UPSTREAM", e?.name === "AbortError" ? "The relay did not answer in time." : "The relay could not be reached.");
    } finally { clearTimeout(t); }
    let j = null;
    try { j = await r.json(); } catch { /* */ }
    if (!r.ok) throw new RelayError(r.status === 429 ? "E_RATE" : r.status === 400 ? "E_BAD_REQUEST" : "E_UPSTREAM", String(j?.error?.message || j?.message || `The relay answered ${r.status}.`).slice(0, 200), r.status);
    if (j === null || typeof j !== "object") throw new RelayError("E_UPSTREAM", "The relay sent an answer that could not be read.");
    return j;
  }
  const seg = (s) => encodeURIComponent(String(s));
  return {
    scan: (chain, address) => req(`/api/scan/${seg(chain)}/${seg(address)}`),
    config: () => req("/api/vault/config"),
    vault: (chain, address, predict) => {
      if (!ADDR.test(address)) throw new RelayError("E_BAD_REQUEST", "not a vault address");
      const q = predict ? `?root=${seg(predict.root)}&salt=${seg(predict.salt)}` : "";
      return req(`/api/vault/${seg(chain)}/${address}${q}`);
    },
    /** body: RelayBody (lib/terminal leaf.ts). → { txHash } */
    relay: async (chain, body) => {
      const j = await req(`/api/relay/${seg(chain)}`, { method: "POST", body });
      if (!/^0x[0-9a-fA-F]{64}$/.test(String(j.txHash || ""))) throw new RelayError("E_UPSTREAM", "The relay did not return a transaction.");
      return j;
    },
  };
}
