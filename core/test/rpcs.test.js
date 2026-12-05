// The RPC registry and failover: every chain has 4–7 public endpoints with the right chain ids;
// the owner's own endpoint is asked first and steps aside while it fails or lags (EVM and Solana);
// Solana skips an endpoint for a method it refuses; the websocket moves on after two failed connects.
// No test here touches the network or the secure store.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { RPCS, EVM_RPCS, SOL_RPCS, RPC_CHAIN_IDS, hostOf, ownEvmEndpoints } from "../src/chain/rpcs.js";
import { createEvmRpc, createChainRpc, withOwnFirst, BSC_HTTP_POOL, BSC_WS_URL, ELYSIUM_HTTP_POOL } from "../src/chain/evm-rpc.js";
import { createSolRpc, createWsRotation } from "../src/chain/sol-rpc.js";
import { createLiveTape } from "../src/engine/live.js";
import { createSolana } from "../src/vault/solana.js";

const CHAIN_IDS = { eth: 1, base: 8453, arbitrum: 42161, bsc: 56, avalanche: 43114, hyperevm: 999, elysium: 99901, robinhood: 4663, arc: 5042, monad: 143, xlayer: 196, stable: 988, megaeth: 4326 };

test("registry: every chain has 4 to 7 public endpoints, https only, and the right chain id", () => {
  assert.deepEqual(Object.keys(EVM_RPCS).sort(), Object.keys(CHAIN_IDS).sort());
  assert.ok(RPC_CHAIN_IDS.includes("sol"));
  for (const [id, c] of Object.entries(RPCS)) {
    const urls = c.evm ? c.http.map((e) => e.url) : c.http;
    assert.ok(urls.length >= 4 && urls.length <= 7, `${id} has ${urls.length}`);
    assert.equal(new Set(urls).size, urls.length, `${id}: no duplicates`);
    for (const u of urls) assert.match(u, /^https:\/\/[^/]+/, `${id}: ${u}`);
    for (const u of c.ws) assert.match(u, /^wss:\/\//);
    if (c.evm) {
      assert.equal(c.chainId, CHAIN_IDS[id], id);
      assert.equal(c.chainIdHex, "0x" + CHAIN_IDS[id].toString(16));
    }
  }
  assert.equal(EVM_RPCS.elysium.chainIdHex, "0x1863d");
  // the BSC facts: publicnode takes 1000-block log ranges, the dataseed node no logs at all
  const bsc = Object.fromEntries(BSC_HTTP_POOL.map((e) => [e.url, e.maxRange]));
  assert.equal(bsc["https://bsc-rpc.publicnode.com"], 1000);
  assert.equal(bsc["https://bsc-dataseed.bnbchain.org"], 0);
  assert.equal(BSC_WS_URL, "wss://bsc-rpc.publicnode.com");
  assert.deepEqual(ELYSIUM_HTTP_POOL.map((e) => e.url), EVM_RPCS.elysium.http.map((e) => e.url));
  assert.deepEqual(SOL_RPCS.refuses["https://solana-rpc.publicnode.com"], ["getTokenAccountsByOwner"]);
  assert.equal(SOL_RPCS.ownKey, "rpc_url");
  assert.equal(EVM_RPCS.bsc.ownKey, "bsc_rpc_url");
  assert.equal(EVM_RPCS.elysium.ownKey, "elysium_rpc_url");
  assert.equal(hostOf("https://rpc.example.com/v1/SECRET?api-key=SECRET"), "rpc.example.com");
});

test("registry: the owner's endpoints come from the store's chain key and extra https URLs only", async () => {
  const keys = { getKey: async (n) => (n === "bsc_rpc_url" ? "https://own.example/KEY" : null) };
  const own = await ownEvmEndpoints("bsc", keys, ["http://plain.example", "https://extra.example/x", " "]);
  assert.deepEqual(own.map((e) => [e.url, e.own]), [["https://own.example/KEY", true], ["https://extra.example/x", true]]);
  assert.deepEqual(await ownEvmEndpoints("base", keys), [], "no store key for this chain");
  assert.deepEqual(await ownEvmEndpoints("elysium", { getKey: async () => { throw new Error("locked"); } }), []);
});

/* ───────── EVM: own first, public while it fails or lags, then back ───────── */

/** A fake fetch: per URL a handler (body) → { result } | { error } | { http } | "hang"; `took` ms on a fake clock. */
function fakeFetch(map, clock) {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method });
    const h = map[url];
    const r = h ? await h(body) : { http: 404 };
    if (r === "hang") return new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    if (r.took && clock) clock.t += r.took;
    if (r.http) return { ok: false, status: r.http, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, ...r }) };
  };
  f.calls = calls;
  return f;
}

test("EVM: the own endpoint is asked first; when it fails the public ones answer, and it is asked again after its cooldown", async () => {
  const clock = { t: 1_000_000 };
  let ownDown = true;
  const fetchImpl = fakeFetch({
    "https://own.example/k": async () => (ownDown ? { http: 503 } : { result: "0x1" }),
    "https://p1.example": async () => ({ result: "0x2" }),
    "https://p2.example": async () => ({ result: "0x3" }),
  }, clock);
  const rpc = createEvmRpc({ endpoints: withOwnFirst(["https://p1.example", "https://p2.example"], ["https://own.example/k"]), fetchImpl, now: () => clock.t });
  assert.equal(await rpc.blockNumber(), 2, "own failed, the first public answered");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example/k", "https://p1.example"]);
  fetchImpl.calls.length = 0;
  assert.equal(await rpc.blockNumber(), 3, "while own cools down the public ones take turns");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://p2.example"]);
  assert.equal(rpc.inUse().host, "p2.example");
  ownDown = false;
  clock.t += 5_000;
  fetchImpl.calls.length = 0;
  assert.equal(await rpc.blockNumber(), 1, "own is first again after its cooldown");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example/k"]);
  assert.deepEqual(rpc.inUse(), { host: "own.example", own: true });
  await assert.rejects(rpc.call("eth_sendRawTransaction", ["0x00"]), (e) => e.code === "E_FORBIDDEN", "still read-only");
});

test("EVM: an own endpoint that answers slowly steps aside for the public ones and comes back with a fast answer", async () => {
  const clock = { t: 1_000_000 };
  let ownMs = 2500;
  const fetchImpl = fakeFetch({
    "https://own.example": async () => ({ result: "0xa", took: ownMs }),
    "https://p1.example": async () => ({ result: "0xb", took: 100 }),
  }, clock);
  const rpc = createEvmRpc({ endpoints: withOwnFirst(["https://p1.example"], ["https://own.example"]), fetchImpl, now: () => clock.t });
  assert.equal(await rpc.blockNumber(), 10, "the slow answer is still used");
  assert.equal(rpc.health().find((h) => h.own).lagging, true, "but own is marked as lagging");
  assert.equal(await rpc.blockNumber(), 11, "the next call goes to the public endpoint");
  ownMs = 200;
  clock.t += 6_000; // the lag cooldown (5 s for the first strike) is over
  assert.equal(await rpc.blockNumber(), 10, "own is asked again");
  assert.equal(await rpc.blockNumber(), 10, "a good answer keeps it first");
  assert.equal(rpc.health().find((h) => h.own).lagging, false);
});

test("EVM: no answer from the own endpoint within the hedge time also asks the best public one; the first good answer wins", async () => {
  const fetchImpl = fakeFetch({
    "https://own.example": async () => "hang",
    "https://p1.example": async () => ({ result: "0x7" }),
  });
  const rpc = createEvmRpc({ endpoints: withOwnFirst(["https://p1.example"], ["https://own.example"]), fetchImpl, hedgeMs: 30, timeoutMs: 300 });
  const t0 = Date.now();
  assert.equal(await rpc.blockNumber(), 7);
  assert.ok(Date.now() - t0 < 250, "did not wait for the own endpoint's timeout");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example", "https://p1.example"]);
  await new Promise((r) => setTimeout(r, 350)); // the own request times out in the background and counts as a failure
  const own = rpc.health().find((h) => h.own);
  assert.equal(own.fails, 1);
  assert.equal(own.hedges, 1);
});

test("EVM: without an own endpoint the public pool works as before (the one that answered stays first)", async () => {
  const fetchImpl = fakeFetch({ "https://a.example": async () => ({ result: "0x1" }), "https://b.example": async () => ({ result: "0x2" }) });
  const rpc = createEvmRpc({ endpoints: ["https://a.example", "https://b.example"], fetchImpl });
  await rpc.blockNumber(); await rpc.blockNumber();
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://a.example", "https://a.example"]);
});

test("EVM: a chain pool reads the owner's key, puts it first, and never shows its URL", async () => {
  const urls = [];
  const fetchImpl = async (url, init) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: JSON.parse(init.body).id, result: "0x63" }) }; };
  let key = null;
  const keys = { getKey: async (n) => (n === "elysium_rpc_url" ? key : null) };
  const rpc = createChainRpc({ chain: "elysium", keys, fetchImpl, recheckMs: 0, rotate: true });
  assert.equal(await rpc.blockNumber(), 99);
  assert.equal(urls[0], ELYSIUM_HTTP_POOL[0].url, "no own key: the public nodes");
  key = "https://my-node.example/SECRETKEY";
  await rpc.blockNumber();
  assert.equal(urls.at(-1), "https://my-node.example/SECRETKEY", "the own node is first once set");
  assert.equal(rpc.ownCount(), 1);
  const shown = JSON.stringify([rpc.health(), rpc.inUse()]);
  assert.ok(shown.includes("my-node.example") && !shown.includes("SECRETKEY"), "hosts only");
});

/* ───────── Solana ───────── */

function solFetch(map) {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method });
    const r = await (map[url] || (async () => ({ http: 404 })))(body);
    if (r === "throw") throw new Error("ECONNRESET");
    if (r.http) return { ok: false, status: r.http, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, ...r }) };
  };
  f.calls = calls;
  return f;
}

test("Solana: own first; a 429 moves to the next endpoint; health is learned from the calls", async () => {
  const fetchImpl = solFetch({
    "https://own.example/?api-key=K": async () => ({ http: 429 }),
    "https://p1.example": async () => ({ http: 503 }),
    "https://p2.example": async () => ({ result: 42 }),
  });
  const sol = createSolRpc({ getOwnUrl: async () => "wss://own.example/?api-key=K", publics: ["https://p1.example", "https://p2.example"], refuses: {}, fetchImpl });
  assert.deepEqual(fetchImpl.calls, [], "nothing is asked before a real call");
  assert.equal(await sol.call("getSlot"), 42);
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example/?api-key=K", "https://p1.example", "https://p2.example"]);
  fetchImpl.calls.length = 0;
  assert.equal(await sol.call("getSlot"), 42);
  assert.equal(fetchImpl.calls[0].url, "https://p2.example", "the cooling endpoints wait behind the healthy one");
  assert.deepEqual(sol.inUse(), { host: "p2.example", own: false });
  assert.ok(!JSON.stringify(sol.health()).includes("api-key"), "hosts only");
});

test("Solana: an endpoint that refuses a method is skipped for that method only", async () => {
  const fetchImpl = solFetch({
    "https://p1.example": async (b) => (b.method === "getTokenAccountsByOwner" ? { error: { code: -32601, message: "Method not found" } } : { result: "p1" }),
    "https://p2.example": async () => ({ result: "p2" }),
    "https://p3.example": async () => ({ result: "p3" }),
  });
  const sol = createSolRpc({ getOwnUrl: async () => null, publics: ["https://p1.example", "https://p2.example", "https://p3.example"], refuses: { "https://p2.example": ["getTokenAccountsByOwner"] }, fetchImpl });
  assert.equal(await sol.call("getTokenAccountsByOwner", []), "p3", "p1 refused (learned), p2 refuses (listed)");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://p1.example", "https://p3.example"]);
  fetchImpl.calls.length = 0;
  assert.equal(await sol.call("getTokenAccountsByOwner", []), "p3");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://p3.example"], "p1 is not asked for it again");
  fetchImpl.calls.length = 0;
  const got = [await sol.call("getBalance", []), await sol.call("getBalance", [])];
  assert.ok(got.includes("p1"), "other methods still go to p1 (the public ones take turns)");
});

test("Solana: a JSON-RPC error about the request is the answer; a send goes own first and to a public one only when not taken", async () => {
  let ownUp = false;
  const fetchImpl = solFetch({
    "https://own.example": async (b) => (!ownUp ? "throw" : b.method === "sendTransaction" ? { error: { code: -32002, message: "Transaction simulation failed: insufficient lamports" } } : { result: 1 }),
    "https://p1.example": async (b) => (b.method === "sendTransaction" ? { result: "SIG" } : { result: 2 }),
  });
  const sol = createSolRpc({ getOwnUrl: async () => "https://own.example", publics: ["https://p1.example"], refuses: {}, fetchImpl });
  assert.equal(await sol.call("sendTransaction", ["AAAA"], { send: true }), "SIG", "own unreachable: the same bytes to a public endpoint");
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example", "https://p1.example"]);
  ownUp = true;
  fetchImpl.calls.length = 0;
  const sol2 = createSolRpc({ getOwnUrl: async () => "https://own.example", publics: ["https://p1.example"], refuses: {}, fetchImpl });
  await assert.rejects(sol2.call("sendTransaction", ["AAAA"], { send: true }), (e) => e.rpcCode === -32002 && !e.network);
  assert.deepEqual(fetchImpl.calls.map((c) => c.url), ["https://own.example"], "a refused transaction is never resent");
});

test("Solana: the vault client says custom/public and keeps the URL out of its errors", async () => {
  const fetchImpl = solFetch({});
  const keys = { getKey: async (n) => (n === "rpc_url" ? "https://own.example/?api-key=SECRET" : null) };
  const solana = createSolana({ keys, fetch: fetchImpl, sleep: async () => {}, timeoutMs: 200 });
  assert.equal(await solana.kind(), "custom");
  await assert.rejects(solana.balance("11111111111111111111111111111111"), (e) => e.network && !String(e.message).includes("SECRET") && !String(e.message).includes("own.example"));
  assert.ok(fetchImpl.calls.length > 1 && fetchImpl.calls[0].url.startsWith("https://own.example"), "own first, then the public endpoints");
  assert.ok(fetchImpl.calls.every((c) => c.url.startsWith("https://own.example") || SOL_RPCS.http.includes(c.url)), "no other endpoint");
  assert.ok(SOL_RPCS.http.every((u) => fetchImpl.calls.some((c) => c.url === u)), "every public one was tried");
});

test("Solana websocket: own first; after two failed connects the next URL; back home later", async () => {
  let t = 0;
  const rot = createWsRotation({ urls: async () => ["wss://own", "wss://p1", "wss://p2"], now: () => t, homeAfterMs: 1000 });
  assert.equal(await rot.next(), "wss://own");
  rot.failed();
  assert.equal(await rot.next(), "wss://own", "one failure is not enough");
  rot.failed();
  assert.equal(await rot.next(), "wss://p1");
  rot.subscribed();
  rot.dropped();
  assert.equal(await rot.next(), "wss://p1", "a drop soon after stays on the public one");
  t += 2000;
  rot.dropped();
  assert.equal(await rot.next(), "wss://own", "later, the own endpoint is tried again");
});

const RealWS = globalThis.WebSocket;
after(() => { globalThis.WebSocket = RealWS; });

test("Solana websocket: the live tape moves from a dead own endpoint to the public sockets", async () => {
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; sockets.push(this); setTimeout(() => (url.includes("own.example") ? this.onclose?.() : this.onopen?.()), 1); }
    send(m) { const j = JSON.parse(m); if (j.method === "logsSubscribe") setTimeout(() => this.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: 1, result: 7 }) }), 1); }
    close() { setTimeout(() => this.onclose?.(), 1); }
  };
  const realRandom = Math.random; Math.random = () => 0; // the shortest reconnect waits
  const tape = createLiveTape({ getRpcUrl: async () => "https://own.example/?api-key=K", onEvent: () => {}, pumpportal: false });
  try {
    tape.start();
    for (let i = 0; i < 100 && !tape.stats().rpc; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sockets.map((s) => s.url), ["wss://own.example/?api-key=K", "wss://own.example/?api-key=K", SOL_RPCS.ws[0]]);
    assert.equal(tape.stats().rpc, true);
    assert.equal(tape.stats().rpcHost, hostOf(SOL_RPCS.ws[0]));
  } finally { tape.stop(); Math.random = realRandom; }
});
