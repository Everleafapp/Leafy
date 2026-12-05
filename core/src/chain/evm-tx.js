/**
 * evm-tx.js — one plain EVM transaction (legacy type, EIP-155 replay protection), encoded and
 * signed. Pure, no I/O, nothing kept: the caller passes a private key it zeroes afterwards.
 *
 *   unsigned  rlp([nonce, gasPrice, gas, to, value, data, chainId, 0, 0])
 *   signed    rlp([nonce, gasPrice, gas, to, value, data, v, r, s]),  v = chainId * 2 + 35 + recovery
 *   hash      keccak256(signed bytes), the hash every node reports for it
 *
 * Legacy transactions are accepted on every chain Leafy reads (BNB Chain, Elysium and the rest);
 * the gas price is the node's own eth_gasPrice answer with a margin.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

const hexToBytes = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ""), "hex"));
const bytesToHex = (b) => "0x" + Buffer.from(b).toString("hex");

/** A non-negative integer as minimal big-endian bytes (0 → empty). */
function intBytes(v) {
  const n = BigInt(v);
  if (n < 0n) throw new RangeError("negative integer in a transaction");
  if (n === 0n) return new Uint8Array(0);
  let h = n.toString(16);
  if (h.length % 2) h = "0" + h;
  return hexToBytes(h);
}

function lenPrefix(len, short, long) {
  if (len < 56) return Uint8Array.of(short + len);
  const l = intBytes(len);
  return Uint8Array.of(long + l.length, ...l);
}

/** RLP of a byte string or a list of them (nested). */
export function rlp(x) {
  if (Array.isArray(x)) {
    const parts = x.map(rlp);
    const body = Buffer.concat(parts);
    return Uint8Array.from(Buffer.concat([lenPrefix(body.length, 0xc0, 0xf7), body]));
  }
  const b = x instanceof Uint8Array ? x : hexToBytes(x);
  if (b.length === 1 && b[0] < 0x80) return b;
  return Uint8Array.from(Buffer.concat([lenPrefix(b.length, 0x80, 0xb7), b]));
}

/** Checks a transaction's fields. → the clean copy (bigints and hex). Throws TypeError. */
export function cleanTx(tx) {
  const t = tx || {};
  const big = (v, what) => { try { const n = BigInt(v); if (n < 0n) throw 0; return n; } catch { throw new TypeError("bad " + what); } };
  if (!ADDR.test(String(t.to || ""))) throw new TypeError("bad to");
  const data = String(t.data ?? "0x");
  if (!HEX.test(data)) throw new TypeError("bad data");
  const out = { chainId: big(t.chainId, "chainId"), nonce: big(t.nonce, "nonce"), gasPrice: big(t.gasPrice, "gasPrice"), gas: big(t.gas, "gas"), to: t.to, value: big(t.value ?? 0, "value"), data };
  if (out.chainId === 0n || out.gas === 0n) throw new TypeError("bad chainId or gas");
  return out;
}

const fields = (t) => [intBytes(t.nonce), intBytes(t.gasPrice), intBytes(t.gas), hexToBytes(t.to), intBytes(t.value), hexToBytes(t.data)];

/** The hash a legacy EIP-155 transaction's signer signs. */
export function signingHash(tx) {
  const t = cleanTx(tx);
  return keccak_256(rlp([...fields(t), intBytes(t.chainId), new Uint8Array(0), new Uint8Array(0)]));
}

/**
 * Sign `tx` with a 32-byte private key. → { raw: 0x…, hash: 0x… }. The key is only read.
 */
export function signLegacyTx(tx, priv32) {
  const t = cleanTx(tx);
  const h = signingHash(t);
  const sig = secp256k1.sign(h, priv32, { prehash: false, format: "recovered", lowS: true }); // recovery byte first, then r, s
  const rec = sig[0];
  const r = sig.slice(1, 33), s = sig.slice(33, 65);
  const v = t.chainId * 2n + 35n + BigInt(rec);
  const strip = (b) => { let i = 0; while (i < b.length && b[i] === 0) i++; return b.slice(i); };
  const raw = rlp([...fields(t), intBytes(v), strip(r), strip(s)]);
  return { raw: bytesToHex(raw), hash: bytesToHex(keccak_256(raw)) };
}

/** The hash of signed raw bytes (0x hex), as a node reports it. */
export const txHashOf = (raw) => bytesToHex(keccak_256(hexToBytes(raw)));

/** Decodes a signed legacy transaction (tests and checks). → { nonce, gasPrice, gas, to, value, data, v, r, s } */
export function decodeLegacyTx(raw) {
  const b = hexToBytes(raw);
  let i = 0;
  const item = () => {
    const p = b[i];
    if (p < 0x80) { i += 1; return Uint8Array.of(p); }
    if (p <= 0xb7) { const n = p - 0x80; const v = b.slice(i + 1, i + 1 + n); i += 1 + n; return v; }
    if (p <= 0xbf) { const ll = p - 0xb7; const n = Number(BigInt("0x" + Buffer.from(b.slice(i + 1, i + 1 + ll)).toString("hex"))); const v = b.slice(i + 1 + ll, i + 1 + ll + n); i += 1 + ll + n; return v; }
    throw new Error("nested list not expected");
  };
  const p = b[0];
  i = p <= 0xf7 ? 1 : 1 + (p - 0xf7);
  const xs = [];
  while (i < b.length) xs.push(item());
  const n = (u) => (u.length ? BigInt(bytesToHex(u)) : 0n);
  return { nonce: n(xs[0]), gasPrice: n(xs[1]), gas: n(xs[2]), to: bytesToHex(xs[3]), value: n(xs[4]), data: bytesToHex(xs[5]), v: n(xs[6]), r: bytesToHex(xs[7]), s: bytesToHex(xs[8]) };
}

/** The address that signed a legacy EIP-155 transaction (tests and checks). */
export function recoverSender(raw, chainId) {
  const d = decodeLegacyTx(raw);
  const rec = Number(d.v - BigInt(chainId) * 2n - 35n);
  const pad = (h) => h.slice(2).padStart(64, "0");
  const sig = hexToBytes("0x" + rec.toString(16).padStart(2, "0") + pad(d.r) + pad(d.s));
  const h = signingHash({ chainId, nonce: d.nonce, gasPrice: d.gasPrice, gas: d.gas, to: d.to, value: d.value, data: d.data });
  const pub = secp256k1.recoverPublicKey(sig, h, { prehash: false });
  const full = secp256k1.Point.fromBytes(pub).toBytes(false);
  return "0x" + Buffer.from(keccak_256(full.subarray(1))).toString("hex").slice(-40);
}
