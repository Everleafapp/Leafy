/**
 * rpcs.js — every chain Leafy knows, with its public RPC endpoints.
 *
 * The public lists were checked live on 2026-12-05 (eth_chainId, eth_blockNumber three times,
 * eth_getLogs over 50 blocks; Solana getSlot, getLatestBlockhash, getAccountInfo,
 * getSignaturesForAddress, getTokenAccountsByOwner), fastest first. Dropped then: a Monad node
 * 685k blocks behind, mainnet.base.org (429), blastapi (400), zan.top and driftguard (403) and
 * the bsc-dataseed nodes other than one kept for calls (no logs at all).
 *
 * The owner's own (or paid) endpoint is always asked first, these after it when it fails or
 * lags (evm-rpc.js, sol-rpc.js). Own endpoints live in the secure store under `ownKey`; a URL
 * may carry an API key, so only its host is ever shown.
 *
 * maxRange: the widest eth_getLogs block span an endpoint is asked for (0 = never asked for
 * logs). Known facts (checked 2026-11-27): bsc-rpc.publicnode.com takes 1000+ blocks; the
 * bsc-dataseed nodes refuse eth_getLogs. Endpoints only checked over 50 blocks are asked for
 * at most `logsSpan` blocks; a node that refuses a span is told apart and skipped for logs.
 */

const evm = (id, name, native, chainId, urls, o = {}) => ({
  id, name, native, chainId, chainIdHex: "0x" + chainId.toString(16), evm: true, ownKey: o.ownKey || null,
  http: urls.map((url) => ({ url, maxRange: o.maxRange?.[url] ?? (o.noLogs?.includes(url) ? 0 : o.logsSpan ?? 500) })),
  ws: o.ws || [],
});

export const EVM_RPCS = {
  eth: evm("eth", "Ethereum", "ETH", 1, ["https://gateway.tenderly.co/public/mainnet", "https://rpc-eth.blockmachine.io", "https://ethereum-rpc.blockreq.com/v1/rpc/public", "https://mainnet.rpc.sentio.xyz", "https://ethereum.public.blockpi.network/v1/rpc/public", "https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"]),
  base: evm("base", "Base", "ETH", 8453, ["https://base.drpc.org", "https://base.daybreak-rpc.network", "https://rpc-base.blockmachine.io", "https://gateway.tenderly.co/public/base", "https://base.api.pocket.network", "https://base-rpc.blockreq.com/v1/rpc/public", "https://base.rpc.sentio.xyz"]),
  arbitrum: evm("arbitrum", "Arbitrum", "ETH", 42161, ["https://arbitrum.drpc.org", "https://arbitrum.daybreak-rpc.network", "https://arbitrum.gateway.tenderly.co", "https://rpc-arbitrum.blockmachine.io", "https://arbitrum-one-rpc.blockreq.com/v1/rpc/public", "https://arbitrum-one.rpc.sentio.xyz", "https://arb1.arbitrum.io/rpc"]),
  bsc: evm("bsc", "BNB Chain", "BNB", 56, ["https://rpc-bsc.48.club", "https://rpc-bsc.blockmachine.io", "https://bsc-rpc.blockreq.com/v1/rpc/public", "https://bsc.rpc.sentio.xyz", "https://bsc-rpc.publicnode.com", "https://public-bsc-mainnet.fastnode.io", "https://bsc-dataseed.bnbchain.org"], {
    ownKey: "bsc_rpc_url", logsSpan: 100, maxRange: { "https://bsc-rpc.publicnode.com": 1000 }, noLogs: ["https://bsc-dataseed.bnbchain.org"], ws: ["wss://bsc-rpc.publicnode.com"],
  }),
  avalanche: evm("avalanche", "Avalanche", "AVAX", 43114, ["https://avalanche.drpc.org", "https://avalanche-mainnet.gateway.tenderly.co", "https://avalanche-rpc.blockreq.com/v1/rpc/public", "https://avalanche.rpc.sentio.xyz", "https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com", "https://avax.api.pocket.network"]),
  hyperevm: evm("hyperevm", "HyperEVM", "HYPE", 999, ["https://hyperliquid.drpc.org", "https://hyperliquid-rpc.publicnode.com", "https://hyperliquid.api.pocket.network", "https://hyperevm.rpc.sentio.xyz", "https://999.rpc.thirdweb.com", "https://rpc.purroofgroup.com", "https://rpc.hyperliquid.xyz/evm"]),
  elysium: evm("elysium", "Elysium", "HYPE", 99901, ["https://rpc.elysium.kinetiq.xyz", "https://elysium-rpc.publicnode.com", "https://elysium.drpc.org", "https://elysium-mainnet.drpc.org"], { ownKey: "elysium_rpc_url" }),
  robinhood: evm("robinhood", "Robinhood Chain", "ETH", 4663, ["https://robinhood.daybreak-rpc.network", "https://robinhood.drpc.org", "https://rpc-robinhood.globalstake.io", "https://rpc-robinhood.blockmachine.io", "https://rpc.mainnet.chain.robinhood.com", "https://robinhood.rpc.sentio.xyz", "https://robinhood-mainnet-rpc.blockreq.com/v1/rpc/public"]),
  arc: evm("arc", "Arc", "USDC", 5042, ["https://rpc.blockdaemon.mainnet.arc.io", "https://rpc.drpc.mainnet.arc.io", "https://rpc.quicknode.mainnet.arc.io", "https://rpc.mainnet.arc.io", "https://rpc-arc.blockmachine.io", "https://arc-rpc.blockreq.com/v1/rpc/public", "https://arc-rpc.publicnode.com"]),
  monad: evm("monad", "Monad", "MON", 143, ["https://rpc3.monad.xyz", "https://rpc.monad.xyz", "https://rpc-mainnet.monadinfra.com", "https://infra.originstake.com/monad/evm", "https://monad-mainnet.rpc.sentio.xyz", "https://monad-rpc.huginn.tech", "https://monad-mainnet-rpc.spidernode.net"]),
  xlayer: evm("xlayer", "X Layer", "OKB", 196, ["https://xlayerrpc.okx.com", "https://rpc.xlayer.tech", "https://xlayer.drpc.org", "https://xlayer-mainnet.rpc.sentio.xyz"]),
  stable: evm("stable", "Stable", "USDT0", 988, ["https://rpc.stable.xyz", "https://stable.drpc.org", "https://stable-mainnet.drpc.org", "https://stable-mainnet.rpc.sentio.xyz"]),
  megaeth: evm("megaeth", "MegaETH", "ETH", 4326, ["https://mainnet.megaeth.com/rpc", "https://megaeth.drpc.org", "https://megaeth.rpc.sentio.xyz", "https://rpc-megaeth-mainnet.globalstake.io"]),
};

/**
 * Solana. No free public endpoint is good for sending at speed or for getProgramAccounts: the
 * owner's own (rpc_url) stays first; these cover reads, and a resend of the same signed bytes
 * when it fails. `refuses`: methods an endpoint will not answer (skipped for that method only).
 */
export const SOL_RPCS = {
  id: "sol", name: "Solana", native: "SOL", evm: false, ownKey: "rpc_url",
  http: ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com", "https://solana.rpc.sentio.xyz", "https://solana.api.pocket.network", "https://api.mainnet.solana.com", "https://xrpc.cl/solana"],
  refuses: {
    "https://solana-rpc.publicnode.com": ["getTokenAccountsByOwner"],
    "https://solana.api.pocket.network": ["getTokenAccountsByOwner"],
    "https://xrpc.cl/solana": ["getTokenAccountsByOwner"],
  },
  ws: ["wss://api.mainnet-beta.solana.com", "wss://solana-rpc.publicnode.com"],
};

/** Every chain by id: the EVM ones and Solana ("sol"). */
export const RPCS = { ...EVM_RPCS, sol: SOL_RPCS };
export const RPC_CHAIN_IDS = Object.keys(RPCS);
export const rpcsOf = (id) => RPCS[id] || null;
/** A fresh copy of a chain's public http pool (entries are { url, maxRange }). */
export const publicPool = (id) => (EVM_RPCS[id]?.http || []).map((e) => ({ ...e }));

/** The host of an endpoint, the only part of it ever shown (the path or query may hold a key). */
export function hostOf(url) {
  try { return new URL(String(url)).host; } catch { return ""; }
}

/**
 * The owner's own endpoints for an EVM chain, from the secure store (and any extra URLs given):
 * https entries only, each { url, maxRange, own: true }. Never throws.
 */
export async function ownEvmEndpoints(id, keys, extra = []) {
  const out = [];
  const key = EVM_RPCS[id]?.ownKey;
  if (key && keys?.getKey) {
    try { const k = String((await keys.getKey(key)) || "").trim(); if (/^https:\/\//i.test(k)) out.push({ url: k, maxRange: 1000, own: true }); } catch { /* none */ }
  }
  for (const u of extra) { const s = String(u || "").trim(); if (/^https:\/\//i.test(s) && !out.some((e) => e.url === s)) out.push({ url: s, maxRange: 500, own: true }); }
  return out;
}
