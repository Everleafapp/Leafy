#!/usr/bin/env node
/**
 * A stand-in for Windows PowerShell in tests: understands only the DPAPI scripts secrets/windows.js
 * sends (-EncodedCommand, bytes as base64 on stdin, base64 out). "Sealing" is a reversible scramble
 * bound to the entropy string, so a test can tell sealed bytes from the secret and a file opened under
 * the wrong name fails, like DPAPI. Every argv is appended to FAKE_PS_LOG (secrets must never be in it).
 */
import { readFileSync, appendFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (process.env.FAKE_PS_LOG) appendFileSync(process.env.FAKE_PS_LOG, JSON.stringify(argv) + "\n");
if (process.env.FAKE_PS_BROKEN) process.exit(1);
const i = argv.indexOf("-EncodedCommand");
if (i < 0) process.exit(2);
const script = Buffer.from(argv[i + 1], "base64").toString("utf16le");
const entropy = /GetBytes\('([^']+)'\)/.exec(script)?.[1];
const op = /::Protect\(/.test(script) ? "protect" : /::Unprotect\(/.test(script) ? "unprotect" : null;
if (!entropy || !op || !/CurrentUser/.test(script)) process.exit(3);
const input = Buffer.from(readFileSync(0, "utf8").trim(), "base64");
const scramble = (b) => Buffer.from(b.map((x, k) => x ^ (0x5a + k) % 256));
const head = Buffer.from("FAKEDPAPI:" + entropy + ":");
if (op === "protect") process.stdout.write(Buffer.concat([head, scramble(input)]).toString("base64"));
else {
  if (!input.subarray(0, head.length).equals(head)) { process.stderr.write("Key not valid for use in specified state.\n"); process.exit(1); }
  process.stdout.write(scramble(input.subarray(head.length)).toString("base64"));
}
