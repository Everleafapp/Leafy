/**
 * seed.js — the Leaf Vault's 24-word recovery phrase. The phrase IS the 256-bit secret (BIP39
 * entropy, English words); the 32-byte seed the WOTS+ keys derive from is that entropy.
 * It is kept only in the macOS Keychain (secret "leaf_seed"), separate from the trading wallets'
 * phrase, and never written to a file, a log or the database.
 */
import { generateMnemonic, validateMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export const newLeafPhrase = () => generateMnemonic(wordlist, 256);
export const normalizePhrase = (p) => String(p || "").normalize("NFKD").toLowerCase().trim().split(/\s+/).join(" ");
export const isLeafPhrase = (p) => { const n = normalizePhrase(p); return n.split(" ").length === 24 && validateMnemonic(n, wordlist); };

/** → the 32-byte seed. Throws on anything but a valid 24-word phrase. */
export function phraseToSeed(p) {
  const n = normalizePhrase(p);
  if (!isLeafPhrase(n)) throw new Error("That is not a valid 24-word recovery phrase.");
  return mnemonicToEntropy(n, wordlist);
}
