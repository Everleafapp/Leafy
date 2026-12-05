/**
 * secrets/file.js — an encrypted secret store on disk, for a Linux machine without a working
 * keyring (a server, a minimal desktop, a container).
 *
 * Each secret is one file <data folder>/secrets/<name>.enc (mode 600, folder 700): AES-256-GCM with a
 * fresh 12-byte nonce, the secret's name as associated data (a file renamed to another secret will
 * not open), and a key derived with scrypt from a passphrase and a random salt kept beside them
 * (secrets/.salt). A small sealed check value (secrets/.check) tells a wrong passphrase apart from
 * a missing secret.
 *
 * The passphrase comes from EVERLEAF_SECRET_PASSPHRASE or is given at run time (`leafy unlock`,
 * sys.secrets.unlock from the desktop). Without one nothing is stored: a write fails with a clear
 * message rather than ever putting a secret on disk in the clear. A create refuses an existing
 * file atomically (blobs.js), locked or not.
 */
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes, scryptSync, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { createBlobs } from "./blobs.js";

const CHECK = "everleaf secret store v1";
export const NO_PASSPHRASE = "The secret store is locked: set EVERLEAF_SECRET_PASSPHRASE or run `leafy unlock` first. Nothing was stored.";

function seal(key, aad, plain) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(Buffer.from(plain, "utf8")), c.final()]);
  return Buffer.from(JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") }) + "\n");
}

function open(key, aad, bytes) {
  const j = JSON.parse(String(bytes));
  if (j.v !== 1) throw new Error("unknown secret file version");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(j.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(j.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(j.ct, "base64")), d.final()]).toString("utf8");
}

/**
 * `cost` is scrypt's N (2^15 by default: about a tenth of a second, once per run; the key is kept
 * in memory after that). Tests pass a smaller one.
 */
export function createFileBackend({ home, passphrase = process.env.EVERLEAF_SECRET_PASSPHRASE || "", cost = 2 ** 15 }) {
  const dir = join(home, "secrets");
  const blobs = createBlobs(dir, ".enc");
  const meta = createBlobs(dir, "");
  let pass = String(passphrase || "");
  let key = null, keyFor = null, problem = null;

  function salt() {
    let s = meta.read(".salt");
    if (s && s.length >= 16) return s;
    meta.write(".salt", randomBytes(16), { replace: false });
    return meta.read(".salt");
  }

  /** The key for the current passphrase, checked against .check (made the first time). → key | null */
  function unlock() {
    if (!pass) { problem = "no passphrase"; return null; }
    const tag = createHash("sha256").update(pass).digest("hex");
    if (key && keyFor === tag) return key;
    const k = scryptSync(pass, salt(), 32, { N: cost, r: 8, p: 1, maxmem: 256 * cost * 8 + (1 << 20) });
    const check = meta.read(".check");
    if (check) {
      try { if (open(k, ".check", check) !== CHECK) throw new Error("bad check"); }
      catch { problem = "wrong passphrase"; key = null; keyFor = null; return null; }
    } else meta.write(".check", seal(k, ".check", CHECK), { replace: false });
    key = k; keyFor = tag; problem = null;
    return key;
  }

  return {
    id: "file",
    label: "encrypted file (AES-256-GCM)",
    store: "the encrypted secret store",
    async get(name) {
      const bytes = blobs.read(name);
      if (!bytes) return null;
      const k = unlock();
      if (!k) return null;
      try { return open(k, "everleaf." + name, bytes); } catch { return null; }
    },
    async put(name, value, { replace = true } = {}) {
      if (!replace && blobs.exists(name)) return false;
      const k = unlock();
      if (!k) throw new Error(problem === "wrong passphrase" ? "The secret store passphrase is wrong. Nothing was stored." : NO_PASSPHRASE);
      return blobs.write(name, seal(k, "everleaf." + name, String(value)), { replace });
    },
    async del(name) { return blobs.del(name); },
    exists: async (name) => blobs.exists(name),
    /** Give the passphrase at run time. Throws when it does not open a store that already has one. */
    setPassphrase(p) {
      const before = pass;
      pass = String(p || "");
      if (!pass) throw new Error("empty passphrase");
      if (!unlock()) { const why = problem; pass = before; key = null; keyFor = null; throw new Error(why === "wrong passphrase" ? "That passphrase does not open the secret store." : "The secret store could not be unlocked."); }
      return true;
    },
    status() {
      const locked = !unlock();
      const fresh = !existsSync(join(dir, ".check"));
      return { ok: !locked, locked, needsPassphrase: locked, ...(locked ? { reason: problem === "wrong passphrase" ? "the passphrase does not open the secret store" : fresh ? "no passphrase yet: choose one with `leafy unlock` or EVERLEAF_SECRET_PASSPHRASE" : "locked: give the passphrase with `leafy unlock`" } : {}) };
    },
    /** For tests: the raw bytes on disk. */
    _raw: (name) => { try { return readFileSync(blobs.file(name)); } catch { return null; } },
  };
}
