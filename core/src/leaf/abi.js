/**
 * abi.js — the few ABI encodings the Leaf Vault needs, written out (no ABI library): selectors,
 * static words, and the one dynamic shape the swaps use (address[]).
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import { isAddress } from "./digest.js";

const enc = new TextEncoder();
export const selector = (sig) => "0x" + Buffer.from(keccak_256(enc.encode(sig))).subarray(0, 4).toString("hex");
const word = (v) => BigInt(v).toString(16).padStart(64, "0");
const addr = (a) => { if (!isAddress(a)) throw new TypeError("not an EVM address"); return a.slice(2).toLowerCase().padStart(64, "0"); };
const b32 = (h) => { const s = String(h).replace(/^0x/, ""); if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new TypeError("not 32 bytes"); return s.toLowerCase(); };

export const SEL = {
  root: selector("root()"), epoch: selector("epoch()"), nextLeaf: selector("nextLeaf()"), nextReserved: selector("nextReserved()"),
  pubSeed: selector("pubSeed()"), guardianRoot: selector("guardianRoot()"), guardianEpoch: selector("guardianEpoch()"),
  nextGuardianLeaf: selector("nextGuardianLeaf()"), recoveryReadyAt: selector("recoveryReadyAt()"),
  predict: selector("predict(bytes32,bytes32)"), isVault: selector("isVault(address)"),
  setRoot: selector("setRoot(bytes32)"), setGuardian: selector("setGuardian(bytes32)"), cancelRecovery: selector("cancelRecovery()"),
  transfer: selector("transfer(address,uint256)"), approve: selector("approve(address,uint256)"), balanceOf: selector("balanceOf(address)"),
  getAmountsOut: selector("getAmountsOut(uint256,address[])"), WETH: selector("WETH()"),
  swapEthIn: selector("swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)"),
  swapTokensIn: selector("swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)"),
};

export const encSetRoot = (root) => SEL.setRoot + b32(root);
export const encSetGuardian = (root) => SEL.setGuardian + b32(root);
export const encTransfer = (to, amount) => SEL.transfer + addr(to) + word(amount);
export const encApprove = (spender, amount) => SEL.approve + addr(spender) + word(amount);
export const encBalanceOf = (who) => SEL.balanceOf + addr(who);
export const encIsVault = (who) => SEL.isVault + addr(who);
export const encPredict = (root, salt) => SEL.predict + b32(root) + b32(salt);

const addrArray = (list) => word(list.length) + list.map(addr).join("");
/** getAmountsOut(amountIn, path): one dynamic argument at offset 0x40. */
export const encGetAmountsOut = (amountIn, path) => SEL.getAmountsOut + word(amountIn) + word(0x40) + addrArray(path);
/** swapExactETHForTokensSupportingFeeOnTransferTokens(amountOutMin, path, to, deadline) */
export const encSwapEthIn = (minOut, path, to, deadline) => SEL.swapEthIn + word(minOut) + word(0x80) + addr(to) + word(deadline) + addrArray(path);
/** swapExactTokensForETHSupportingFeeOnTransferTokens(amountIn, amountOutMin, path, to, deadline) */
export const encSwapTokensIn = (amountIn, minOut, path, to, deadline) => SEL.swapTokensIn + word(amountIn) + word(minOut) + word(0xa0) + addr(to) + word(deadline) + addrArray(path);

/** Decoders for eth_call answers. */
export const decUint = (hex) => (hex && hex !== "0x" ? BigInt(hex.slice(0, 66)) : 0n);
export const decBytes32 = (hex) => (hex && hex.length >= 66 ? "0x" + hex.slice(2, 66).toLowerCase() : null);
export const decAddress = (hex) => (hex && hex.length >= 66 ? "0x" + hex.slice(26, 66) : null);
export const decBool = (hex) => decUint(hex) !== 0n;
/** uint256[] at the first dynamic offset (getAmountsOut). */
export function decUintArray(hex) {
  const s = String(hex || "").slice(2);
  if (s.length < 128) return [];
  const off = Number(BigInt("0x" + s.slice(0, 64))) * 2;
  const n = Number(BigInt("0x" + s.slice(off, off + 64)));
  return Array.from({ length: n }, (_, i) => BigInt("0x" + s.slice(off + 64 + i * 64, off + 128 + i * 64)));
}
