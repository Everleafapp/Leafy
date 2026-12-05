/**
 * sys/ports.js — which TCP/UDP sockets this process listens on (the answer should always be none).
 *
 *   macOS    lsof -nP -a -p <pid> -i                       (as Everleaf for Mac always did)
 *   Linux    /proc/net/{tcp,tcp6,udp,udp6} matched against /proc/self/fd; lsof or ss when /proc is not there
 *   Windows  netstat -ano, the rows owned by this pid
 *
 * → { ports: ["*:5000 (LISTEN)", …], checked: true } or { ports: [], checked: false, why } when there
 * was no way to look. Everything an OS call needs is injectable so the tests can play each platform.
 */
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { which } from "../platform.js";

const sh = (cmd, args) => new Promise((r) => execFile(cmd, args, { timeout: 6000, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => r(err ? null : String(out))));

/** lsof's -i listing → the LISTEN / bound-UDP rows as "addr:port (STATE)". */
export function parseLsof(out) {
  return String(out || "").split("\n").slice(1).filter((l) => /\(LISTEN\)/.test(l) || /UDP \*:/.test(l)).map((l) => l.trim().split(/\s+/).slice(-2).join(" "));
}

/** `netstat -ano` → this pid's listening TCP and bound UDP rows. */
export function parseNetstat(out, pid) {
  const rows = [];
  for (const line of String(out || "").split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f[0] === "TCP" && f.length >= 5 && f[3] === "LISTENING" && f[4] === String(pid)) rows.push(`${f[1]} (LISTEN)`);
    else if (f[0] === "UDP" && f.length >= 4 && f.at(-1) === String(pid)) rows.push(`UDP ${f[1]}`);
  }
  return rows;
}

const hexAddr = (h) => {
  const [ip, port] = h.split(":");
  const p = parseInt(port, 16);
  if (ip.length === 8) return `${[3, 2, 1, 0].map((i) => parseInt(ip.slice(i * 2, i * 2 + 2), 16)).join(".")}:${p}`;
  return `[${/^0+$/.test(ip) ? "::" : ip.toLowerCase()}]:${p}`;
};

/** /proc/net tables + the socket inodes of our own fds → listening TCP and bound UDP rows. */
export function parseProcNet(tables, inodes) {
  const rows = [];
  for (const [kind, text] of Object.entries(tables)) {
    for (const line of String(text || "").split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || !inodes.has(f[9])) continue;
      if (kind.startsWith("tcp") && f[3] === "0A") rows.push(`${hexAddr(f[1])} (LISTEN)`);
      if (kind.startsWith("udp")) rows.push(`UDP ${hexAddr(f[1])}`);
    }
  }
  return rows;
}

export async function openPorts({
  platform = process.platform, pid = process.pid, run = sh, find = which,
  readFile = (p) => readFileSync(p, "utf8"), readdir = readdirSync, readlink = readlinkSync,
} = {}) {
  if (platform === "darwin") {
    const out = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-i"]);
    // lsof exits 1 when the process has no network files at all: that is the good answer.
    return { ports: parseLsof(out || ""), checked: true };
  }
  if (platform === "win32") {
    const out = await run("netstat", ["-ano"]);
    if (out === null) return { ports: [], checked: false, why: "netstat did not answer" };
    return { ports: parseNetstat(out, pid), checked: true };
  }
  // Linux and other Unix: /proc is exact and needs no tool.
  try {
    const inodes = new Set();
    for (const fd of readdir("/proc/self/fd")) {
      try { const m = /^socket:\[(\d+)\]$/.exec(readlink(`/proc/self/fd/${fd}`)); if (m) inodes.add(m[1]); } catch { /* closed meanwhile */ }
    }
    const tables = {};
    for (const t of ["tcp", "tcp6", "udp", "udp6"]) { try { tables[t] = readFile(`/proc/net/${t}`); } catch { /* no IPv6 */ } }
    if (Object.keys(tables).length) return { ports: parseProcNet(tables, inodes), checked: true };
  } catch { /* no /proc */ }
  const lsof = find("lsof");
  if (lsof) return { ports: parseLsof((await run(lsof, ["-nP", "-a", "-p", String(pid), "-i"])) || ""), checked: true };
  const ss = find("ss");
  if (ss) {
    const out = await run(ss, ["-H", "-l", "-n", "-t", "-u", "-p"]);
    if (out !== null) return { ports: out.split("\n").filter((l) => l.includes(`pid=${pid},`)).map((l) => { const f = l.trim().split(/\s+/); return `${f[4]} (${f[0] === "udp" ? "UDP" : "LISTEN"})`; }), checked: true };
  }
  return { ports: [], checked: false, why: "no way to list sockets here (no /proc, lsof or ss)" };
}
