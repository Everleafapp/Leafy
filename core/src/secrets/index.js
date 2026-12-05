/**
 * secrets/index.js — where keys and internal secrets are kept, per platform. keychain.js is the
 * only caller; it adds the rules (which names exist, never-overwrite creates, the read cache, the
 * old-name copy on the Mac) on top of a backend:
 *
 *   macos        the login Keychain, exactly as Everleaf for Mac always did   (secrets/macos.js)
 *   windows      DPAPI-sealed files for the signed-in user                   (secrets/windows.js)
 *   secret-tool  the desktop keyring through libsecret, on Linux              (secrets/linux.js)
 *   file         AES-256-GCM files under a passphrase, on Linux without one   (secrets/file.js)
 *
 * A backend: { id, label, store, get(name) → value | null, put(name, value, { replace }) → bool,
 * del(name), status() → { ok, locked?, reason? }, exists?(name), setPassphrase? }.
 *
 * On Linux the choice between the keyring and the file store is made once, on the first use, and
 * written down (secrets/backend in the data folder): if the keyring fails later the keys are not
 * silently looked for somewhere else, where they are not. EVERLEAF_SECRET_BACKEND picks one
 * outright (macos | windows | secret-tool | file); the tests use it.
 */
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createMacosBackend } from "./macos.js";
import { createWindowsBackend } from "./windows.js";
import { createSecretToolBackend, secretToolWorks, secretToolBin } from "./linux.js";
import { createFileBackend } from "./file.js";

export const BACKENDS = ["macos", "windows", "secret-tool", "file"];

function make(id, { home, env }) {
  if (id === "macos") return createMacosBackend();
  if (id === "windows") return createWindowsBackend({ home });
  if (id === "secret-tool") return createSecretToolBackend({ home, bin: secretToolBin(env) });
  if (id === "file") return createFileBackend({ home, passphrase: env.EVERLEAF_SECRET_PASSPHRASE || "" });
  throw new Error("unknown secret backend: " + id);
}

/**
 * Linux (and any other Unix): the keyring when secret-tool works, else the passphrase file store.
 * Decided on the first call and remembered in <home>/secrets/backend.
 */
function createAutoBackend({ home, env, probe = secretToolWorks }) {
  const choiceFile = join(home, "secrets", "backend");
  let chosen = null, choosing = null;
  async function pick() {
    if (chosen) return chosen;
    if (!choosing) choosing = (async () => {
      let id = null;
      try { id = readFileSync(choiceFile, "utf8").trim(); } catch { /* first run */ }
      if (id !== "secret-tool" && id !== "file") {
        id = (await probe(secretToolBin(env)).catch(() => false)) ? "secret-tool" : "file";
        try { mkdirSync(join(home, "secrets"), { recursive: true, mode: 0o700 }); writeFileSync(choiceFile, id + "\n", { mode: 0o600 }); } catch { /* read-only home: decide again next run */ }
      }
      chosen = make(id, { home, env });
      return chosen;
    })().finally(() => { choosing = null; });
    return choosing;
  }
  return {
    id: "auto",
    get label() { return chosen ? chosen.label : "system keyring or encrypted file"; },
    get store() { return chosen ? chosen.store : "the secure store"; },
    get: async (name) => (await pick()).get(name),
    put: async (name, value, opts) => (await pick()).put(name, value, opts),
    del: async (name) => (await pick()).del(name),
    exists: async (name) => { const b = await pick(); return b.exists ? b.exists(name) : null; },
    async status() { const b = await pick(); return { ...(await b.status()), backend: b.id }; },
    async setPassphrase(p) { const b = await pick(); if (!b.setPassphrase) throw new Error("this secret store has no passphrase"); return b.setPassphrase(p); },
    resolve: pick,
  };
}

/** The backend for this machine (or the one EVERLEAF_SECRET_BACKEND names). */
export function selectBackend({ platform = process.platform, env = process.env, home, probe } = {}) {
  const want = String(env.EVERLEAF_SECRET_BACKEND || "").trim().toLowerCase();
  if (want) {
    if (want === "auto" || want === "linux") return createAutoBackend({ home, env, probe });
    if (!BACKENDS.includes(want)) throw new Error(`EVERLEAF_SECRET_BACKEND must be one of ${BACKENDS.join(", ")}, auto`);
    return make(want, { home, env });
  }
  if (platform === "darwin") return make("macos", { home, env });
  if (platform === "win32") return make("windows", { home, env });
  return createAutoBackend({ home, env, probe });
}
