// Funded agent accounts: the client (shapes, cache, stale copies), the watch against a tier's limits, and the
// funded.* calls on a daemon. The site is a local fake answering lib/terminal/src/funded.ts shapes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFundedClient, cleanRow, cleanTier } from "../src/funded/client.js";
import { watchOf } from "../src/funded/watch.js";

const home = mkdtempSync(join(tmpdir(), "leafy-funded-"));
process.env.LEAFY_HOME = home;
process.env.LEAFY_KEYCHAIN = "memory";
const { startDaemon } = await import("../src/daemon.js");
const { connect } = await import("../src/client.js");

const DAY = 86_400_000;
const TIER = { id: "sol-starter", name: "Starter", chain: "sol", modes: ["paper", "own"], accountSize: 10_000, minOwnBalance: 0.5, targetPct: 8, maxDrawdownPct: 5, dailyLossPct: 3, minTrades: 20, minDays: 7, maxDays: 30, minLiquidityUsd: 25_000, minCoinAgeHours: 24, fundedSizeUsd: 25_000, active: true };
const ROOT = "0x" + "ab".repeat(32);
const row = (o = {}) => ({ id: "c0ffee-1111", publicName: "fern-bot", tierName: "Starter", chain: "sol", mode: "paper", status: "active", wallet: null, pnlPct: 3.2, maxDrawdownPct: 1.4, worstDayPct: 0.9, trades: 12, days: 4, startedAt: Date.now() - 4 * DAY, endedAt: null, tradesRoot: ROOT, ...o });

function fakeSite() {
  const site = { mode: "ok", hits: [], rows: [row(), row({ id: "c0ffee-2222", publicName: "late-bloomer", pnlPct: -2, maxDrawdownPct: 4.4, worstDayPct: 2.9 })] };
  const server = createServer((req, res) => {
    site.hits.push(req.url);
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (site.mode === "down") return send(500, { error: { code: "E_UPSTREAM", message: "down for a moment" } });
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/api/funded/config") return send(200, { live: false, phase: 1, tiers: [TIER, { id: "BAD ID", name: "x" }], stake: { leafLaunched: false, token: null, twapDays: 7 }, attester: null, attestChain: "elysium", contracts: {}, eligibility: { allowed: true, country: "PT", reason: null } });
    if (u.pathname === "/api/funded/leaderboard") return send(200, { rows: [...site.rows, { nope: true }], ts: Date.now() });
    send(404, { error: { code: "E_NOT_FOUND", message: "no such route" } });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ site, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((c) => server.close(c)) })));
}

let s, d, cli;
before(async () => {
  s = await fakeSite();
  d = await startDaemon({ quiet: true, modules: ["sys", "market", "funded"] });
  cli = await connect({ client: "cli" });
  await cli.call("sys.config.set", { ns: "market", patch: { baseUrl: s.url } });
});
after(async () => { cli?.close(); await d?.stop(); await s?.close(); rmSync(home, { recursive: true, force: true }); });

test("rows and tiers are copied field by field; junk is dropped", () => {
  assert.equal(cleanTier({ id: "BAD ID" }), null);
  assert.equal(cleanRow({ nope: true }), null);
  const r = cleanRow({ ...row(), maxDrawdownPct: -1.5, publicName: "a\u0000b", tradesRoot: "nope", extra: "x" });
  assert.equal(r.maxDrawdownPct, 1.5);
  assert.equal(r.publicName, "ab");
  assert.equal(r.tradesRoot, "");
  assert.equal("extra" in r, false);
});

test("the client caches, and serves an older copy marked stale while the site is down", async () => {
  const c = createFundedClient({ baseUrl: () => s.url });
  const a = await c.config();
  assert.equal(a.tiers.length, 1);
  assert.equal(a.stale, false);
  const hits = s.site.hits.length;
  await c.config();
  assert.equal(s.site.hits.length, hits, "second read comes from the cache");
  s.site.mode = "down";
  try {
    const b = await c.config({ fresh: true });
    assert.equal(b.stale, true);
    assert.match(c.status().error, /down for a moment/);
    await assert.rejects(() => c.board({ fresh: true }), { code: "E_UPSTREAM" });
  } finally { s.site.mode = "ok"; }
  assert.throws(() => c.board({ tier: "../x" }), { code: "E_BAD" });
});

test("a challenge against its tier's limits", () => {
  const ok = watchOf(row(), TIER);
  assert.equal(ok.tone, "ok");
  assert.equal(ok.room.drawdownPct, 3.6);
  assert.equal(ok.room.dailyPct, 2.1);
  assert.equal(ok.progress.targetPct, 40);
  assert.equal(ok.progress.trades, 60);
  assert.match(ok.verdict, /On track: 4\.8 points to the target/);
  assert.ok(ok.daysLeft >= 25 && ok.daysLeft <= 26);
  const near = watchOf(row({ maxDrawdownPct: 4.4 }), TIER);
  assert.equal(near.tone, "caution");
  assert.match(near.verdict, /0\.6 points from the drawdown limit/);
  assert.equal(watchOf(row({ worstDayPct: 3 }), TIER).tone, "breach");
  assert.match(watchOf(row({ pnlPct: 9, trades: 15 }), TIER).verdict, /Target reached; needs 5 more trades and 3 more days/);
  assert.equal(watchOf(row({ status: "passed" }), TIER).verdict, "Passed");
  assert.equal(watchOf(row(), null).room.drawdownPct, null);
});

test("funded.* on the daemon: status, config, board, follow and watch", async () => {
  const st0 = await cli.call("funded.status");
  assert.equal(st0.url, s.url);
  assert.equal(st0.from, "setting");
  assert.equal(st0.account.linked, false);
  assert.equal(st0.follow, null);
  assert.equal(await cli.call("funded.watch"), null);
  const conf = await cli.call("funded.config");
  assert.equal(conf.tiers[0].name, "Starter");
  const board = await cli.call("funded.board");
  assert.equal(board.rows.length, 2);
  await assert.rejects(() => cli.call("funded.follow", { id: "not ok!" }), { code: "E_BAD_REQUEST" });
  const st1 = await cli.call("funded.follow", { id: "c0ffee-2222" });
  assert.equal(st1.follow, "c0ffee-2222");
  assert.equal(st1.connected, true);
  const w = await cli.call("funded.watch", { refresh: true });
  assert.equal(w.row.publicName, "late-bloomer");
  assert.equal(w.tone, "caution");
  assert.equal((await cli.call("funded.follow", { id: null })).follow, null);
});
