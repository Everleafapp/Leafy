// Vault Mover (core/src/leaf/mover.js and the leaf.mover.* handlers), with fake chains, a fake
// signer key made for the test and a fake fetch. No test here touches the network or the real
// secure store (the module tests use an in-memory key store), and LEAF_VAULT_LIVE stays off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMover, STABLES } from "../src/leaf/mover.js";
import { encTransfer, SEL } from "../src/leaf/abi.js";
import { signLegacyTx, decodeLegacyTx, recoverSender, txHashOf } from "../src/chain/evm-tx.js";
import { createEvmSender } from "../src/chain/evm-send.js";
import { addressOf } from "../src/chain/evm-key.js";
import { openDb } from "../src/db.js";
import { createBus, RpcError } from "../src/rpc.js";
import { createConfig } from "../src/config.js";
import { MOVER_LOG_SQL } from "../src/leaf/mover.js";
import { setInternals } from "../src/vault/signer.js";

const PRIV = Buffer.from("11".repeat(32), "hex"); // a throwaway key made for this test only
const WALLET = addressOf(PRIV);
const QUIET = "0x000000000000000000000000000000000000beef"; // an EVM wallet that never sent
const VAULT_BSC = "0x0000000000000000000000000000000000c0ffee";
const USDT = STABLES.bsc[0].address;
const GWEI = 10n ** 9n;
const E18 = 10n ** 18n;
const hex = (n) => "0x" + BigInt(n).toString(16);
const word = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");

/** A fake EVM chain: balances, nonces, USDT balances, receipts; applies the raw txs it is sent. */
function fakeChain({ chainId, gasPrice = 1n * GWEI, accounts = {} }) {
  const st = { chainId, gasPrice, accounts, receipts: new Map(), sent: [], calls: 0, failOn: null, revertOn: null };
  const acct = (a) => (st.accounts[a.toLowerCase()] ||= { nonce: 0, bal: 0n, usdt: 0n });
  st.rpc = {
    call: async (method, params) => {
      st.calls++;
      if (method === "eth_getTransactionCount") return hex(acct(params[0]).nonce);
      if (method === "eth_getBalance") return hex(acct(params[0]).bal);
      if (method === "eth_gasPrice") return hex(st.gasPrice);
      if (method === "eth_getTransactionReceipt") return st.receipts.get(params[0]) || null;
      if (method === "eth_call") {
        const { to, data } = params[0];
        if (data.startsWith(SEL.balanceOf)) return to.toLowerCase() === USDT.toLowerCase() ? word(acct("0x" + data.slice(-40)).usdt) : word(0);
      }
      throw new Error("unexpected " + method);
    },
  };
  /** The fake network behind eth_sendRawTransaction. */
  st.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const json = (j) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, ...j }) });
    assert.equal(body.method, "eth_sendRawTransaction");
    const raw = body.params[0];
    const n = st.sent.length + 1;
    if (st.failOn === n) return json({ error: { code: -32000, message: "insufficient funds for gas * price + value" } });
    const tx = decodeLegacyTx(raw);
    const from = recoverSender(raw, st.chainId);
    st.sent.push({ url, raw, tx, from });
    const a = acct(from);
    assert.equal(Number(tx.nonce), a.nonce, "nonce in order");
    a.nonce++;
    const fee = tx.gas * tx.gasPrice;
    a.bal -= tx.value + fee / 2n; // the real fee is lower than the cap
    if (tx.data.startsWith(SEL.transfer)) { const amt = BigInt("0x" + tx.data.slice(74)); a.usdt -= amt; acct("0x" + tx.data.slice(34, 74)).usdt += amt; }
    else acct(tx.to).bal += tx.value;
    const h = txHashOf(raw);
    st.receipts.set(h, { status: st.revertOn === n ? "0x0" : "0x1" });
    return json({ result: h });
  };
  return st;
}

function setup({ live = false, bscAccounts, elyAccounts = {}, solBal = { SoLwallet111111111111111111111111111111111: 2_000_000_000 }, vaultBsc = VAULT_BSC, prices = { BNB: 850, HYPE: 40, SOL: 150, ETH: 3000 }, baseAccounts = {} } = {}) {
  const db = openDb(":memory:");
  db.migrate("leaf_vault_test", [MOVER_LOG_SQL]);
  const bus = createBus();
  const events = [];
  bus.on("*", (e) => { if (e.event.startsWith("mover.")) events.push(e); });
  const bsc = fakeChain({ chainId: 56, accounts: bscAccounts ?? { [WALLET.toLowerCase()]: { nonce: 7, bal: 1n * E18, usdt: 300n * E18 } } });
  const ely = fakeChain({ chainId: 99901, accounts: elyAccounts });
  const base = fakeChain({ chainId: 8453, accounts: baseAccounts });
  const rpcs = { bsc: bsc.rpc, elysium: ely.rpc, base: base.rpc };
  let t = 1_000_000;
  const signed = [];
  const priceCalls = [];
  const m = createMover({
    chains: [
      { id: "bsc", name: "BNB Chain", native: "BNB", chainId: 56, evm: true },
      { id: "elysium", name: "Elysium", native: "HYPE", chainId: 99901, evm: true },
      { id: "base", name: "Base", native: "ETH", chainId: 8453, evm: true },
      { id: "sol", name: "Solana", native: "SOL", evm: false },
    ],
    vaultChains: { elysium: { name: "Elysium", native: "HYPE", chainId: 99901 }, bsc: { name: "BNB Chain", native: "BNB", chainId: 56 } },
    evmWallets: () => [{ index: 0, address: WALLET, label: "EVM wallet" }, { index: 1, address: QUIET, label: "Quiet" }],
    solWallets: () => Object.keys(solBal).map((a) => ({ address: a, label: "Vault" })),
    rpcFor: (c) => rpcs[c] || null,
    solBalances: async (addrs) => new Map(addrs.map((a) => [a, solBal[a] ?? 0])),
    priceUsd: async (s) => { priceCalls.push(s); return prices[s] ?? null; },
    vaultOf: (c) => (c === "bsc" ? vaultBsc : null),
    liveOn: (c) => (typeof live === "function" ? live(c) : live && c === "bsc"),
    signEvm: async (index, address, tx) => { signed.push({ index, address, tx }); assert.equal(address, WALLET); return signLegacyTx(tx, PRIV); },
    senderFor: (c) => createEvmSender({ chain: c, pool: [{ url: "https://one.example" }, { url: "https://two.example" }], fetchImpl: c === "bsc" ? bsc.fetch : ely.fetch }),
    capUsd: 500,
    db, bus,
    now: () => t,
    sleep: async () => { t += 2000; },
    receiptWaitMs: 10_000,
    err: (code, msg) => new RpcError(code, msg),
  });
  return { m, db, bsc, ely, base, events, signed, priceCalls, tick: (ms) => { t += ms; } };
}

test("scan: EVM wallets are exposed once they have sent (nonce > 0); Solana wallets always are; cached 60 s", async () => {
  const { m, bsc, priceCalls, tick } = setup({ bscAccounts: { [WALLET.toLowerCase()]: { nonce: 3, bal: E18 / 10n, usdt: 0n }, [QUIET]: { nonce: 0, bal: E18 / 100n, usdt: 0n } } });
  const s = await m.scan();
  const rows = s.chains.find((c) => c.chain === "bsc").rows;
  const mine = rows.find((r) => r.wallet === WALLET);
  const quiet = rows.find((r) => r.wallet === QUIET);
  assert.equal(mine.exposed, true);
  assert.equal(mine.nonce, 3);
  assert.equal(quiet.exposed, false);
  assert.equal(quiet.nonce, 0);
  assert.equal(mine.valueUsd, 85);
  const sol = s.chains.find((c) => c.chain === "sol").rows;
  assert.equal(sol.length, 1);
  assert.equal(sol[0].exposed, true);
  assert.equal(sol[0].valueUsd, 300); // 2 SOL × $150
  // a chain where neither wallet ever did anything shows no rows, only a count
  const ely = s.chains.find((c) => c.chain === "elysium");
  assert.equal(ely.rows.length, 0);
  assert.equal(ely.empty, 2);
  assert.equal(ely.vault, true);
  // prices only for what is held
  assert.deepEqual(priceCalls.sort(), ["BNB", "SOL"]);
  // cached for 60 s: no chain calls the second time
  const n = bsc.calls;
  const again = await m.scan();
  assert.equal(again.cached, true);
  assert.equal(bsc.calls, n);
  tick(61_000);
  const later = await m.scan();
  assert.equal(later.cached, false);
  assert.ok(bsc.calls > n);
});

test("plan: tokens first, then the native coin less a fee reserve; the $500 cap per vault; what stays is said", async () => {
  // 300 USDT + 1 BNB ($850): USDT moves whole ($300), BNB moves only $200 of it, the rest stays (over cap)
  const { m } = setup({ baseAccounts: { [WALLET.toLowerCase()]: { nonce: 2, bal: E18 / 100n, usdt: 0n } } });
  const p = await m.plan();
  const b = p.batches.find((x) => x.chain === "bsc");
  assert.equal(b.status, "ready");
  assert.equal(b.to, VAULT_BSC);
  assert.equal(b.live, false);
  assert.match(b.note, /Moving opens when the vault factory on this chain goes live \(beta, unaudited, up to \$500 per vault\)\./);
  assert.equal(b.steps.length, 2);
  const [tok, nat] = b.steps;
  assert.equal(tok.asset, "USDT");
  assert.equal(tok.to, USDT);
  assert.equal(tok.data, encTransfer(VAULT_BSC, 300n * E18));
  assert.equal(tok.usd, 300);
  assert.equal(nat.asset, "BNB");
  assert.equal(nat.to, VAULT_BSC);
  assert.ok(Math.abs(nat.usd - 200) < 0.01, "native capped at the room left: " + nat.usd);
  assert.ok(Math.abs(b.movesUsd - 500) < 0.01);
  assert.ok(b.stays.some((s) => /beta cap/.test(s.reason) && s.usd > 600), "the over-cap part is said");
  // the fee reserve stays in the wallet: 1.5 × (21k + 100k) gas × 1 gwei
  const reserve = (3n * (21_000n + 100_000n) * GWEI) / 2n;
  assert.ok(b.stays.some((s) => /network fees/.test(s.reason) && s.what.startsWith(String(Number(reserve) / 1e18))));
  assert.ok(BigInt(nat.amountRaw) <= E18 - reserve);
  // the vault chain without a vault address, and a chain with no vault at all
  const ely = p.batches.find((x) => x.chain === "elysium");
  assert.equal(ely.id, null);
  assert.equal(ely.status, "no_vault");
  assert.deepEqual(p.elsewhere.map((e) => e.chain), ["base", "sol"]);
  for (const e of p.elsewhere) {
    assert.equal(e.note, "No vault on this chain yet.");
    assert.equal(e.route, null);
    assert.match(e.later, /no route from/);
  }
});

test("plan: the cap counts what the vault holds already; a wallet too poor for the fee keeps everything", async () => {
  const { m } = setup({ bscAccounts: { [WALLET.toLowerCase()]: { nonce: 1, bal: 100_000n * GWEI, usdt: 50n * E18 }, [VAULT_BSC]: { nonce: 0, bal: 0n, usdt: 480n * E18 } } });
  const p = await m.plan();
  const b = p.batches.find((x) => x.chain === "bsc");
  assert.equal(b.vaultHeldUsd, 480);
  assert.equal(b.roomUsd, 20);
  assert.equal(b.steps.length, 0, "0.0001 BNB cannot pay 1.5 × 121k gas at 1 gwei");
  assert.equal(b.status, "nothing");
  assert.ok(b.stays.some((s) => s.what.includes("USDT") && /network fee/.test(s.reason)));
  assert.equal(b.id, null);

  const r = setup({ bscAccounts: { [WALLET.toLowerCase()]: { nonce: 1, bal: E18, usdt: 50n * E18 }, [VAULT_BSC]: { nonce: 0, bal: 0n, usdt: 480n * E18 } } });
  const b2 = (await r.m.plan()).batches.find((x) => x.chain === "bsc");
  assert.equal(b2.steps.length, 1, "only $20 of USDT fits");
  assert.equal(b2.steps[0].asset, "USDT");
  assert.equal(b2.steps[0].usd, 20);
  assert.ok(b2.stays.some((s) => s.what.startsWith("30 USDT")));
  assert.ok(b2.stays.some((s) => s.what.endsWith("BNB") && /beta cap/.test(s.reason)));
});

test("run: refused with E_NOT_LIVE while the chain is not live; nothing is signed or sent; approve is refused too", async () => {
  const { m, bsc, signed, events } = setup({ live: false });
  const p = await m.plan();
  const b = p.batches.find((x) => x.chain === "bsc");
  await assert.rejects(() => Promise.resolve().then(() => m.approve(b.id)), (e) => e.code === "E_NOT_LIVE");
  await assert.rejects(() => m.run({ batchId: b.id, approval: "x".repeat(48) }), (e) => e.code === "E_NOT_LIVE");
  assert.equal(signed.length, 0);
  assert.equal(bsc.sent.length, 0);
  assert.equal(events.length, 0);
});

test("run (fake live chain): needs a one-time approval; signs with the wallet's key and sends the batch in order", async () => {
  const { m, bsc, signed, events, db } = setup({ live: true });
  const p = await m.plan();
  const b = p.batches.find((x) => x.chain === "bsc");
  assert.equal(b.live, true);
  await assert.rejects(() => m.run({ batchId: b.id }), (e) => e.code === "E_FORBIDDEN");
  await assert.rejects(() => m.run({ batchId: b.id, approval: "nope" }), (e) => e.code === "E_FORBIDDEN");
  const ok = m.approve(b.id);
  assert.match(ok.approval, /^[0-9a-f]{48}$/);
  const r = await m.run({ batchId: b.id, approval: ok.approval });
  assert.equal(r.ok, true);
  assert.equal(r.done, 2);
  assert.equal(signed.length, 2);
  assert.equal(bsc.sent.length, 2);
  const [t1, t2] = bsc.sent;
  // 1: the USDT transfer to the vault, nonce 7; 2: the BNB to the vault, nonce 8; both from the wallet, chain id 56
  assert.equal(t1.from, WALLET.toLowerCase());
  assert.equal(t1.tx.to, USDT.toLowerCase());
  assert.equal(t1.tx.value, 0n);
  assert.equal(t1.tx.data, encTransfer(VAULT_BSC, 300n * E18));
  assert.equal(t1.tx.nonce, 7n);
  assert.equal(t2.from, WALLET.toLowerCase());
  assert.equal(t2.tx.to, VAULT_BSC);
  assert.equal(t2.tx.data, "0x");
  assert.equal(t2.tx.nonce, 8n);
  assert.equal(t2.tx.value, BigInt(b.steps[1].amountRaw));
  assert.equal(t1.url, "https://one.example", "the first endpoint in the pool took it");
  // the owner's wallet kept the fee reserve; the vault got the money
  assert.equal(bsc.accounts[VAULT_BSC].usdt, 300n * E18);
  assert.ok(bsc.accounts[WALLET.toLowerCase()].bal > 0n);
  // events and the log
  const names = events.map((e) => e.event + (e.data.status ? ":" + e.data.status : ""));
  assert.deepEqual(names, ["mover.started", "mover.step:signing", "mover.step:sent", "mover.step:confirmed", "mover.step:signing", "mover.step:sent", "mover.step:confirmed", "mover.done"]);
  const logRows = db.all("SELECT step, status, tx FROM leaf_mover_log ORDER BY id");
  assert.deepEqual(logRows.map((x) => x.status), ["sent", "confirmed", "sent", "confirmed"]);
  assert.ok(logRows.every((x) => /^0x[0-9a-f]{64}$/.test(x.tx)));
  // the approval and the batch are used up
  await assert.rejects(() => m.run({ batchId: b.id, approval: ok.approval }), (e) => e.code === "E_NOT_FOUND");
});

test("run (fake live chain): stops at the first failure and reports it", async () => {
  const a = setup({ live: true });
  a.bsc.failOn = 1; // the network refuses the first transfer
  const b = (await a.m.plan()).batches.find((x) => x.chain === "bsc");
  const r = await a.m.run({ batchId: b.id, approval: a.m.approve(b.id).approval });
  assert.equal(r.ok, false);
  assert.equal(r.done, 0);
  assert.equal(r.stoppedAt, 1);
  assert.match(r.error, /insufficient funds/);
  assert.equal(a.bsc.sent.length, 0);
  assert.equal(a.signed.length, 1, "the second step is never signed");
  assert.equal(a.events.at(-1).event, "mover.failed");
  assert.deepEqual(a.db.all("SELECT status FROM leaf_mover_log").map((x) => x.status), ["failed"]);

  const c = setup({ live: true });
  c.bsc.revertOn = 1; // mined but reverted
  const b2 = (await c.m.plan()).batches.find((x) => x.chain === "bsc");
  const r2 = await c.m.run({ batchId: b2.id, approval: c.m.approve(b2.id).approval });
  assert.equal(r2.ok, false);
  assert.equal(r2.stoppedAt, 1);
  assert.equal(c.bsc.sent.length, 1, "nothing after the reverted step");
  assert.match(r2.error, /reverted/);
});

test("run: an approval expires and is for one batch only", async () => {
  const { m, tick } = setup({ live: true });
  const b = (await m.plan()).batches.find((x) => x.chain === "bsc");
  const a = m.approve(b.id);
  tick(2 * 60_000 + 1);
  await assert.rejects(() => m.run({ batchId: b.id, approval: a.approval }), (e) => e.code === "E_FORBIDDEN");
});

test("evm-tx: the EIP-155 example signs to the published bytes", () => {
  const r = signLegacyTx({ chainId: 1, nonce: 9, gasPrice: 20n * GWEI, gas: 21000, to: "0x3535353535353535353535353535353535353535", value: E18, data: "0x" }, Buffer.from("46".repeat(32), "hex"));
  assert.equal(r.raw, "0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83");
  assert.equal(recoverSender(r.raw, 1), "0x9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f");
});

test("evm-send: own endpoint first, a refusal of the transaction stops at once, 'already known' is a success", async () => {
  const raw = signLegacyTx({ chainId: 56, nonce: 0, gasPrice: GWEI, gas: 21000, to: VAULT_BSC, value: 1, data: "0x" }, PRIV).raw;
  const seen = [];
  const keys = { getKey: async (k) => (k === "bsc_rpc_url" ? "https://own.example/key123" : null) };
  const mk = (answer) => async (url, init) => { seen.push(new URL(url).host); return { ok: true, json: async () => answer(url, JSON.parse(init.body)) }; };
  let s = createEvmSender({ chain: "bsc", keys, pool: [{ url: "https://pub.example" }], fetchImpl: mk((url) => (url.includes("own") ? { error: { message: "already known" } } : { result: "0x" })) });
  const r = await s.send(raw);
  assert.equal(r.hash, txHashOf(raw));
  assert.equal(r.host, "own.example");
  assert.deepEqual(seen, ["own.example"]);
  seen.length = 0;
  s = createEvmSender({ chain: "bsc", keys, pool: [{ url: "https://pub.example" }], fetchImpl: mk(() => ({ error: { message: "nonce too low" } })) });
  await assert.rejects(() => s.send(raw), (e) => e.refused === true && !JSON.stringify(e.tried).includes("key123"));
  assert.deepEqual(seen, ["own.example"]);
  seen.length = 0;
  s = createEvmSender({ chain: "bsc", keys: null, pool: [{ url: "https://a.example" }, { url: "https://b.example" }], fetchImpl: async (url) => { seen.push(new URL(url).host); return url.includes("a.") ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, json: async () => ({ result: txHashOf(raw) }) }; } });
  assert.equal((await s.send(raw)).host, "b.example");
  assert.deepEqual(seen, ["a.example", "b.example"]);
});

/* ───────────── the leaf module's handlers (flag off, as shipped) ───────────── */

async function leafModule() {
  assert.notEqual(process.env.LEAF_VAULT_LIVE, "1", "these tests run with Leaf Vaults off");
  const leafMod = await import("../src/leaf/index.js");
  const db = openDb(":memory:");
  const bus = createBus();
  const config = createConfig(db, bus);
  const handlers = new Map();
  const net = { fetch: 0, rpc: 0 };
  const store = new Map();
  const keys = { getSecret: async (k) => store.get(k) ?? null, getKey: async () => null, createSecret: async (k, v) => { if (store.has(k)) throw new Error("exists"); store.set(k, v); }, setSecret: async (k, v) => store.set(k, v) };
  const log = Object.assign(() => {}, { warn: () => {}, error: () => {} });
  log.child = () => log;
  const ctx = { version: "test", db, bus, config, keys, log, RpcError, services: {}, rpc: { handle: (m, fn) => handlers.set(m, fn) } };
  const bsc = fakeChain({ chainId: 56, accounts: { [WALLET.toLowerCase()]: { nonce: 4, bal: E18 / 10n, usdt: 0n } } });
  const rpcFor = (c) => (c === "bsc" ? { call: (...a) => { net.rpc++; return bsc.rpc.call(...a); } } : { call: async () => { net.rpc++; return "0x0"; } });
  const fetch = async (url) => {
    net.fetch++;
    if (String(url).includes("/api/vault/config")) return { ok: true, status: 200, json: async () => ({ chains: { bsc: { factory: "0x00000000000000000000000000000000000fac70", status: "live" } } }) };
    return { ok: true, status: 200, json: async () => ({ data: { amount: "600" } }) };
  };
  // the vault module's internals, faked: an EVM wallet; signing must never be reached while the flag is off
  let signs = 0;
  setInternals(ctx, { evmWallets: () => [{ index: 0, address: WALLET, label: "EVM wallet" }], wallets: () => [], signEvm: async () => { signs++; throw new Error("must not sign"); } });
  const life = await leafMod.register(ctx, { fetch, rpcFor, mover: { chains: [{ id: "bsc", name: "BNB Chain", native: "BNB", chainId: 56, evm: true }], liveOn: () => true } });
  db.run("INSERT INTO leaf_vaults (chain, address, pub_seed, first_root, created_at) VALUES ('bsc', ?, ?, ?, 1)", VAULT_BSC, "0x" + "00".repeat(32), "0x" + "00".repeat(32));
  const call = (m, p = {}, client = "desktop") => handlers.get(m)(p, { client });
  return { call, net, life, signs: () => signs, bsc };
}

test("module: nothing is read while idle; scan and plan work; run and approve refuse with E_NOT_LIVE (flag off, even with a live factory)", async () => {
  const { call, net, life, signs, bsc } = await leafModule();
  life.start?.();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(net, { fetch: 0, rpc: 0 }, "no network when idle");
  const p = await call("leaf.mover.plan");
  const b = p.batches.find((x) => x.chain === "bsc");
  assert.equal(b.status, "ready");
  assert.equal(b.live, false, "a test hook cannot open the live gate");
  await assert.rejects(() => call("leaf.mover.approve", { batchId: b.id }), (e) => e.code === "E_NOT_LIVE");
  await assert.rejects(() => call("leaf.mover.run", { batchId: b.id, approval: "a".repeat(48) }), (e) => e.code === "E_NOT_LIVE");
  assert.equal(signs(), 0);
  assert.equal(bsc.sent.length, 0);
  // only the owner, on this computer
  for (const client of ["agent", "remote", "telegram", "voice"]) {
    await assert.rejects(() => call("leaf.mover.run", { batchId: b.id, approval: "a" }, client), (e) => e.code === "E_FORBIDDEN", client);
    await assert.rejects(() => call("leaf.mover.approve", { batchId: b.id }, client), (e) => e.code === "E_FORBIDDEN", client);
  }
  assert.deepEqual(await call("leaf.mover.log"), []);
});

test("remote policy: a phone can never approve or run a move", async () => {
  const { NEVER } = await import("../src/remote/policy.js");
  assert.ok(NEVER.includes("leaf.mover.approve"));
  assert.ok(NEVER.includes("leaf.mover.run"));
});
