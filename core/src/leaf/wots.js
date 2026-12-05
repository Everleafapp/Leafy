/**
 * wots.js — the Leaf Vault's one-time signatures: WOTS+ over keccak256, n = 32 bytes, w = 16
 * (64 message digits + 3 checksum digits = 67 chains), exactly as the contracts' reference model
 * (contracts model/leaf.py) and LeafVerifier.sol define them. Pure functions, no state, no I/O.
 *
 * Tweakable hash: H(pubSeed, adrs, data) = keccak256(pubSeed || adrs || data), adrs one 32-byte word:
 *   adrs = type << 248 | kind << 240 | epoch << 208 | a << 176 | b << 160 | c << 144
 *     type 0 chain step: a = leaf, b = chain (0..66), c = step (0..14)
 *     type 1 leaf (compress the 67 chain ends): a = leaf
 *     type 2 tree node: a = node index at its height, b = height (1..12)
 *   kind 0 = main tree, 1 = guardian tree; epoch = that tree's number.
 *
 * Key derivation from a 32-byte seed. THE LABELS ARE FIXED FOREVER: changing one changes every key.
 *   pubSeed = keccak256(seed || "everleaf/leafvault/v1/pubseed")
 *   leafKey = keccak256(seed || "everleaf/leafvault/v1/<tree>/<leaf>")   tree = "<epoch>" or "g<epoch>" (guardian)
 *   sk_i    = keccak256(leafKey || uint256(i))
 */
import { keccak_256 } from "@noble/hashes/sha3.js";

export const N = 32;
export const W = 16;
export const LEN1 = 64;
export const LEN2 = 3;
export const LEN = LEN1 + LEN2;
export const HEIGHT = 12;
export const LEAVES = 1 << HEIGHT;
export const RESERVED = 16;
export const RESERVED_START = LEAVES - RESERVED;
export const KIND_MAIN = 0;
export const KIND_GUARDIAN = 1;
export const LABEL_PREFIX = "everleaf/leafvault/v1/";

const T_CHAIN = 0, T_LEAF = 1, T_NODE = 2;
const enc = new TextEncoder();

export const keccak = (data) => keccak_256(data);

export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function u256(x) {
  let v = BigInt(x);
  if (v < 0n || v >= 1n << 256n) throw new RangeError("u256 out of range");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

export const toHex = (b) => "0x" + Buffer.from(b).toString("hex");
export function fromHex(h, len) {
  const s = String(h || "").replace(/^0x/i, "");
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(s)) throw new TypeError("not hex");
  const b = new Uint8Array(Buffer.from(s, "hex"));
  if (len !== undefined && b.length !== len) throw new TypeError(`expected ${len} bytes`);
  return b;
}

/** The 32-byte address word (see the header). Kept as a reusable buffer per call site for speed. */
export function adrs(t, kind, epoch, a = 0, b = 0, c = 0) {
  if (!(epoch >= 0 && epoch < 2 ** 32 && a >= 0 && a < 2 ** 32 && b >= 0 && b < 2 ** 16 && c >= 0 && c < 2 ** 16)) throw new RangeError("adrs field out of range");
  const out = new Uint8Array(32);
  out[0] = t; out[1] = kind;
  // epoch: bits 208..239 → bytes 2..5; a: bits 176..207 → bytes 6..9; b: bits 160..175 → bytes 10..11; c: bits 144..159 → bytes 12..13
  out[2] = epoch >>> 24; out[3] = (epoch >>> 16) & 255; out[4] = (epoch >>> 8) & 255; out[5] = epoch & 255;
  out[6] = a >>> 24; out[7] = (a >>> 16) & 255; out[8] = (a >>> 8) & 255; out[9] = a & 255;
  out[10] = b >>> 8; out[11] = b & 255;
  out[12] = c >>> 8; out[13] = c & 255;
  return out;
}

export const treeLabel = (kind, epoch) => (kind === KIND_MAIN ? String(epoch) : "g" + epoch);
/** The derivation label of one leaf. Fixed forever. */
export const leafLabel = (kind, epoch, leaf) => LABEL_PREFIX + treeLabel(kind, epoch) + "/" + leaf;

function checkSeed(seed) { if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new TypeError("the seed must be 32 bytes"); }
function checkLeaf(leaf) { if (!Number.isInteger(leaf) || leaf < 0 || leaf >= LEAVES) throw new RangeError("leaf out of range"); }

export function pubSeedOf(seed) {
  checkSeed(seed);
  return keccak(concat(seed, enc.encode(LABEL_PREFIX + "pubseed")));
}

export function leafKey(seed, kind, epoch, leaf) {
  checkSeed(seed); checkLeaf(leaf);
  return keccak(concat(seed, enc.encode(leafLabel(kind, epoch, leaf))));
}

function chainSecrets(seed, kind, epoch, leaf) {
  const lk = leafKey(seed, kind, epoch, leaf);
  const buf = new Uint8Array(64);
  buf.set(lk, 0);
  const out = [];
  for (let i = 0; i < LEN; i++) { buf.set(u256(i), 32); out.push(keccak(buf)); }
  buf.fill(0); lk.fill(0);
  return out;
}

/** Steps `steps` hashes along chain i of a leaf, starting at step `start`. */
function chain(x, start, steps, pubSeed, kind, epoch, leaf, i) {
  if (steps <= 0) return x.slice(); // a copy: the caller wipes the secrets afterwards
  const buf = new Uint8Array(96);
  buf.set(pubSeed, 0);
  buf.set(adrs(T_CHAIN, kind, epoch, leaf, i, 0), 32);
  let v = x;
  for (let s = start; s < start + steps; s++) {
    buf[44] = s >>> 8; buf[45] = s & 255; // c field of the address word (bytes 12..13 of it)
    buf.set(v, 64);
    v = keccak(buf);
  }
  return v;
}

/** The 67 base-16 digits of a 32-byte digest: 64 nibbles then the 3-digit checksum. */
export function digits(digest) {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new TypeError("the digest must be 32 bytes");
  const d = [];
  for (const byte of digest) { d.push(byte >> 4, byte & 15); }
  let csum = 0;
  for (const x of d) csum += W - 1 - x;
  d.push((csum >> 8) & 15, (csum >> 4) & 15, csum & 15);
  return d;
}

function compress(pks, pubSeed, kind, epoch, leaf) {
  return keccak(concat(pubSeed, adrs(T_LEAF, kind, epoch, leaf), ...pks));
}

/** The leaf hash (the compressed WOTS+ public key) of one leaf. */
export function wotsLeaf(seed, pubSeed, kind, epoch, leaf) {
  const sks = chainSecrets(seed, kind, epoch, leaf);
  const pks = sks.map((sk, i) => chain(sk, 0, W - 1, pubSeed, kind, epoch, leaf, i));
  for (const sk of sks) sk.fill(0);
  return compress(pks, pubSeed, kind, epoch, leaf);
}

/**
 * Signs a 32-byte digest with one leaf. Callers outside this folder never call this: the ledger
 * (ledger.js) does, after it has written the leaf down as used. → 67 chain values (32 bytes each).
 */
export function wotsSign(seed, pubSeed, kind, epoch, leaf, digest) {
  const sks = chainSecrets(seed, kind, epoch, leaf);
  const sig = digits(digest).map((d, i) => chain(sks[i], 0, d, pubSeed, kind, epoch, leaf, i));
  for (const sk of sks) sk.fill(0);
  return sig;
}

/** The leaf a signature recovers to (what the contract computes). */
export function leafFromSig(sig, pubSeed, kind, epoch, leaf, digest) {
  if (!Array.isArray(sig) || sig.length !== LEN) throw new TypeError("a signature has 67 values");
  const pks = digits(digest).map((d, i) => chain(sig[i], d, W - 1 - d, pubSeed, kind, epoch, leaf, i));
  return compress(pks, pubSeed, kind, epoch, leaf);
}

/* ───────────── the Merkle tree ───────────── */

export function node(left, right, pubSeed, kind, epoch, height, index) {
  return keccak(concat(pubSeed, adrs(T_NODE, kind, epoch, index, height), left, right));
}

/** levels[0] = the 4,096 leaves … levels[12] = [root]. */
export function buildLevels(leaves, pubSeed, kind, epoch) {
  if (leaves.length !== LEAVES) throw new RangeError("a tree has 4,096 leaves");
  const levels = [leaves];
  for (let h = 1; h <= HEIGHT; h++) {
    const prev = levels[h - 1];
    const next = new Array(prev.length / 2);
    for (let j = 0; j < next.length; j++) next[j] = node(prev[2 * j], prev[2 * j + 1], pubSeed, kind, epoch, h, j);
    levels.push(next);
  }
  return levels;
}

export const authPath = (levels, leaf) => { checkLeaf(leaf); return Array.from({ length: HEIGHT }, (_, h) => levels[h][(leaf >> h) ^ 1]); };

export function rootFromPath(leafHash, leaf, path, pubSeed, kind, epoch) {
  checkLeaf(leaf);
  if (path.length !== HEIGHT) throw new RangeError("a path has 12 hashes");
  let x = leafHash;
  for (let h = 0; h < HEIGHT; h++) {
    x = (leaf >> h) & 1 ? node(path[h], x, pubSeed, kind, epoch, h + 1, leaf >> (h + 1)) : node(x, path[h], pubSeed, kind, epoch, h + 1, leaf >> (h + 1));
  }
  return x;
}

/** Every leaf of one tree. About 4.1 million hashes: run it off the main thread (tree-worker.js). */
export function allLeaves(seed, pubSeed, kind, epoch, onProgress) {
  const out = new Array(LEAVES);
  for (let i = 0; i < LEAVES; i++) {
    out[i] = wotsLeaf(seed, pubSeed, kind, epoch, i);
    if (onProgress && (i & 255) === 255) onProgress((i + 1) / LEAVES);
  }
  return out;
}
