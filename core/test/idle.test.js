// No idle calls: a daemon with the trading, market, intel, funded, vault, Leaf Vault and launch
// modules loaded, but no strategy running, nothing watched and no screen open, makes no network
// request and opens no socket. The secure store is the in-memory one (no Keychain).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "leafy-idle-"));
process.env.LEAFY_HOME = home;
process.env.LEAFY_KEYCHAIN = "memory";

const realFetch = globalThis.fetch, RealWS = globalThis.WebSocket;
const fetched = [], sockets = [];
let d;

before(async () => {
  globalThis.fetch = async (url) => { fetched.push(String(url)); return { ok: false, status: 503, json: async () => ({}), text: async () => "" }; };
  globalThis.WebSocket = class { constructor(url) { sockets.push(String(url)); } send() {} close() {} };
  const { startDaemon } = await import("../src/daemon.js");
  d = await startDaemon({ quiet: true, modules: ["sys", "memory", "intel", "engine", "market", "funded", "vault", "leaf", "cook"] });
});
after(async () => {
  await d?.stop();
  globalThis.fetch = realFetch; globalThis.WebSocket = RealWS;
  rmSync(home, { recursive: true, force: true });
});

test("an idle agent makes no RPC or other network calls and opens no sockets", async () => {
  await new Promise((r) => setTimeout(r, 4000)); // past every boot-time timer (the KOL list used to be fetched at 1.5 s, funded at 3 s)
  assert.deepEqual(fetched.map((u) => { try { return new URL(u).host; } catch { return u; } }), [], "no requests");
  assert.deepEqual(sockets, [], "no sockets");
  assert.equal(d.ctx.services.engine.active(), false);
});
