#!/usr/bin/env node
/**
 * A stand-in for libsecret's secret-tool in tests: a keyring kept as JSON in FAKE_SECRET_TOOL_FILE.
 * Understands store --label=… <attrs> (secret on stdin), lookup <attrs>, clear <attrs>.
 * FAKE_SECRET_TOOL_LOCKED=1 acts like a locked keyring (lookup finds nothing, store fails).
 * Every argv is appended to FAKE_SECRET_TOOL_LOG (secrets must never be in it).
 */
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";

const FILE = process.env.FAKE_SECRET_TOOL_FILE;
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {});
const save = (s) => writeFileSync(FILE, JSON.stringify(s));
const [cmd, ...rest] = process.argv.slice(2);
if (process.env.FAKE_SECRET_TOOL_LOG) appendFileSync(process.env.FAKE_SECRET_TOOL_LOG, JSON.stringify([cmd, ...rest]) + "\n");
const attrs = rest.filter((a) => !a.startsWith("--")).join("\u0000");
const locked = process.env.FAKE_SECRET_TOOL_LOCKED === "1";
const s = load();
if (cmd === "store") {
  if (locked) process.exit(1);
  s[attrs] = readFileSync(0, "utf8"); save(s); process.exit(0);
}
if (cmd === "lookup") {
  if (locked || !(attrs in s)) process.exit(1);
  process.stdout.write(s[attrs]); process.exit(0);
}
if (cmd === "clear") { delete s[attrs]; save(s); process.exit(0); }
process.exit(2);
