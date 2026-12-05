#!/usr/bin/env node
/**
 * A stand-in for /usr/bin/security in tests: a login Keychain kept as JSON in FAKE_KEYCHAIN_FILE.
 * Understands what keychain.js uses: find-generic-password -a -s [-w], delete-generic-password -a -s,
 * and `-i` with one add-generic-password [-U] -a -s -l "…" -w "…" line on stdin.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const FILE = process.env.FAKE_KEYCHAIN_FILE;
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {});
const save = (s) => writeFileSync(FILE, JSON.stringify(s));
const key = (a, s) => a + "\u0000" + s;
const flag = (args, f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

function words(line) {
  const out = []; let cur = "", q = false, any = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === "\\") { cur += line[++i]; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') { q = true; any = true; }
    else if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ""; any = false; }
    else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

function run(args) {
  const [cmd, ...rest] = args;
  const store = load();
  if (cmd === "find-generic-password") {
    const k = key(flag(rest, "-a"), flag(rest, "-s"));
    if (!(k in store)) { process.stderr.write("The specified item could not be found in the keychain.\n"); return 44; }
    if (rest.includes("-w")) process.stdout.write(store[k] + "\n");
    return 0;
  }
  if (cmd === "delete-generic-password") {
    const k = key(flag(rest, "-a"), flag(rest, "-s"));
    if (!(k in store)) return 44;
    delete store[k]; save(store); return 0;
  }
  if (cmd === "add-generic-password") {
    const k = key(flag(rest, "-a"), flag(rest, "-s"));
    if (k in store && !rest.includes("-U")) return 45; // duplicate item
    store[k] = flag(rest, "-w"); save(store); return 0;
  }
  return 2;
}

const argv = process.argv.slice(2);
if (argv[0] === "-i") {
  const input = readFileSync(0, "utf8").split("\n").filter(Boolean);
  let code = 0;
  for (const line of input) code = run(words(line)) || code;
  process.exit(code);
} else process.exit(run(argv));
