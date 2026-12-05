/**
 * trade.js — the trader's executor when it trades from a Leaf Vault: one leaf per trade.
 * Same shape as engine/live-exec.js (buy(mint, size, p) / sell(mint, percent, p) → a fill), so the
 * trader keeps its bookkeeping. A buy is one swap call; a sell is approve + swap in one batch, so it
 * still uses one leaf. Quotes come from the router's getAmountsOut; the fill is read back from the
 * vault's balances after the relay's transaction is mined.
 *
 * Only ever constructed when LEAF_VAULT_LIVE is on and the chain's factory is live (leaf/index.js).
 */
import { LEAF_CHAINS } from "./chains.js";
import { encGetAmountsOut, encSwapEthIn, encSwapTokensIn, encApprove, encBalanceOf, decUint, decUintArray } from "./abi.js";

const WEI = 10n ** 18n;
const toWei = (x) => BigInt(Math.round(Number(x) * 1e9)) * 10n ** 9n;
const fromWei = (w) => Number(w) / 1e18;

export function createLeafExecutor({ chain, rpc, vault, execute, now = Date.now, RpcError = Error, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const C = LEAF_CHAINS[chain];
  const err = (code, m) => new RpcError(code, m);
  const call = (to, data) => rpc().call("eth_call", [{ to, data }, "latest"]);

  async function mined(txHash, timeoutMs = 60_000) {
    const until = now() + timeoutMs;
    while (now() < until) {
      const r = await rpc().call("eth_getTransactionReceipt", [txHash]).catch(() => null);
      if (r) { if (r.status !== "0x1") throw err("E_REVERTED", "The vault's trade was reverted on-chain."); return r; }
      await sleep(1500);
    }
    throw err("E_TIMEOUT", "The vault's trade was not mined in time.");
  }
  const tokenBal = async (token, who) => decUint(await call(token, encBalanceOf(who)));
  const nativeBal = async (who) => BigInt(await rpc().call("eth_getBalance", [who, "latest"]));
  const slipMin = (out, pct) => (out * BigInt(Math.max(0, Math.round((100 - Math.min(50, Math.max(0.1, Number(pct) || 10))) * 100)))) / 10000n;

  return {
    kind: "leaf",
    async buy(mint, size, p = {}) {
      const v = vault();
      if (!v || !C.router) throw err("E_CONFIG", "No vault or router on this chain.");
      const amountIn = toWei(size);
      if (!(amountIn > 0n)) throw err("E_LIMIT", "nothing to buy with");
      const path = [C.wrapped, mint];
      const quote = decUintArray(await call(C.router, encGetAmountsOut(amountIn, path)));
      const minOut = slipMin(quote[1] || 0n, p.buySlippagePct);
      const before = await tokenBal(mint, v);
      const deadline = Math.floor(now() / 1000) + 300;
      const r = await execute([{ to: C.router, value: amountIn.toString(), data: encSwapEthIn(minOut, path, v, deadline) }], { purpose: "buy" });
      await mined(r.txHash);
      const got = (await tokenBal(mint, v)) - before;
      if (got <= 0n) return { ok: false, reason: "no_tokens", feeSol: 0 };
      const tokens = fromWei(got);
      return { ok: true, sol: fromWei(amountIn), tokens, priceSol: fromWei(amountIn) / tokens, feeSol: 0, sig: r.txHash, leaf: r.leaf };
    },
    async sell(mint, percent, p = {}) {
      const v = vault();
      if (!v || !C.router) throw err("E_CONFIG", "No vault or router on this chain.");
      const held = await tokenBal(mint, v);
      const amountIn = (held * BigInt(Math.max(1, Math.min(100, Math.round(percent))))) / 100n;
      if (amountIn <= 0n) return { ok: false, reason: "nothing_held", feeSol: 0 };
      const path = [mint, C.wrapped];
      const quote = decUintArray(await call(C.router, encGetAmountsOut(amountIn, path)));
      const minOut = slipMin(quote[1] || 0n, p.sellSlippagePct);
      const before = await nativeBal(v);
      const deadline = Math.floor(now() / 1000) + 300;
      const r = await execute([
        { to: mint, value: "0", data: encApprove(C.router, amountIn) },
        { to: C.router, value: "0", data: encSwapTokensIn(amountIn, minOut, path, v, deadline) },
      ], { purpose: "sell" });
      await mined(r.txHash);
      const gotWei = (await nativeBal(v)) - before; // net of the relay fee the vault repaid
      const sol = Math.max(0, fromWei(gotWei));
      const tokens = fromWei(amountIn);
      return { ok: true, sol, tokens, priceSol: tokens > 0 ? sol / tokens : 0, feeSol: 0, sig: r.txHash, leaf: r.leaf };
    },
  };
}

export const _test = { toWei, fromWei, WEI };
