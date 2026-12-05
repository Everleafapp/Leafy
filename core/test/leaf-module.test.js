/**
 * The leaf module end to end, with a fake chain and a fake relay (no network):
 *   - flag off (this release): a vault can be made and shown, spending is refused, nothing is relayed;
 *   - flag on (a fork rehearsal, LEAF_VAULT_LIVE=1 in a child process): a batch is signed with one
 *     leaf, the relayed body verifies the way LeafVault.sol verifies it, leaves are never reused, a
 *     restore skips 32 leaves past the on-chain counter, and the trader's executor uses one leaf a trade.
 *   - who may do what: the phrase only on the Mac, never from the agent, a phone or Telegram.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src");

/** A harness script shared by both runs: builds a fake ctx, a fake EVM node and a fake relay. */
function harness(dir) {
  const file = join(dir, "harness.mjs");
  writeFileSync(file, `
    process.env.LEAFY_KEYCHAIN = "memory";
    const { openDb } = await import(${JSON.stringify(join(src, "db.js"))});
    const { createConfig } = await import(${JSON.stringify(join(src, "config.js"))});
    const { createBus, RpcError } = await import(${JSON.stringify(join(src, "rpc.js"))});
    const keys = await import(${JSON.stringify(join(src, "keychain.js"))});
    const W = await import(${JSON.stringify(join(src, "leaf", "wots.js"))});
    const D = await import(${JSON.stringify(join(src, "leaf", "digest.js"))});
    const { SEL, decUintArray } = await import(${JSON.stringify(join(src, "leaf", "abi.js"))});
    const leafMod = await import(${JSON.stringify(join(src, "leaf", "index.js"))});

    const FACTORY = "0x00000000000000000000000000000000000fac70";
    const VAULT = "0x0000000000000000000000000000000000c0ffee";
    const ROUTER = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
    const TOKEN = "0x0000000000000000000000000000000000000c01";
    const fresh = () => ({ deployed: false, epoch: 0, nextLeaf: 0, nextReserved: 4080, root: null, tokenBal: 0n, native: 10n ** 18n });
    const states = { bsc: fresh(), elysium: fresh() };
    const chainState = states.bsc;
    const word = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
    const relayed = [];
    const fakeRpcFor = (chainState) => ({ call: async (method, params) => {
      if (method === "eth_getCode") return chainState.deployed ? "0x6000" : "0x";
      if (method === "eth_gasPrice") return "0x3b9aca00";
      if (method === "eth_getBalance") return "0x" + chainState.native.toString(16);
      if (method === "eth_getTransactionReceipt") return { status: "0x1" };
      if (method !== "eth_call") throw new Error("unexpected " + method);
      const { to, data } = params[0];
      const sel = data.slice(0, 10);
      if (to.toLowerCase() === FACTORY.toLowerCase() && sel === SEL.predict) return word(BigInt(VAULT));
      if (sel === SEL.epoch) return word(chainState.epoch);
      if (sel === SEL.nextLeaf) return word(chainState.nextLeaf);
      if (sel === SEL.nextReserved) return word(chainState.nextReserved);
      if (sel === SEL.root) return chainState.root || word(0);
      if (sel === SEL.guardianRoot) return word(0);
      if (sel === SEL.getAmountsOut) return "0x" + [0x20, 2, 10n ** 17n, 5000n * 10n ** 18n].map((v) => BigInt(v).toString(16).padStart(64, "0")).join("");
      if (sel === SEL.balanceOf) return word(chainState.tokenBal);
      throw new Error("unexpected call " + sel);
    } });
    const rpcs = { bsc: fakeRpcFor(states.bsc), elysium: fakeRpcFor(states.elysium) };
    const fakeFetch = async (url, init = {}) => {
      const u = new URL(url);
      const json = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });
      if (u.pathname === "/api/vault/config") return json({ chains: { elysium: { factory: FACTORY, relayer: null, status: "live" }, bsc: { factory: FACTORY, relayer: null, status: "live" } } });
      if (u.pathname.startsWith("/api/scan/")) return json({ chain: "bsc", address: u.pathname.split("/").pop(), kind: "eoa", exposure: "exposed", reason: "It has sent.", valueUsd: 812, holdings: [{ symbol: "BNB", amount: 1.2, usd: 812 }], checkedAt: 1 });
      if (u.pathname.startsWith("/api/relay/")) {
        const body = JSON.parse(init.body);
        const chain = u.pathname.split("/").pop();
        relayed.push({ chain, body });
        const chainState = states[chain];
        chainState.deployed = true;
        if (body.deployRoot) chainState.root = body.deployRoot;
        const sr = body.calls.find((c) => c.data.startsWith(SEL.setRoot));
        if (sr) { chainState.epoch += 1; chainState.nextLeaf = 0; chainState.nextReserved = 4080; chainState.root = "0x" + sr.data.slice(10); }
        else if (body.leafIndex >= 4080) chainState.nextReserved = body.leafIndex + 1;
        else chainState.nextLeaf = body.leafIndex + 1;
        if (body.calls.some((c) => c.data.startsWith(SEL.swapEthIn))) chainState.tokenBal += 4900n * 10n ** 18n;
        return json({ txHash: "0x" + String(relayed.length).padStart(64, "0") });
      }
      return json({ error: { message: "no" } }, 404);
    };

    const db = openDb(process.env.DB);
    const bus = createBus();
    const config = createConfig(db, bus);
    config.define("app", { mode: "paper" });
    const handlers = new Map();
    const logs = [];
    const log = Object.assign((...a) => logs.push(a.join(" ")), { warn: (...a) => logs.push(a.join(" ")), error: (...a) => logs.push(a.join(" ")) });
    log.child = () => log;
    const ctx = { version: "test", db, bus, config, keys, log, RpcError, services: {}, rpc: { handle: (m, fn) => handlers.set(m, fn) } };
    const life = await leafMod.register(ctx, { fetch: fakeFetch, rpcFor: (c) => rpcs[c], threads: 8 });
    const call = (m, p = {}, client = "desktop", extra = {}) => handlers.get(m)(p, { client, ...extra });
    globalThis.H = { ctx, call, chainState, relayed, logs, W, D, SEL, decUintArray, VAULT, TOKEN, ROUTER, keys };
    await import(process.env.SCRIPT);
  `);
  return file;
}

function run(dir, script, env = {}) {
  const s = join(dir, "script-" + Math.random().toString(36).slice(2) + ".mjs");
  writeFileSync(s, script);
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", harness(dir)], { env: { ...process.env, DB: join(dir, "t.db"), SCRIPT: s, LEAFY_HOME: dir, ...env }, encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0) throw new Error("child failed:\n" + r.stdout + "\n" + r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("flag off (this release): a vault is made and shown as coming soon; nothing can be spent or relayed", () => {
  const dir = mkdtempSync(join(tmpdir(), "el-mod-"));
  try {
    const out = run(dir, `
      const { call, relayed, logs, keys } = H;
      const made = await call("leaf.create");
      const st = await call("leaf.status");
      let spend = null; try { await H.ctx.services.leaf.execute("bsc", [{ to: H.TOKEN, value: "0", data: "0x" }]); } catch (e) { spend = e.code; }
      let move = null; try { await call("leaf.move.start", { chain: "bsc" }); } catch (e) { move = e.code; }
      const grove = await call("leaf.grove", { chain: "bsc" });
      const phrase = await keys.getSecret("leaf_seed");
      console.log(JSON.stringify({ created: made.created, made: made.made, live: st.live, notice: st.notice, vault: st.vaults.bsc, spend, move, relayed: relayed.length, groveLeft: grove.vault.leavesLeft, phraseInLogs: logs.some((l) => l.includes(phrase.split(" ").slice(0, 3).join(" "))) }));
    `);
    assert.equal(out.created, true);
    assert.deepEqual(out.made.sort(), ["bsc", "elysium"], "the vault's address is predicted on every chain with a factory");
    assert.equal(out.live, false);
    assert.match(out.notice, /Coming soon\. Beta, unaudited, deposit limits apply\./);
    assert.equal(out.vault.address, "0x0000000000000000000000000000000000c0ffee");
    assert.equal(out.vault.deployed, false);
    assert.equal(out.vault.leavesLeft, 4080);
    assert.equal(out.spend, "E_NOT_LIVE");
    assert.equal(out.move, "E_NOT_LIVE");
    assert.equal(out.relayed, 0, "nothing was ever sent to a relayer");
    assert.equal(out.groveLeft, 4080);
    assert.equal(out.phraseInLogs, false, "the phrase is never logged");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("who may do what: the phrase only on the Mac; the agent, a phone and Telegram cannot make, show or restore it", () => {
  const dir = mkdtempSync(join(tmpdir(), "el-mod-"));
  try {
    const out = run(dir, `
      const { call } = H;
      const codes = {};
      for (const client of ["agent", "remote", "telegram", "voice"]) {
        for (const m of ["leaf.create", "leaf.phrase.reveal", "leaf.restore", "leaf.settings.set", "leaf.regrow"]) {
          try { await call(m, { confirm: "SHOW LEAF WORDS", words: "x", patch: { tradeFromVault: true } }, client); codes[client + " " + m] = "allowed"; } catch (e) { codes[client + " " + m] = e.code; }
        }
      }
      await call("leaf.create");
      let noConfirm = null; try { await call("leaf.phrase.reveal", {}); } catch (e) { noConfirm = e.code; }
      const shown = await call("leaf.phrase.reveal", { confirm: "SHOW LEAF WORDS" });
      const bad = await call("leaf.phrase.confirm", { words: { 1: "zzz", 2: "zzz", 3: "zzz" } });
      const good = await call("leaf.phrase.confirm", { words: { 1: shown.words[0], 12: shown.words[11], 24: shown.words[23] } });
      let badScan = null; try { await call("leaf.scan", { chain: "bsc", address: "0x12;rm -rf" }); } catch (e) { badScan = e.code; }
      const scan = await call("leaf.scan", { chain: "bsc", address: "0x1111111111111111111111111111111111111111" });
      let badPatch = null; try { await call("leaf.settings.set", { patch: { evil: 1 } }); } catch (e) { badPatch = e.code; }
      console.log(JSON.stringify({ codes, noConfirm, words: shown.words.length, bad: bad.ok, good: good.ok, backedUp: (await call("leaf.status")).backedUp, badScan, exposure: scan.exposure, badPatch }));
    `);
    for (const [k, v] of Object.entries(out.codes)) assert.equal(v, "E_FORBIDDEN", k);
    assert.equal(out.noConfirm, "E_FORBIDDEN");
    assert.equal(out.words, 24);
    assert.equal(out.bad, false);
    assert.equal(out.good, true);
    assert.equal(out.backedUp, true);
    assert.equal(out.badScan, "E_BAD_REQUEST");
    assert.equal(out.exposure, "exposed");
    assert.equal(out.badPatch, "E_BAD_REQUEST");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("flag on (fork rehearsal): one leaf per batch, the relayed body verifies like the contract, restore skips 32, trades use one leaf each, regrow at 64 left", () => {
  const dir = mkdtempSync(join(tmpdir(), "el-mod-"));
  try {
    const out = run(dir, `
      const { call, relayed, chainState, W, D, SEL, ctx } = H;
      await call("leaf.create");
      const leaf = ctx.services.leaf;
      const verify = (r) => {
        const b = r.body;
        const sig = Array.from({ length: 67 }, (_, i) => W.fromHex("0x" + b.sig.slice(2 + i * 64, 66 + i * 64), 32));
        const epoch = b.calls.some((c) => c.data.startsWith(SEL.setRoot)) ? chainState.epoch - 1 : chainState.epoch;
        const digest = D.execDigest({ chainId: r.chain === "bsc" ? 56 : 99901, vault: b.vault, epoch, leafIndex: b.leafIndex, calls: b.calls, maxRelayFee: b.maxRelayFee, deadline: b.deadline });
        const lf = W.leafFromSig(sig, W.fromHex(b.salt || H.salt, 32), 0, epoch, b.leafIndex, digest);
        return W.toHex(W.rootFromPath(lf, b.leafIndex, b.authPath.map((x) => W.fromHex(x, 32)), W.fromHex(b.salt || H.salt, 32), 0, epoch));
      };
      const r1 = await leaf.execute("bsc", [{ to: "0x2222222222222222222222222222222222222222", value: "1000", data: "0x" }]);
      H.salt = relayed[0].body.salt; const root0 = relayed[0].body.deployRoot;
      const ok1 = verify(relayed[0]) === root0;
      const r2 = await leaf.execute("bsc", [{ to: "0x2222222222222222222222222222222222222222", value: "1", data: "0x" }]);
      const deployOnce = !("deployRoot" in relayed[1].body);
      // Another chain, same phrase: the same tree, so the next leaf continues there too (no reuse across chains).
      const r3 = await leaf.execute("elysium", [{ to: "0x2222222222222222222222222222222222222222", value: "1", data: "0x" }]);
      // The trader's executor: a buy and a sell, one leaf each.
      ctx.config.set("leaf", { tradeFromVault: true });
      const trades = leaf.tradesFor("bsc");
      const ex = leaf.executor("bsc");
      const buy = await ex.buy(H.TOKEN, 0.1, { buySlippagePct: 10 });
      const sell = await ex.sell(H.TOKEN, 50, { sellSlippagePct: 10 });
      const sellCalls = relayed[relayed.length - 1].body.calls.length;
      // Near the end of the tree: a regrow from a reserved leaf, then the counters start again on the new tree.
      chainState.nextLeaf = 4020;
      const before = relayed.length;
      const r4 = await leaf.execute("bsc", [{ to: "0x2222222222222222222222222222222222222222", value: "1", data: "0x" }]);
      for (let i = 0; i < 200 && relayed.length < before + 2; i++) await new Promise((r) => setTimeout(r, 100));
      const regrow = relayed[before + 1]?.body;
      const verifyRegrow = regrow ? verify(relayed[before + 1]) : null;
      const st = await call("leaf.status", { chain: "bsc", refresh: true });
      const grove = await call("leaf.grove", { chain: "bsc" });
      console.log(JSON.stringify({ ok1, leaves: [r1.leaf, r2.leaf, r3.leaf, buy.leaf, sell.leaf, r4.leaf], deployOnce, buyTokens: buy.tokens, sellOk: sell.ok, sellCalls, trades,
        regrowLeaf: regrow?.leafIndex, regrowRootMatches: verifyRegrow === root0, epoch: st.vaults.bsc.epoch, left: st.vaults.bsc.leavesLeft, regrows: st.vaults.bsc.regrows.length, groveSpent: grove.spent.length,
        fee: relayed[0].body.maxRelayFee, sigLen: relayed[0].body.sig.length, pathLen: relayed[0].body.authPath.length }));
    `, { LEAF_VAULT_LIVE: "1" });
    assert.equal(out.ok1, true, "the signature and path recover the vault's root, as LeafVault.sol checks");
    assert.deepEqual(out.leaves, [0, 1, 2, 3, 4, 4020], "every batch a new leaf; the second chain continues the same tree; the on-chain counter wins when ahead");
    assert.equal(out.deployOnce, true, "only the first spend deploys the vault");
    assert.equal(out.trades, true);
    assert.equal(out.buyTokens, 4900);
    assert.equal(out.sellOk, true);
    assert.equal(out.sellCalls, 2, "approve + swap in one batch: one leaf");
    assert.equal(out.regrowLeaf, 4080, "the regrow signs with the first reserved leaf");
    assert.equal(out.regrowRootMatches, true, "the regrow is signed under the old tree's root");
    assert.equal(out.epoch, 1, "the tree regrew");
    assert.equal(out.left, 4080);
    assert.equal(out.regrows, 1);
    assert.equal(out.sigLen, 2 + 67 * 64);
    assert.equal(out.pathLen, 12);
    assert.equal(out.fee, String((1_000_000_000n * 650_000n * 3n) / 2n), "the relay fee cap is the gas cost estimate, no markup");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("restore: the on-chain counter plus a gap of 32, so a leaf signed but never sent is never used again", () => {
  const dir = mkdtempSync(join(tmpdir(), "el-mod-"));
  try {
    const out = run(dir, `
      const { call, chainState, ctx, keys } = H;
      await call("leaf.create");
      const words = (await call("leaf.phrase.reveal", { confirm: "SHOW LEAF WORDS" })).words.join(" ");
      // A new Mac: no phrase, no ledger. The vault had used 100 leaves on-chain.
      await keys.deleteSecret("leaf_seed");
      await keys.deleteSecret("leaf_ledger");
      ctx.db.exec("DELETE FROM leaf_ledger; DELETE FROM leaf_floor; DELETE FROM leaf_meta; DELETE FROM leaf_vaults");
      chainState.deployed = true; chainState.nextLeaf = 100;
      let bad = null; try { await call("leaf.restore", { words: "abandon ".repeat(11) + "about" }); } catch (e) { bad = e.code; }
      const r = await call("leaf.restore", { words });
      let again = null; try { await call("leaf.restore", { words }); } catch (e) { again = e.code; }
      const st = await call("leaf.status", { chain: "bsc" });
      console.log(JSON.stringify({ bad, again, restored: r.restored.find((x) => x.chain === "bsc"), next: st.vaults.bsc.nextLeaf }));
    `);
    assert.equal(out.bad, "E_BAD_REQUEST");
    assert.equal(out.again, "E_CONFLICT", "a restore never replaces a phrase");
    assert.equal(out.restored.from, 100);
    assert.equal(out.next, 132);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
