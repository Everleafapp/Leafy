/**
 * solana.js — a small Solana JSON-RPC client over fetch.
 *
 * The endpoint is the `rpc_url` key when the owner set one (a websocket URL is turned into its
 * https twin), with the public endpoints after it (chain/sol-rpc.js): a call that the own one
 * cannot take (429, 5xx, timeout, network error, too slow lately) goes to the next. The URL may
 * carry an API key, so it never appears in a log line, an error or an event: callers only ever
 * see rpc: "custom" | "public" and a host.
 *
 * Reads time out and are retried once on a network error. A send goes to the own endpoint first
 * and to a public one only when it was not taken there (the same signed bytes); it is never
 * retried after that: it may have landed.
 */
import { LAMPORTS, toBase64, parseLookupTable, LOOKUP_TABLE_PROGRAM } from "./tx.js";
import { createSolRpc } from "../chain/sol-rpc.js";
import { SOL_RPCS } from "../chain/rpcs.js";

export const PUBLIC_RPC = SOL_RPCS.http[0];

export class SolanaError extends Error {
  constructor(message, { code, data, network = false } = {}) { super(message); this.name = "SolanaError"; this.rpcCode = code; this.data = data; this.network = network; }
}

export function createSolana({ keys, fetch = globalThis.fetch, timeoutMs = 15_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), sol = null } = {}) {
  const pool = sol || createSolRpc({
    getOwnUrl: async () => { const k = keys ? await keys.getKey("rpc_url") : null; return k && /^(https?|wss?):\/\//i.test(k.trim()) ? k : null; },
    fetchImpl: (...a) => fetch(...a), timeoutMs,
  });

  async function once(method, params, send) {
    let j;
    try { j = await pool.request(method, params, { send }); } catch (e) {
      const status = e?.status || 0;
      if (status === 429) throw new SolanaError("the Solana network is busy (rate limited), try again in a moment", { network: true });
      if (status >= 500) throw new SolanaError(`the Solana network had an error (${status})`, { network: true });
      throw new SolanaError(/timeout/.test(JSON.stringify(e?.tried || [])) ? "the Solana network did not answer in time" : "could not reach the Solana network", { network: true });
    }
    if (j?.error) throw new SolanaError(plain(j.error), { code: j.error.code, data: j.error.data });
    return j?.result;
  }

  /** call(method, params, { retry, send }) → result. */
  async function call(method, params = [], { retry = true, send = false } = {}) {
    try { return await once(method, params, send); } catch (e) {
      if (!retry || send || !e.network) throw e;
      await sleep(400);
      return once(method, params, send);
    }
  }

  const api = {
    call,
    kind: async () => ((await pool.hasOwn()) ? "custom" : "public"),
    /** Host of the endpoint that answered last (never the full URL), and whether it is the owner's own. */
    inUse: () => pool.inUse(),
    async balanceLamports(address) { const r = await call("getBalance", [address, { commitment: "confirmed" }]); return Number(r?.value ?? r ?? 0); },
    async balance(address) { return (await api.balanceLamports(address)) / LAMPORTS; },
    /** Lamports for many addresses in one call (missing accounts are 0). */
    async balancesLamports(addresses) {
      const out = new Map();
      for (let i = 0; i < addresses.length; i += 100) {
        const chunk = addresses.slice(i, i + 100);
        const r = await call("getMultipleAccounts", [chunk, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
        chunk.forEach((a, k) => out.set(a, Number(r?.value?.[k]?.lamports ?? 0)));
      }
      return out;
    },
    async latestBlockhash() { const r = await call("getLatestBlockhash", [{ commitment: "confirmed" }]); return { blockhash: r.value.blockhash, lastValidBlockHeight: r.value.lastValidBlockHeight }; },
    async rentExemptMin(size = 0) { return Number(await call("getMinimumBalanceForRentExemption", [size])); },
    /** Fee in lamports for a message, or null when the node cannot say. */
    async feeForMessage(messageBytes) {
      try { const r = await call("getFeeForMessage", [toBase64(messageBytes), { commitment: "confirmed" }]); return r?.value == null ? null : Number(r.value); } catch { return null; }
    },
    /** Simulate a wire transaction. `accounts` = addresses whose state after the run should come back. */
    async simulate(txBytes, { accounts = [], sigVerify = false } = {}) {
      const cfg = { encoding: "base64", commitment: "confirmed", sigVerify, replaceRecentBlockhash: !sigVerify };
      if (accounts.length) cfg.accounts = { encoding: "base64", addresses: accounts };
      const r = await call("simulateTransaction", [toBase64(txBytes), cfg]);
      const v = r?.value || {};
      return {
        err: v.err ?? null,
        logs: Array.isArray(v.logs) ? v.logs.slice(-20) : [],
        unitsConsumed: v.unitsConsumed,
        accounts: (v.accounts || []).map((a, i) => ({ address: accounts[i], lamports: a ? Number(a.lamports) : 0 })),
      };
    },
    /** Send a signed wire transaction. Never retried. → signature */
    async send(txBytes) {
      return call("sendTransaction", [toBase64(txBytes), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }], { retry: false, send: true });
    },
    async signatureStatuses(sigs) {
      const r = await call("getSignatureStatuses", [sigs, { searchTransactionHistory: false }]);
      return r?.value || [];
    },
    /** Wait until a signature is confirmed or failed. → "confirmed" | "failed" | "sent" (still unknown after the wait) */
    async waitFor(sig, { timeoutMs: wait = 45_000, everyMs = 1500 } = {}) {
      for (let tries = Math.max(1, Math.ceil(wait / everyMs)); tries > 0; tries--) {
        try {
          const [s] = await api.signatureStatuses([sig]);
          if (s?.err) return { status: "failed", err: s.err };
          if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { status: "confirmed" };
        } catch { /* keep waiting */ }
        await sleep(everyMs);
      }
      return { status: "sent" };
    },
    /** Addresses in an address lookup table, from the chain. Throws when it is not one. */
    async lookupTable(address) {
      const r = await call("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
      const v = r?.value;
      if (!v) throw new SolanaError("an address lookup table this transaction uses does not exist");
      if (v.owner !== LOOKUP_TABLE_PROGRAM) throw new SolanaError("an account this transaction uses as a lookup table is not one");
      return parseLookupTable(Buffer.from(v.data[0], "base64"));
    },
    /** Token balance (UI units) an owner holds of one mint, summed over its token accounts. */
    async tokenBalance(owner, mint) {
      const r = await call("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
      let n = 0;
      for (const a of r?.value || []) n += Number(a?.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0);
      return n;
    },
  };
  return api;
}

/** Plain words for a JSON-RPC error. Never includes the endpoint. */
function plain(err) {
  const m = String(err?.message || "error").slice(0, 200);
  if (/insufficient (funds|lamports)/i.test(m)) return "not enough SOL in the wallet for this";
  if (/blockhash not found/i.test(m)) return "the network moved on before the transfer was sent, try again";
  return "the Solana network refused it: " + m;
}
