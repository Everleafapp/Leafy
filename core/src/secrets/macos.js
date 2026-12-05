/**
 * secrets/macos.js — the macOS login Keychain (service "everleaf.<name>", account "everleaf").
 * This is exactly the store Leafy for Mac has always used, so every key is found where it was left.
 *
 * Writes go through `security -i` on stdin so a secret never appears in a process argument list.
 *
 * Tests may stand a fake `security` in for the real one (LEAFY_TEST_SECURITY_BIN), and only under
 * the test runner (node --test sets NODE_TEST_CONTEXT).
 */
import { execFile, spawn } from "node:child_process";

const ACCOUNT = "everleaf";
const SERVICE = "everleaf.";

export function securityBin(env = process.env) {
  return (env.NODE_TEST_CONTEXT && env.LEAFY_TEST_SECURITY_BIN) || "/usr/bin/security";
}

/** One `security` call → its stdout without the trailing newline, or null when it failed. */
export function runSecurity(args, bin = securityBin()) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 8000, maxBuffer: 1 << 20 }, (err, stdout) => {
      resolve(err ? null : String(stdout).replace(/\n$/, ""));
    });
  });
}

export function createMacosBackend({ bin = securityBin() } = {}) {
  const run = (args) => runSecurity(args, bin);

  /** `replace: false` leaves out -U, so the Keychain itself refuses to overwrite an existing item. */
  function put(name, value, { replace = true } = {}) {
    const q = (s) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
    const cmd = `add-generic-password ${replace ? "-U " : ""}-a ${ACCOUNT} -s ${SERVICE}${name} -l ${q("Everleaf " + name)} -w ${q(value)}\n`;
    return new Promise((resolve) => {
      const p = spawn(bin, ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
      p.on("error", () => resolve(false));
      p.on("close", (code) => resolve(code === 0));
      p.stdin.on("error", () => {});
      p.stdin.end(cmd);
    });
  }

  return {
    id: "macos",
    /** How the owner hears about it. */
    label: "macOS Keychain",
    store: "the Keychain",
    get: (name) => run(["find-generic-password", "-a", ACCOUNT, "-s", SERVICE + name, "-w"]),
    put,
    async del(name) { await run(["delete-generic-password", "-a", ACCOUNT, "-s", SERVICE + name]); return true; },
    status: () => ({ ok: true }),
    run,
  };
}
