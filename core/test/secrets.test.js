/**
 * The secret stores of every platform, run on this machine with the OS tools faked:
 * Windows DPAPI (a fake PowerShell), the Linux keyring (a fake secret-tool), the passphrase file
 * store, how a backend is chosen, and keychain.js on top of each. Throughout: a secret never shows
 * in a process argument or in a file in the clear, and a create never replaces an existing secret.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, statSync, copyFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createWindowsBackend, powershellBin, dpapiScript } from "../src/secrets/windows.js";
import { createSecretToolBackend, secretToolWorks, secretToolBin } from "../src/secrets/linux.js";
import { createFileBackend } from "../src/secrets/file.js";
import { selectBackend } from "../src/secrets/index.js";
import { securityBin } from "../src/secrets/macos.js";

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_PS = join(here, "helpers", "fake-powershell.js");
const FAKE_ST = join(here, "helpers", "fake-secret-tool.js");
const SECRET = "sk-test-not-a-real-key-0123456789";
const scratch = (p) => mkdtempSync(join(tmpdir(), p));
const withEnv = async (vars, fn) => {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};

test("fake OS tools are honoured only under the test runner", () => {
  assert.equal(powershellBin({ EVERLEAF_TEST_POWERSHELL_BIN: "/x" }).endsWith("powershell.exe"), true);
  assert.equal(powershellBin({ EVERLEAF_TEST_POWERSHELL_BIN: "/x", NODE_TEST_CONTEXT: "child" }), "/x");
  assert.equal(secretToolBin({ EVERLEAF_TEST_SECRET_TOOL_BIN: "/x", PATH: "/nowhere" }) === "/x", false);
  assert.equal(secretToolBin({ EVERLEAF_TEST_SECRET_TOOL_BIN: "/x", NODE_TEST_CONTEXT: "child" }), "/x");
  assert.equal(securityBin({ LEAFY_TEST_SECURITY_BIN: "/x" }), "/usr/bin/security");
});

test("windows: DPAPI-sealed files, the secret only on stdin, a create never replaces", async () => {
  const home = scratch("el-win-");
  const log = join(home, "ps.log");
  try {
    await withEnv({ FAKE_PS_LOG: log }, async () => {
      const b = createWindowsBackend({ home, bin: FAKE_PS });
      assert.equal(await b.get("anthropic"), null);
      assert.equal(await b.put("anthropic", SECRET), true);
      assert.equal(await b.get("anthropic"), SECRET);
      const sealed = readFileSync(join(home, "secrets", "anthropic.dpapi"));
      assert.equal(sealed.includes(Buffer.from(SECRET)), false, "sealed on disk");
      assert.equal(sealed.toString("base64").includes(Buffer.from(SECRET).toString("base64")), false);
      // A create refuses an existing secret, and the old value stays.
      assert.equal(await b.put("anthropic", "other-value", { replace: false }), false);
      assert.equal(await b.get("anthropic"), SECRET);
      assert.equal(await b.put("anthropic", "replaced-value"), true);
      assert.equal(await b.get("anthropic"), "replaced-value");
      // DPAPI entropy binds the file to its name: a copy under another name does not open.
      copyFileSync(join(home, "secrets", "anthropic.dpapi"), join(home, "secrets", "telegram.dpapi"));
      assert.equal(await b.get("telegram"), null);
      await b.del("anthropic");
      assert.equal(await b.get("anthropic"), null);
      const argv = readFileSync(log, "utf8");
      assert.equal(argv.includes(SECRET) || argv.includes("replaced-value") || argv.includes(Buffer.from(SECRET).toString("base64")), false, "never in argv");
      assert.match(dpapiScript("protect", "x"), /CurrentUser/);
      assert.throws(() => dpapiScript("protect", "a'b"), /bad secret name/);
    });
    // PowerShell missing or failing: nothing is written, nothing is returned.
    await withEnv({ FAKE_PS_BROKEN: "1" }, async () => {
      const b = createWindowsBackend({ home, bin: FAKE_PS });
      assert.equal(await b.put("xai", SECRET), false);
      assert.equal(existsSync(join(home, "secrets", "xai.dpapi")), false);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("linux keyring: secret-tool with the secret on stdin; a create refuses even when the keyring is locked", async () => {
  const home = scratch("el-st-");
  const kr = join(home, "keyring.json"), log = join(home, "st.log");
  try {
    await withEnv({ FAKE_SECRET_TOOL_FILE: kr, FAKE_SECRET_TOOL_LOG: log, FAKE_SECRET_TOOL_LOCKED: undefined }, async () => {
      assert.equal(await secretToolWorks(FAKE_ST), true);
      assert.deepEqual(JSON.parse(readFileSync(kr, "utf8")), {}, "the probe item is cleared");
      assert.equal(await secretToolWorks(null), false);
      const b = createSecretToolBackend({ home, bin: FAKE_ST });
      assert.equal(await b.put("master_seed", SECRET, { replace: false }), true);
      assert.equal(await b.get("master_seed"), SECRET);
      assert.equal(JSON.parse(readFileSync(kr, "utf8"))["service\u0000everleaf.master_seed\u0000account\u0000everleaf"], SECRET, "same names as the Keychain");
      assert.equal(await b.put("master_seed", "zoo", { replace: false }), false);
      // Locked keyring: a lookup finds nothing, but the marker still refuses the create.
      process.env.FAKE_SECRET_TOOL_LOCKED = "1";
      assert.equal(await b.get("master_seed"), null);
      assert.equal(await b.put("master_seed", "zoo", { replace: false }), false);
      delete process.env.FAKE_SECRET_TOOL_LOCKED;
      assert.equal(await b.get("master_seed"), SECRET);
      // An item already in the keyring (made by another install) also refuses a create.
      const s = JSON.parse(readFileSync(kr, "utf8")); s["service\u0000everleaf.totp\u0000account\u0000everleaf"] = "abc"; writeFileSync(kr, JSON.stringify(s));
      assert.equal(await b.put("totp", "def", { replace: false }), false);
      assert.equal(await b.get("totp"), "abc");
      await b.del("master_seed");
      assert.equal(await b.get("master_seed"), null);
      assert.equal(await b.put("master_seed", "fresh", { replace: false }), true, "after a delete a new one may be made");
      assert.equal(readFileSync(log, "utf8").includes(SECRET), false, "never in argv");
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("file store: AES-256-GCM under a passphrase, owner-only files, no passphrase means nothing stored", async () => {
  const home = scratch("el-fs-");
  try {
    const locked = createFileBackend({ home, passphrase: "", cost: 1024 });
    await assert.rejects(locked.put("anthropic", SECRET), /locked.*EVERLEAF_SECRET_PASSPHRASE/);
    assert.equal(existsSync(join(home, "secrets", "anthropic.enc")), false, "never in the clear");
    assert.equal((await locked.status()).locked, true);

    const b = createFileBackend({ home, passphrase: "correct horse", cost: 1024 });
    assert.equal(await b.put("anthropic", SECRET), true);
    assert.equal(await b.get("anthropic"), SECRET);
    const raw = b._raw("anthropic");
    assert.equal(raw.includes(Buffer.from(SECRET)), false);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(home, "secrets", "anthropic.enc")).mode & 0o777, 0o600);
      assert.equal(statSync(join(home, "secrets")).mode & 0o777, 0o700);
    }
    assert.equal(await b.put("anthropic", "x", { replace: false }), false);
    assert.equal(await b.get("anthropic"), SECRET);
    // A file moved to another secret's name does not open (the name is the associated data).
    copyFileSync(join(home, "secrets", "anthropic.enc"), join(home, "secrets", "telegram.enc"));
    assert.equal(await b.get("telegram"), null);

    // Wrong passphrase: nothing opens, nothing is written, and it says so.
    const wrong = createFileBackend({ home, passphrase: "wrong", cost: 1024 });
    assert.equal(await wrong.get("anthropic"), null);
    assert.match((await wrong.status()).reason, /passphrase does not open/);
    await assert.rejects(wrong.put("xai", "v"), /passphrase is wrong/);
    // A create is refused even while locked.
    assert.equal(await wrong.put("anthropic", "x", { replace: false }), false);
    assert.throws(() => wrong.setPassphrase("still wrong"), /does not open/);
    assert.equal(wrong.setPassphrase("correct horse"), true);
    assert.equal(await wrong.get("anthropic"), SECRET);
    assert.deepEqual(readdirSync(join(home, "secrets")).filter((f) => f.endsWith(".tmp")), [], "no temp files left");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("backend choice: macOS Keychain, Windows DPAPI, Linux keyring when it works, else the file store (remembered)", async () => {
  const home = scratch("el-pick-");
  try {
    assert.equal(selectBackend({ platform: "darwin", env: {}, home }).id, "macos");
    assert.equal(selectBackend({ platform: "win32", env: {}, home }).id, "windows");
    assert.equal(selectBackend({ platform: "darwin", env: { EVERLEAF_SECRET_BACKEND: "file" }, home }).id, "file");
    assert.throws(() => selectBackend({ platform: "linux", env: { EVERLEAF_SECRET_BACKEND: "nope" }, home }), /must be one of/);
    let probes = 0;
    const yes = async () => { probes++; return true; };
    const no = async () => { probes++; return false; };
    const a = selectBackend({ platform: "linux", env: {}, home, probe: no });
    assert.equal((await a.resolve()).id, "file");
    assert.equal(readFileSync(join(home, "secrets", "backend"), "utf8").trim(), "file");
    // Remembered: a keyring that starts working later does not move the secrets.
    const b = selectBackend({ platform: "linux", env: {}, home, probe: yes });
    assert.equal((await b.resolve()).id, "file");
    assert.equal(probes, 1);
    rmSync(join(home, "secrets"), { recursive: true, force: true });
    const c = selectBackend({ platform: "linux", env: {}, home, probe: yes });
    assert.equal((await c.resolve()).id, "secret-tool");
    assert.equal((await c.status()).backend, "secret-tool");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

/** keychain.js in a child process with its environment, against a fake tool. */
function child(env, body) {
  const dir = scratch("el-kc-");
  const file = join(dir, "child.mjs");
  writeFileSync(file, `const k = await import(${JSON.stringify(join(here, "..", "src", "keychain.js"))});\nconst out = {};\n${body}\nprocess.stdout.write(JSON.stringify(out));`);
  // Any Keychain call goes to an empty fake, never to this Mac's real one.
  const e = { ...process.env, LEAFY_HOME: join(dir, "home"), LEAFY_TEST_SECURITY_BIN: join(here, "helpers", "fake-security.js"), FAKE_KEYCHAIN_FILE: join(dir, "kc.json"), ...env };
  delete e.LEAFY_KEYCHAIN;
  e.NODE_TEST_CONTEXT ||= "child";
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", file], { env: e, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const BODY = `
  out.store = await k.secretStore();
  await k.setKey("anthropic", ${JSON.stringify(SECRET)});
  out.get = await k.getKey("anthropic");
  out.status = (await k.keyStatus()).anthropic;
  await k.createSecret("master_seed", "first phrase");
  try { await k.createSecret("master_seed", "second phrase"); out.replaced = true; } catch (e) { out.refused = e.message; }
  out.seed = await k.getSecret("master_seed");
  await k.deleteKey("anthropic");
  out.after = await k.getKey("anthropic");
  try { await k.setKey("nope", "x"); } catch (e) { out.unknown = e.message; }
`;

test("keychain.js on Windows (DPAPI) and Linux (keyring, file store): same API, same rules", () => {
  const dir = scratch("el-kcw-");
  try {
    const win = child({ EVERLEAF_SECRET_BACKEND: "windows", EVERLEAF_TEST_POWERSHELL_BIN: FAKE_PS }, BODY);
    assert.equal(win.store.backend, "windows");
    assert.equal(win.get, SECRET); assert.equal(win.status, true);
    assert.match(win.refused, /already exist/); assert.equal(win.seed, "first phrase");
    assert.equal(win.after, null); assert.match(win.unknown, /unknown key name/);

    const st = child({ EVERLEAF_SECRET_BACKEND: "secret-tool", EVERLEAF_TEST_SECRET_TOOL_BIN: FAKE_ST, FAKE_SECRET_TOOL_FILE: join(dir, "kr.json") }, BODY);
    assert.equal(st.store.label, "system keyring (Secret Service)");
    assert.equal(st.get, SECRET); assert.match(st.refused, /already exist/); assert.equal(st.seed, "first phrase"); assert.equal(st.after, null);

    const f = child({ EVERLEAF_SECRET_BACKEND: "file", EVERLEAF_SECRET_PASSPHRASE: "pw" }, BODY);
    assert.equal(f.store.ok, true);
    assert.equal(f.get, SECRET); assert.match(f.refused, /already exist/); assert.equal(f.seed, "first phrase"); assert.equal(f.after, null);

    // The file store without a passphrase: a clear refusal, then unlockSecrets opens it.
    const locked = child({ EVERLEAF_SECRET_BACKEND: "file", EVERLEAF_SECRET_PASSPHRASE: "" }, `
      out.store = await k.secretStore();
      try { await k.setKey("anthropic", "v"); } catch (e) { out.err = e.message; }
      await k.unlockSecrets("pw2");
      await k.setKey("anthropic", "v");
      out.get = await k.getKey("anthropic");
    `);
    assert.equal(locked.store.locked, true);
    assert.match(locked.err, /locked/);
    assert.equal(locked.get, "v");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
