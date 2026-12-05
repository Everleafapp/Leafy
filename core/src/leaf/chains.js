/**
 * chains.js — where Leaf Vaults can live, and the gate that keeps them switched off until the
 * vault factories are deployed and audited.
 *
 * LEAF_VAULT_LIVE stays false in this release. With it off the app can make a phrase, build the
 * tree, show the Grove and the scanner, and plan a move; it never asks a relayer to send anything.
 * It turns on per chain only when the flag is on AND a factory address is known (from the site's
 * GET /api/vault/config, or LEAF_FACTORY_<CHAIN> for a fork rehearsal).
 */
import { ELYSIUM_HTTP_POOL, BSC_HTTP_POOL } from "../chain/evm-rpc.js";

export const LEAF_VAULT_LIVE = process.env.LEAF_VAULT_LIVE === "1";
/** The most a beta vault should hold until the audit (USD), as the site's docs say. */
export const DEPOSIT_CAP_USD = 500;
/** Regrow (one signature from a reserved leaf) when this many signing leaves are left. */
export const REGROW_AT = 64;
/** After a restore from the phrase, leaves past the on-chain counter skipped as a safety gap. */
export const RESTORE_GAP = 32;
export const RESTORE_GAP_RESERVED = 2;

export const LEAF_CHAINS = {
  elysium: { id: "elysium", name: "Elysium", native: "HYPE", chainId: 99901, pool: ELYSIUM_HTTP_POOL, router: null, wrapped: null },
  // PancakeSwap v2: the router the swaps go through on BNB Chain.
  bsc: { id: "bsc", name: "BNB Chain", native: "BNB", chainId: 56, pool: BSC_HTTP_POOL, router: "0x10ED43C718714eb63d5aA57B78B54704E256024E", wrapped: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" },
};
export const isLeafChain = (c) => typeof c === "string" && Object.hasOwn(LEAF_CHAINS, c);

/** A factory set by hand for a rehearsal on a fork: LEAF_FACTORY_ELYSIUM=0x… (the site uses the same name). */
export const envFactory = (chain) => {
  const v = process.env["LEAF_FACTORY_" + String(chain).toUpperCase()];
  return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : null;
};
