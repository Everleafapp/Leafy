/**
 * keychain.js — where keys and secrets are kept: never in files in the clear, never in the
 * database. The storage itself is per platform (secrets/index.js): the macOS login Keychain
 * (service "everleaf.<name>", account "everleaf"), DPAPI on Windows, the desktop keyring or a
 * passphrase-encrypted file store on Linux. This module keeps the rules that are the same on all
 * of them: which names exist, the read cache and never-overwrite creates. The two market data keys
 * are stored under fixed item names (fixed-names.js), the names they have always had.
 *
 * No backend ever puts a secret in a process argument list. Values are cached in memory for a
 * short time so the hot path does not spawn a process per call.
 *
 * Tests: LEAFY_KEYCHAIN=memory uses an in-process map seeded from LEAFY_KEY_<NAME>.
 */
import { findKey } from "./hooks.js";
import { PATHS } from "./paths.js";
import { selectBackend } from "./secrets/index.js";
import { runSecurity } from "./secrets/macos.js";
import { nameToFixed } from "./fixed-names.js";

let backend = null;
/** The secret store for this machine, made on first use (so a test can set the environment first). */
function store() {
  if (!backend) backend = selectBackend({ home: PATHS.home });
  return backend;
}
const TTL_MS = 60_000;

export const KEY_NAMES = [
  "anthropic", // Anthropic API key
  "soldata", // market data API key (read + quote)
  "soldata_private", // Market data Ed25519 private key (signs live swaps)
  "x_bearer", // X API bearer token
  "xai", // xAI key (Grok x_search), optional
  "telegram", // Telegram bot token
  "rpc_url", // Solana RPC websocket/http URL with key, optional
  "bsc_rpc_url", // BSC JSON-RPC https (or wss) URL with key, optional
  "elysium_rpc_url", // Elysium JSON-RPC https URL with key, optional (asked first; the public nodes while it fails or lags)
  "pumpportal", // PumpPortal API key, optional
  "elevenlabs", // optional cloud TTS
  "openrouter", // OpenRouter API key: a second model provider, optional
  "pinata", // Pinata JWT: uploads a coin's picture and details for vault-wallet launches, optional
];

/**
 * Secrets the daemon makes for itself. They are never listed, set or deleted
 * through sys.keys.*, and no RPC returns one except the two Mac-only calls
 * that show a backup (vault.seed.reveal, leaf.phrase.reveal) or an enrolment QR (totp.enroll.start).
 */
export const SECRET_NAMES = [
  "master_seed", // BIP39 phrase behind the vault and the bundle wallets (core/src/vault)
  "totp", // authenticator secret for remote actions (core/src/remote/totp.js)
  "remote_identity", // this agent's relay sign-in key and end-to-end key (core/src/remote)
  "leaf_seed", // the Leaf Vault's 24-word phrase (core/src/leaf); shown only by leaf.phrase.reveal on the Mac
  "leaf_ledger", // the Keychain copy of the leaf ledger: the next free leaf of every tree (core/src/leaf/ledger.js)
];

const memory = process.env.LEAFY_KEYCHAIN === "memory" ? new Map() : null;
if (memory) {
  for (const n of KEY_NAMES) {
    const v = process.env["LEAFY_KEY_" + n.toUpperCase()];
    if (v) memory.set(n, v);
  }
}

const cache = new Map(); // name -> { v, at }
const valid = (name) => KEY_NAMES.includes(name) || SECRET_NAMES.includes(name);

/** One macOS `security` call (stdout, or null). Only meaningful on a Mac; elsewhere it answers null. */
export function run(args) {
  return runSecurity(args);
}

/** `replace: false`: the store itself refuses to overwrite an existing item. */
const write = (name, value, opts) => store().put(nameToFixed(name), value, opts);

export async function getKey(name) {
  if (!valid(name)) return null;
  if (memory) return memory.get(name) || null;
  const c = cache.get(name);
  if (c && Date.now() - c.at < TTL_MS) return c.v;
  let v = await store().get(nameToFixed(name));
  if (!v && store().id === "macos") {
    // A hook of a private checkout may know another place the key is kept (on the Mac): copy it across once.
    const old = await findKey(name);
    if (old) { v = old; write(name, old).catch(() => {}); }
  }
  // A missing internal secret is never remembered: a store that was locked for a moment
  // must not read as "there is no recovery phrase" for the next minute.
  if (v || !SECRET_NAMES.includes(name)) cache.set(name, { v: v || null, at: Date.now() });
  return v || null;
}

export async function hasKey(name) {
  return !!(await getKey(name));
}

export async function setKey(name, value) {
  if (!valid(name)) throw new Error("unknown key name: " + name);
  value = String(value || "").trim();
  if (!value || value.length > 8192 || /[\0\r\n]/.test(value)) throw new Error("invalid key value");
  if (memory) { memory.set(name, value); return true; }
  const ok = await write(name, value);
  cache.delete(name);
  if (!ok || (await getKey(name)) !== value) throw new Error("keychain write failed");
  return true;
}

export async function deleteKey(name) {
  if (!valid(name)) return false;
  if (memory) return memory.delete(name);
  await store().del(nameToFixed(name));
  cache.delete(name);
  return true;
}

/** Which keys are present. Never returns values. */
export async function keyStatus() {
  const out = {};
  for (const n of KEY_NAMES) out[n] = await hasKey(n);
  return out;
}

/** Internal secrets (SECRET_NAMES). Same storage and rules as keys; kept apart so no key screen can touch them. */
const secret = (name) => { if (!SECRET_NAMES.includes(name)) throw new Error("unknown secret name: " + name); return name; };
export const getSecret = (name) => getKey(secret(name));
export const hasSecret = (name) => hasKey(secret(name));
export const setSecret = (name, value) => setKey(secret(name), value);
export const deleteSecret = (name) => deleteKey(secret(name));

/**
 * Stores an internal secret only when none exists yet. Unlike setSecret it can
 * never replace one: the store refuses the write when the item is already
 * there, even if an earlier read of it failed. The vault uses this for the
 * recovery phrase.
 */
export async function createSecret(name, value) {
  secret(name);
  value = String(value || "").trim();
  if (!value || value.length > 8192 || /[\0\r\n]/.test(value)) throw new Error("invalid secret value");
  if (memory) {
    if (memory.has(name)) throw new Error("secret exists");
    memory.set(name, value);
    return true;
  }
  const ok = await write(name, value, { replace: false });
  cache.delete(name);
  if (!ok) throw new Error("keychain write failed (the secret may already exist)");
  if ((await getKey(name)) !== value) throw new Error("keychain write failed");
  return true;
}

/**
 * Which store holds the secrets here, and whether it can be used right now. Never returns a value.
 * → { backend, label, store, ok, locked?, needsPassphrase?, reason? }
 */
export async function secretStore() {
  if (memory) return { backend: "memory", label: "memory (tests)", store: "memory", ok: true };
  const b = store();
  let st;
  try { st = await b.status(); } catch (e) { st = { ok: false, reason: e.message }; }
  return { backend: st.backend || b.id, label: b.label, store: b.store, ...st };
}

/** Unlock a passphrase store (Linux without a keyring). Throws with a plain message when it cannot. */
export async function unlockSecrets(passphrase) {
  const b = store();
  if (!b.setPassphrase) throw new Error("This secret store has no passphrase.");
  await b.setPassphrase(passphrase);
  cache.clear();
  return true;
}
