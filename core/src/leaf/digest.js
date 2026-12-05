/**
 * digest.js — what a leaf signs, byte for byte as LeafVault.sol and the contracts' reference model
 * compute it (abi.encode of 32-byte words, then keccak256).
 *
 *   callHash   = keccak(CALL_TAG || target || value || keccak(data))
 *   callsHash  = keccak(callHash_1 || … || callHash_n)
 *   execute    = keccak(EXECUTE_TAG || chainId || vault || epoch || leafIndex || callsHash || maxRelayFee || deadline)
 *   recover    = keccak(RECOVER_TAG || chainId || vault || guardianEpoch || leafIndex || newRoot || maxRelayFee || deadline)
 */
import { keccak, concat, u256, fromHex } from "./wots.js";

const enc = new TextEncoder();
const tag = (s) => keccak(enc.encode(s));
export const CALL_TAG = tag("everleaf/leafvault/v1/call");
export const EXECUTE_TAG = tag("everleaf/leafvault/v1/execute");
export const RECOVER_TAG = tag("everleaf/leafvault/v1/recover");

export const isAddress = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
export function addrWord(a) {
  if (!isAddress(a)) throw new TypeError("not an EVM address");
  return u256(BigInt(a));
}

/** One call: { to, value (wei, decimal string or bigint), data (hex) }. */
export function callHash({ to, value, data }) {
  return keccak(concat(CALL_TAG, addrWord(to), u256(BigInt(value || 0)), keccak(fromHex(data || "0x"))));
}

export const callsHash = (calls) => keccak(concat(...calls.map(callHash)));

export function execDigest({ chainId, vault, epoch, leafIndex, calls, maxRelayFee, deadline }) {
  return keccak(concat(EXECUTE_TAG, u256(chainId), addrWord(vault), u256(epoch), u256(leafIndex), callsHash(calls), u256(BigInt(maxRelayFee)), u256(deadline)));
}

export function recoverDigest({ chainId, vault, guardianEpoch, leafIndex, newRoot, maxRelayFee, deadline }) {
  return keccak(concat(RECOVER_TAG, u256(chainId), addrWord(vault), u256(guardianEpoch), u256(leafIndex), fromHex(newRoot, 32), u256(BigInt(maxRelayFee)), u256(deadline)));
}
