/**
 * Leafy on Windows and Linux, checked from this machine: the data folder and the daemon's
 * socket or named pipe, the open-port check, the file-mode checks, the system voice and player,
 * and the agent's computer tools, each with the OS calls played by the test.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { defaultHome, socketPath, pipePath, isPipe, PATHS } from "../src/paths.js";
import { which, powershellArgs, osName } from "../src/platform.js";
import { openPorts, parseNetstat, parseProcNet, parseLsof } from "../src/sys/ports.js";
import { modeCheck } from "../src/sys/index.js";
import { ttsEngine, ttsEngineLabel, sapiScript, systemSpeakToWav, playerCommand, createSystemPlayer, canListen, LISTEN_ONLY_MAC, installHint } from "../src/voice/system.js";
import { createMac, MAC_ONLY } from "../src/agent/mac.js";

test("data folder: macOS as always, %APPDATA%\\Everleaf on Windows, XDG on Linux", () => {
  assert.equal(defaultHome({ platform: "darwin", home: "/Users/you" }), "/Users/you/Library/Application Support/Everleaf");
  assert.equal(defaultHome({ platform: "win32", env: { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, home: "C:\\Users\\a" }), "C:\\Users\\a\\AppData\\Roaming\\Everleaf");
  assert.equal(defaultHome({ platform: "win32", env: {}, home: "C:\\Users\\a" }), "C:\\Users\\a\\AppData\\Roaming\\Everleaf");
  assert.equal(defaultHome({ platform: "linux", env: {}, home: "/home/a" }), "/home/a/.local/share/everleaf");
  assert.equal(defaultHome({ platform: "linux", env: { XDG_DATA_HOME: "/data/x" }, home: "/home/a" }), "/data/x/everleaf");
  assert.equal(defaultHome({ platform: "linux", env: { XDG_DATA_HOME: "relative" }, home: "/home/a" }), "/home/a/.local/share/everleaf", "a relative XDG path is ignored, as the spec says");
});

test("socket: a Unix socket in the data folder, a per-folder named pipe on Windows", () => {
  const p = socketPath("C:\\Users\\a\\AppData\\Roaming\\Everleaf", { platform: "win32" });
  assert.match(p, /^\\\\\.\\pipe\\everleaf-[0-9a-f]{12}$/);
  assert.equal(p, pipePath("C:\\Users\\a\\AppData\\Roaming\\Everleaf"));
  assert.notEqual(p, pipePath("C:\\Users\\b\\AppData\\Roaming\\Everleaf"), "one pipe per data folder");
  assert.equal(isPipe(p), true);
  assert.equal(isPipe("/home/a/.local/share/everleaf/everleaf.sock"), false);
  assert.equal(socketPath("/home/a/.local/share/everleaf", { platform: "linux" }), "/home/a/.local/share/everleaf/everleaf.sock");
  assert.match(socketPath("/" + "x".repeat(120), { platform: "linux", mkdir: false }), /everleaf-[0-9a-f]{12}\/s$/, "too long for sun_path: a short hashed folder");
  assert.equal(typeof PATHS.sock, "string");
});

test("which: PATH and PATHEXT, nothing invented", () => {
  const have = new Set(["/opt/x/bin/espeak-ng", "C:\\Tools\\ffmpeg.EXE".toLowerCase(), "c:\\tools\\ffmpeg.exe"]);
  const exists = (p) => have.has(p) || have.has(p.toLowerCase());
  assert.equal(which("espeak-ng", { platform: "linux", env: { PATH: "/opt/x/bin:/usr/bin" }, exists }), "/opt/x/bin/espeak-ng");
  assert.equal(which("nothing-here", { platform: "linux", env: { PATH: "/opt/x/bin" }, exists }), null);
  assert.equal(which("ffmpeg", { platform: "win32", env: { PATH: "C:\\Tools", PATHEXT: ".COM;.EXE" }, exists }), "C:\\Tools\\ffmpeg.exe");
  assert.equal(osName("win32"), "Windows");
  const args = powershellArgs("Write-Output 'hi'");
  assert.equal(args.at(-2), "-EncodedCommand");
  assert.equal(Buffer.from(args.at(-1), "base64").toString("utf16le"), "Write-Output 'hi'");
});

test("open ports: lsof on macOS, netstat on Windows, /proc on Linux, and 'not checked' when there is no way", async () => {
  assert.deepEqual(parseLsof("COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 1 a 20u IPv4 0x1 0t0 TCP *:5000 (LISTEN)\nnode 1 a 21u IPv4 0x1 0t0 TCP 10.0.0.1:5555->1.1.1.1:443 (ESTABLISHED)\n"), ["*:5000 (LISTEN)"]);
  const netstat = [
    "Active Connections", "", "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       900",
    "  TCP    127.0.0.1:7000         0.0.0.0:0              LISTENING       4242",
    "  TCP    10.0.0.2:50000         1.2.3.4:443            ESTABLISHED     4242",
    "  UDP    0.0.0.0:5353           *:*                                    4242",
  ].join("\r\n");
  assert.deepEqual(parseNetstat(netstat, 4242), ["127.0.0.1:7000 (LISTEN)", "UDP 0.0.0.0:5353"]);
  const win = await openPorts({ platform: "win32", pid: 4242, run: async (cmd) => (cmd === "netstat" ? netstat : null) });
  assert.deepEqual(win, { ports: ["127.0.0.1:7000 (LISTEN)", "UDP 0.0.0.0:5353"], checked: true });
  assert.deepEqual(await openPorts({ platform: "win32", pid: 1, run: async () => null }), { ports: [], checked: false, why: "netstat did not answer" });

  const tcp = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
    + "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0\n"
    + "   1: 0100007F:1F91 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 999 1 0\n"
    + "   2: 0100007F:C000 0100007F:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 222 1 0\n";
  assert.deepEqual(parseProcNet({ tcp }, new Set(["111", "222"])), ["127.0.0.1:8080 (LISTEN)"], "only our own listening socket");
  const fds = { 3: "socket:[111]", 4: "/dev/null", 5: "socket:[222]" };
  const linux = await openPorts({ platform: "linux", readdir: () => Object.keys(fds), readlink: (p) => fds[p.split("/").pop()], readFile: (p) => (p.endsWith("/tcp") ? tcp : (() => { throw new Error("none"); })()) });
  assert.deepEqual(linux, { ports: ["127.0.0.1:8080 (LISTEN)"], checked: true });
  const none = await openPorts({ platform: "linux", readdir: () => { throw new Error("no /proc"); }, find: () => null });
  assert.equal(none.checked, false);
  assert.match(none.why, /no way to list sockets/);
});

test("file-mode checks: real on Unix, 'n/a on Windows' and soft there, never a failure", () => {
  const w = modeCheck("db", "Database owner-only", "C:\\x\\everleaf.db", "600", { platform: "win32" });
  assert.deepEqual(w, { id: "db", label: "Database owner-only", ok: true, soft: true, detail: "n/a on Windows" });
  assert.equal(modeCheck("socket", "Pipe", "\\\\.\\pipe\\everleaf-abc", "600", { platform: "linux" }).detail, "n/a on Windows");
  assert.deepEqual(modeCheck("db", "Database owner-only", "/x", "600", { platform: "linux", read: () => "644" }), { id: "db", label: "Database owner-only", ok: false, detail: "644" });
  assert.equal(modeCheck("db", "Database owner-only", "/x", "600", { platform: "linux", read: () => "600" }).ok, true);
});

test("system voice: say on macOS, System.Speech on Windows, espeak-ng on Linux, a clear sentence when there is none", async () => {
  assert.equal(ttsEngine({ platform: "darwin" }).id, "say");
  assert.equal(ttsEngine({ platform: "win32", env: {} }).id, "sapi");
  assert.equal(ttsEngine({ platform: "linux", find: (n) => (n === "espeak" ? "/usr/bin/espeak" : null) }).id, "espeak");
  assert.deepEqual(ttsEngine({ platform: "linux", find: (n) => (n === "spd-say" ? "/usr/bin/spd-say" : null) }), { id: "spd-say", bin: "/usr/bin/spd-say", file: false });
  const none = ttsEngine({ platform: "linux", find: () => null });
  assert.equal(none.id, null);
  assert.match(ttsEngineLabel(none, "linux"), /espeak-ng/);
  assert.equal(ttsEngineLabel({ id: "say" }, "darwin"), "System voice");
  await assert.rejects(systemSpeakToWav("hi", "/tmp/x.wav", { engine: none, platform: "linux" }), /Linux has no system voice here: install espeak-ng/);

  // The words go in on stdin, never in an argument; the script names only the file and the voice.
  const calls = [];
  const run = async (cmd, args, opts) => { calls.push({ cmd, args, input: opts.input }); };
  const SECRETISH = "Your balance is 4.2 SOL, don't tell anyone";
  await systemSpeakToWav(SECRETISH, "C:\\t\\s.wav", { engine: { id: "sapi", bin: "powershell.exe" }, voice: "Microsoft Zira Desktop", wpm: 220, run });
  const script = Buffer.from(calls[0].args.at(-1), "base64").toString("utf16le");
  assert.equal(calls[0].args.join(" ").includes("balance"), false);
  assert.equal(script.includes("balance"), false);
  assert.match(script, /SetOutputToWaveFile\('C:\\t\\s\.wav'\)/);
  assert.match(script, /SelectVoice\('Microsoft Zira Desktop'\)/);
  assert.match(script, /\$s\.Rate = 2/);
  assert.equal(Buffer.from(calls[0].input, "base64").toString("utf8"), SECRETISH);
  await systemSpeakToWav(SECRETISH, "/tmp/s.wav", { engine: { id: "espeak-ng", bin: "/usr/bin/espeak-ng" }, voice: "en-us", wpm: 175, run });
  assert.deepEqual(calls[1].args, ["-w", "/tmp/s.wav", "-s", "175", "-v", "en-us", "--stdin"]);
  assert.equal(calls[1].input, SECRETISH);
  assert.match(sapiScript({ out: "C:\\it's.wav", voice: "x'; Remove-Item C:\\ -Recurse; '" }), /SetOutputToWaveFile\('C:\\it''s\.wav'\)/, "quotes doubled");
  assert.doesNotMatch(sapiScript({ out: "a", voice: "x'; Remove-Item" }), /Remove-Item C/);
  assert.doesNotMatch(sapiScript({ out: "a", voice: "x'; Remove-Item" }), /'x'/);
});

test("system player: afplay, SoundPlayer, paplay/aplay/ffplay; spd-say speaks directly; null when there is nothing", async () => {
  assert.equal(playerCommand({ platform: "darwin" }).id, "afplay");
  assert.equal(playerCommand({ platform: "win32", env: {} }).id, "soundplayer");
  assert.equal(playerCommand({ platform: "linux", find: (n) => (n === "aplay" ? "/usr/bin/aplay" : null) }).id, "aplay");
  assert.equal(playerCommand({ platform: "linux", find: () => null }), null);
  assert.equal(createSystemPlayer(() => {}, { platform: "linux", find: () => null }), null);

  const spawned = [];
  const spawnFn = (bin, args) => {
    const c = new EventEmitter();
    c.stdin = { on() {}, end(t) { c.text = t; } };
    c.kill = () => {};
    spawned.push({ bin, args, c });
    setImmediate(() => c.emit("close", 0));
    return c;
  };
  const ended = [];
  const p = createSystemPlayer((id) => ended.push(id), { platform: "linux", find: (n) => (n === "paplay" ? "/usr/bin/paplay" : null), spawnFn, engine: { id: "espeak-ng" } });
  p.play("a", "/tmp/a.wav"); p.play("b", "/tmp/b.wav");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ended, ["a", "b"], "one after the other");
  assert.deepEqual(spawned.map((s) => [s.bin, s.args]), [["/usr/bin/paplay", ["/tmp/a.wav"]], ["/usr/bin/paplay", ["/tmp/b.wav"]]]);
  assert.equal(p.speak, undefined, "espeak-ng makes clips, so the pipeline sends files");

  const spd = createSystemPlayer((id) => ended.push(id), { platform: "linux", find: () => null, spawnFn, engine: { id: "spd-say", bin: "/usr/bin/spd-say" } });
  spd.speak("c", "hello there");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(spawned.at(-1).args, ["-w", "-e"]);
  assert.equal(spawned.at(-1).c.text, "hello there", "the words on stdin");
  assert.deepEqual(ended.at(-1), "c");

  const win = createSystemPlayer(() => {}, { platform: "win32", env: {}, spawnFn, engine: { id: "sapi" } });
  win.play("d", "C:\\t\\d.wav");
  assert.match(Buffer.from(spawned.at(-1).args.at(-1), "base64").toString("utf16le"), /SoundPlayer 'C:\\t\\d\.wav'\)\.PlaySync\(\)/);
  win.pause(); win.resume(); // no SIGSTOP on Windows: nothing thrown

  assert.equal(canListen("darwin"), true);
  assert.equal(canListen("linux"), false);
  assert.match(LISTEN_ONLY_MAC, /only on macOS.*Telegram voice notes and typed chat still work/);
  assert.match(installHint("whisper", "darwin"), /brew install whisper-cpp/);
  assert.doesNotMatch(installHint("whisper", "linux"), /brew/);
});

test("agent tools off the Mac: no shell, no typing, no AppleScript; open goes to the system opener; files still work", async () => {
  const home = mkdtempSync(join(tmpdir(), "el-plat-"));
  try {
    const opened = [];
    const fakeOpen = join(home, "fake-open.mjs");
    writeFileSync(fakeOpen, "#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(process.env.OPEN_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n", { mode: 0o755 });
    process.env.OPEN_LOG = join(home, "open.log");
    const mac = createMac({ paths: { home, workspace: join(home, "workspace") }, platform: "linux", opener: { bin: fakeOpen, args: (t) => [t] } });
    assert.equal(mac.canShell, false);
    const r = await mac.shell({ command: "echo hi" });
    assert.equal(r.code, -1); assert.equal(r.out, MAC_ONLY.shell);
    await assert.rejects(mac.type("x"), /only on macOS/);
    await assert.rejects(mac.applescript("beep"), /only on macOS/);
    assert.equal(await mac.frontmost(), null);
    await assert.rejects(mac.open({ app: "Safari" }), /only on macOS/);
    await assert.rejects(mac.open({ url: "file:///etc/passwd" }), /only http/);
    await assert.rejects(mac.open({ path: "../../etc" }), /outside the workspace/);
    await mac.files.write("a.txt", "hello");
    assert.deepEqual(await mac.open({ url: "https://everleaf-app.xyz/" }), { ok: true });
    await mac.open({ path: "a.txt" });
    const { readFileSync } = await import("node:fs");
    opened.push(...readFileSync(process.env.OPEN_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)[0]));
    assert.equal(opened[0], "https://everleaf-app.xyz/");
    assert.equal(opened[1], join(mac.workspace, "a.txt"));
    assert.equal((await mac.files.read("a.txt")).text, "hello");

    // The model is told: the shell is described as unavailable and `mac` as open-only.
    const { createTools } = await import("../src/agent/tools.js");
    const tools = createTools({ rpc: { has: () => false }, config: { get: () => ({}) }, act: () => null }, { mac, skills: {}, approvals: { request: async () => ({ ok: true }) } });
    const defs = tools.defs(false);
    assert.match(defs.find((d) => d.name === "shell").description, /^Not available on this computer/);
    assert.deepEqual(defs.find((d) => d.name === "mac").input_schema.properties.action.enum, ["open"]);
    const res = await tools.run("shell", { command: "ls" }, { via: "desktop" });
    assert.equal(res.isError, true);
    assert.match(res.text, /only on macOS/);
  } finally { rmSync(home, { recursive: true, force: true }); delete process.env.OPEN_LOG; }
});
