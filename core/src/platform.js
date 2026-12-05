/**
 * platform.js — the little that differs between macOS, Windows and Linux, in one place.
 *
 * Everleaf began on the Mac; Leafy now runs on all three. Code that needs an OS tool asks
 * `which()` for it rather than assuming a fixed path such as /usr/bin/…, and code that has no
 * equivalent on a platform says so in plain words instead of failing (see voice, agent/mac.js,
 * sys). Functions take `platform` / `env` so the tests can ask about another OS from this one.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";

export const PLATFORM = process.platform;
export const IS_MAC = PLATFORM === "darwin";
export const IS_WINDOWS = PLATFORM === "win32";
export const IS_LINUX = PLATFORM === "linux";

/** The OS as the owner reads it. */
export function osName(platform = PLATFORM) {
  return platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : platform;
}

/** Where package managers put tools that are not on a GUI app's PATH (a Mac app starts with a short PATH). */
function extraDirs(platform) {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  if (platform === "win32") return [];
  return ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/snap/bin"];
}

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/**
 * The full path of a command, or null. Looks on PATH and in the usual package-manager folders;
 * on Windows it also tries the PATHEXT extensions (.exe, .cmd, …).
 */
export function which(name, { platform = PLATFORM, env = process.env, exists = isFile } = {}) {
  if (!name) return null;
  const P = platform === "win32" ? path.win32 : path.posix;
  if (P.isAbsolute(name)) return exists(name) ? name : null;
  const sep = platform === "win32" ? ";" : ":";
  const dirs = [...String(env.PATH || env.Path || "").split(sep).filter(Boolean), ...extraDirs(platform)];
  const exts = platform === "win32" ? ["", ...String(env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean).map((e) => e.toLowerCase())] : [""];
  for (const d of [...new Set(dirs)]) {
    for (const e of exts) {
      const p = P.join(d, name + e);
      if (exists(p)) return p;
    }
  }
  return null;
}

/** Windows PowerShell (5.1 ships with every Windows 10/11). */
export function powershellPath(env = process.env) {
  const root = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  const p = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(p) ? p : "powershell.exe";
}

/** A PowerShell script as -EncodedCommand wants it (UTF-16LE, base64): nothing to quote, nothing secret in it. */
export function encodePowershell(script) {
  return Buffer.from(String(script), "utf16le").toString("base64");
}

/** The fixed arguments every PowerShell call gets: no profile, no prompts, the script encoded. */
export function powershellArgs(script) {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowershell(script)];
}

/** What the owner calls the secret store in a sentence: "the Keychain" on a Mac, "the secure store" elsewhere. */
export const KEYCHAIN = IS_MAC ? "Keychain" : "secure store";
