/**
 * voice/system.js — the computer's own voice and speaker, on each platform.
 *
 *   speaking   macOS `say` · Windows System.Speech (Windows PowerShell) · Linux espeak-ng / espeak
 *              (spd-say when it is the only one: it speaks directly and cannot write a clip)
 *   playback   macOS afplay · Windows SoundPlayer (PowerShell) · Linux paplay / aplay / ffplay
 *   listening  the Swift microphone helper (ears.js) is macOS only for now
 *
 * Text goes in on stdin everywhere, never on a command line. When a platform has none of these, the
 * caller gets a plain sentence saying what is missing instead of an error from a missing binary.
 * The config value for this voice stays "say" on every platform (shown as "System voice").
 */
import { spawn } from "node:child_process";
import { which, powershellPath, powershellArgs, osName } from "../platform.js";

export const LISTEN_ONLY_MAC = "Listening is only on macOS for now; Telegram voice notes and typed chat still work.";

/** Can this platform listen to the microphone (the Swift helper)? */
export const canListen = (platform = process.platform) => platform === "darwin";

/** How to get a missing piece, per platform. */
export function installHint(what, platform = process.platform) {
  const mac = platform === "darwin", win = platform === "win32";
  if (what === "whisper") return mac ? "brew install whisper-cpp" : win ? "download whisper.cpp for Windows and put whisper-cli.exe on PATH, or set its path in Voice settings" : "install whisper.cpp (whisper-cli) from your package manager or build it, or set its path in Voice settings";
  if (what === "ffmpeg") return mac ? "brew install ffmpeg" : win ? "winget install ffmpeg" : "install ffmpeg from your package manager";
  if (what === "tts") return mac ? "" : win ? "Windows voices come with Windows (Settings → Time & language → Speech)" : "install espeak-ng (or espeak) from your package manager";
  if (what === "player") return mac ? "" : win ? "" : "install pulseaudio-utils (paplay), alsa-utils (aplay) or ffmpeg (ffplay)";
  return "";
}

/** Which engine speaks here. → { id: "say" | "sapi" | "espeak-ng" | "espeak" | "spd-say" | null, bin, file: can it write a clip } */
export function ttsEngine({ platform = process.platform, find = which, env = process.env } = {}) {
  if (platform === "darwin") return { id: "say", bin: "/usr/bin/say", file: true };
  if (platform === "win32") return { id: "sapi", bin: powershellPath(env), file: true };
  for (const id of ["espeak-ng", "espeak"]) { const bin = find(id); if (bin) return { id, bin, file: true }; }
  const spd = find("spd-say");
  if (spd) return { id: "spd-say", bin: spd, file: false };
  return { id: null, bin: null, file: false };
}

/** The engine as the owner reads it. */
export function ttsEngineLabel(engine, platform = process.platform) {
  if (!engine?.id) return `no system voice (${installHint("tts", platform)})`;
  return engine.id === "say" ? "System voice" : engine.id === "sapi" ? "System voice (Windows)" : `System voice (${engine.id})`;
}

const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/** The Windows speech script: text arrives as base64 UTF-8 on stdin; the WAV path and voice are not secret. */
export function sapiScript({ out, voice = "", rate = 0 }) {
  const v = String(voice || "").replace(/[^\w .()-]/g, "").slice(0, 80);
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    `$s.Rate = ${Math.max(-10, Math.min(10, Math.round(rate)))}`,
    v ? `try { $s.SelectVoice(${psq(v)}) } catch { }` : "",
    `$s.SetOutputToWaveFile(${psq(out)})`,
    "$s.Speak($t)",
    "$s.Dispose()",
  ].filter(Boolean).join("\n");
}

/** One process, input on stdin. Resolves on exit 0, rejects with the tail of stderr otherwise. */
export function runInput(cmd, args, { input, timeoutMs = 30_000, spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawnFn(cmd, args, { stdio: [input == null ? "ignore" : "pipe", "ignore", "pipe"], windowsHide: true }); }
    catch (e) { return reject(e); }
    let err = "";
    const name = String(cmd).split(/[\\/]/).pop();
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* */ } reject(new Error(`${name} timed out`)); }, timeoutMs);
    child.stderr?.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${name} exited ${code}: ${err.trim().split("\n").slice(-1)[0]?.slice(0, 200) || ""}`)); });
    if (input != null) { child.stdin.on("error", () => {}); child.stdin.end(input); }
  });
}

/**
 * Speak `text` into a WAV file with the system voice of Windows or Linux (macOS uses `say` in tts.js).
 * `wpm` words per minute. Throws a plain sentence when this computer has no voice that writes files.
 */
export async function systemSpeakToWav(text, out, { voice = "", wpm = 190, engine = ttsEngine(), platform = process.platform, run = runInput } = {}) {
  if (engine.id === "sapi") {
    // System.Speech rate runs -10..10 with 0 about 180 words a minute.
    await run(engine.bin, powershellArgs(sapiScript({ out, voice, rate: (wpm - 180) / 20 })), { input: Buffer.from(String(text), "utf8").toString("base64"), timeoutMs: 60_000 });
    return out;
  }
  if (engine.id === "espeak-ng" || engine.id === "espeak") {
    const v = String(voice || "").replace(/[^\w+-]/g, "").slice(0, 40);
    await run(engine.bin, ["-w", out, "-s", String(Math.round(Math.max(80, Math.min(450, wpm)))), ...(v ? ["-v", v] : []), "--stdin"], { input: String(text) });
    return out;
  }
  if (engine.id === "spd-say") throw new Error("spd-say speaks only out loud, it cannot make a clip; " + installHint("tts", platform));
  throw new Error(`${osName(platform)} has no system voice here: ${installHint("tts", platform)}`);
}

/** Which command plays a WAV file here. → { id, bin, args(file) } | null */
export function playerCommand({ platform = process.platform, find = which, env = process.env } = {}) {
  if (platform === "darwin") return { id: "afplay", bin: "/usr/bin/afplay", args: (f) => [f] };
  if (platform === "win32") return { id: "soundplayer", bin: powershellPath(env), args: (f) => powershellArgs(`(New-Object System.Media.SoundPlayer ${psq(f)}).PlaySync()`) };
  const pa = find("paplay"); if (pa) return { id: "paplay", bin: pa, args: (f) => [f] };
  const al = find("aplay"); if (al) return { id: "aplay", bin: al, args: (f) => ["-q", f] };
  const ff = find("ffplay"); if (ff) return { id: "ffplay", bin: ff, args: (f) => ["-nodisp", "-autoexit", "-loglevel", "quiet", f] };
  return null;
}

/**
 * Plays clips one after another with the platform's player, for when the microphone helper is not
 * running (always, off macOS). With spd-say as the only voice it also speaks sentences directly.
 * → null when this computer has no way to play sound.
 */
export function createSystemPlayer(onEnd, { platform = process.platform, find = which, env = process.env, spawnFn = spawn, engine = ttsEngine({ platform, find, env }) } = {}) {
  const cmd = playerCommand({ platform, find, env });
  const direct = engine?.id === "spd-say" ? engine : null;
  if (!cmd && !direct) return null;
  let queue = [], current = null;
  const next = () => {
    if (current || !queue.length) return;
    const job = queue.shift();
    let child;
    try {
      child = job.text != null
        ? spawnFn(direct.bin, ["-w", "-e"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true })
        : spawnFn(cmd.bin, cmd.args(job.file), { stdio: "ignore", windowsHide: true });
    } catch { onEnd(job.id); return next(); }
    current = { ...job, child };
    const done = () => { if (current?.child !== child) return; current = null; onEnd(job.id); next(); };
    child.on("close", done); child.on("error", done);
    if (job.text != null) { child.stdin.on("error", () => {}); child.stdin.end(job.text); }
  };
  return {
    id: cmd?.id || direct.id,
    play(id, file) { if (!cmd) { onEnd(id); return; } queue.push({ id, file }); next(); },
    ...(direct ? { speak(id, text) { queue.push({ id, text: String(text) }); next(); } } : {}),
    stop() { queue = []; const c = current; current = null; try { c?.child.kill("SIGKILL"); } catch {} },
    // Windows has no SIGSTOP: there a clip cannot be paused, only stopped.
    pause() { if (platform !== "win32") try { current?.child.kill("SIGSTOP"); } catch {} },
    resume() { if (platform !== "win32") try { current?.child.kill("SIGCONT"); } catch {} },
  };
}
