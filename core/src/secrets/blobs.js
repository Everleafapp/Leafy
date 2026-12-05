/**
 * secrets/blobs.js — one sealed file per secret in an owner-only folder, for the stores that keep
 * secrets on disk (Windows DPAPI, the passphrase file store) and for the markers the Linux keyring
 * store leaves behind.
 *
 * Only ever sealed bytes are written here, never a secret in the clear. A new file is written to a
 * temporary name and then hard-linked into place, which fails when the name is already taken: that
 * is how `replace: false` refuses to overwrite, atomically, even across two processes. A replace
 * is a rename over the old file, so a reader sees the old value or the new one, never half of one.
 */
import { mkdirSync, chmodSync, readFileSync, writeFileSync, linkSync, renameSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export function createBlobs(dir, ext) {
  const file = (name) => join(dir, name + ext);
  const ensure = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* not on Windows */ }
  };
  return {
    dir,
    file,
    exists: (name) => existsSync(file(name)),
    read(name) {
      try { return readFileSync(file(name)); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    },
    /** → true when written; false when `replace` is false and the name is taken. */
    write(name, bytes, { replace = true } = {}) {
      ensure();
      const target = file(name);
      const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
      writeFileSync(tmp, bytes, { mode: 0o600 });
      try { chmodSync(tmp, 0o600); } catch { /* */ }
      try {
        if (replace) { renameSync(tmp, target); return true; }
        try { linkSync(tmp, target); return true; }
        catch (e) {
          if (e.code === "EEXIST") return false;
          // A file system without hard links: an exclusive create is the next best thing.
          if (e.code !== "EPERM" && e.code !== "ENOTSUP" && e.code !== "EXDEV") throw e;
          try { writeFileSync(target, bytes, { flag: "wx", mode: 0o600 }); return true; } catch (e2) { if (e2.code === "EEXIST") return false; throw e2; }
        }
      } finally { rmSync(tmp, { force: true }); }
    },
    del(name) { rmSync(file(name), { force: true }); return true; },
  };
}
