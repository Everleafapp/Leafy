/**
 * secrets/windows.js — secrets on Windows, sealed with DPAPI for the signed-in user.
 *
 * Each secret is one file in <data folder>\secrets\<name>.dpapi holding what
 * ProtectedData.Protect(value, "everleaf.<name>", CurrentUser) returned: only this Windows user, on
 * this machine, can open it. The sealing runs in Windows PowerShell; the script goes in as
 * -EncodedCommand and holds no secret, and the value itself travels on stdin (base64), never in a
 * process argument. Files are written by blobs.js: a create refuses an existing file atomically.
 *
 * Why not Credential Manager: it has no way in from PowerShell without extra modules, and its
 * blobs are limited in size; DPAPI is what Credential Manager uses underneath anyway.
 *
 * Tests may stand a fake PowerShell in (EVERLEAF_TEST_POWERSHELL_BIN), only under the test runner.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createBlobs } from "./blobs.js";
import { powershellPath, powershellArgs } from "../platform.js";

export function powershellBin(env = process.env) {
  return (env.NODE_TEST_CONTEXT && env.EVERLEAF_TEST_POWERSHELL_BIN) || powershellPath(env);
}

/** The script for one Protect/Unprotect. `name` is one of the fixed secret names (checked by keychain.js). */
export function dpapiScript(op, name) {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("bad secret name");
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
    `$e = [Text.Encoding]::UTF8.GetBytes('everleaf.${name}')`,
    `$o = [System.Security.Cryptography.ProtectedData]::${op === "protect" ? "Protect" : "Unprotect"}($in, $e, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    "[Console]::Out.Write([Convert]::ToBase64String($o))",
  ].join("\n");
}

/** Bytes in on stdin, base64 out on stdout. → Buffer, or null when PowerShell failed. */
function dpapi(bin, op, name, bytes) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try { child = spawn(bin, powershellArgs(dpapiScript(op, name)), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); }
    catch { return resolve(null); }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* */ } }, 20_000);
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 && out.trim() ? Buffer.from(out.trim(), "base64") : null); });
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(bytes).toString("base64"));
  });
}

export function createWindowsBackend({ home, bin = powershellBin() }) {
  const blobs = createBlobs(join(home, "secrets"), ".dpapi");
  return {
    id: "windows",
    label: "Windows (DPAPI)",
    store: "the Windows secure store",
    async get(name) {
      const sealed = blobs.read(name);
      if (!sealed) return null;
      const plain = await dpapi(bin, "unprotect", name, sealed);
      return plain ? plain.toString("utf8") : null;
    },
    async put(name, value, { replace = true } = {}) {
      if (!replace && blobs.exists(name)) return false;
      const sealed = await dpapi(bin, "protect", name, Buffer.from(String(value), "utf8"));
      if (!sealed) return false;
      return blobs.write(name, sealed, { replace });
    },
    async del(name) { return blobs.del(name); },
    /** Does a sealed file exist, even one that cannot be opened right now? */
    exists: async (name) => blobs.exists(name),
    status: () => ({ ok: true }),
  };
}
