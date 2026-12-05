// Fixed names: the protocol labels, storage names and link words keep their exact bytes
// (pinned by SHA-256 and by known answers computed before they were written as hex).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LABELS, pairCodeHash, pairCommit, pairSas, b64u } from "../src/remote/e2e.js";
import { ENGINE, ENGINE_FIXED, SOLDATA, SOLDATA_FIXED, SERVICE, toFixed, fromFixed, wireName, appName, wireCode, sqlToFixed, keyToFixed, keyFromFixed, nameToFixed } from "../src/fixed-names.js";
import { openDb } from "../src/db.js";
import { createConfig } from "../src/config.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");

test("protocol labels: the bytes on the wire are unchanged", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(LABELS).map(([k, v]) => [k, sha(v)])), {
    challenge: "4a160d17fd39134b2cb3edabde50b26371bf956e76683b9e1558b11b73e6bfbb",
    pairCode: "ad445f3f662ea08cac94661ed38fde2aaf917f39c4ab62d0a3923953ad9d9d01",
    pairCommit: "7bd1997e22de236bfaefd450e563e3d930b9d8e76ff5e3c5dfb17a93befb6fe3",
    pairSas: "714367828eb72cca60e70660fd01f02ea7ce330e5d07a0b99abf009fbc7eebd1",
    session: "a4e8a92d3c26975aab1bb7f0bb3c9bcfea1031b28044d376803b60e68651009e",
  });
});

test("pairing: the same answers as the web app computes", async () => {
  const b = (n, f) => b64u(new Uint8Array(n).fill(f));
  assert.equal(await pairCodeHash("123456"), "dFi1Dkp8M94K5-MzHo3oBL4vv2NlV-i-buiQapGv2Uo");
  assert.equal(await pairCommit(b(65, 4), b(16, 7)), "nyP-IjTx7dcJcXUkv-e4N87gLeIOvLb_Dz95ywt0IGU");
  assert.equal(await pairSas({ agentDhPub: b(65, 1), agentSignPub: b(65, 2), devicePub: b(65, 3), agentNonce: b(16, 5), deviceNonce: b(16, 6) }), "382 381");
});

test("storage and link words: the bytes are unchanged", () => {
  assert.equal(sha(ENGINE_FIXED), "a69a13e0645e06f8cd19b3e65f2ea529d4dad9f6dc7bcbd143defc6da7806566");
  assert.equal(sha(SOLDATA_FIXED), "d062b69f132312d006589caf6ddcd1b8b72ef591dc59279ef1fec6a522b88ec1");
  assert.equal(sha(SERVICE.lanes), "e3ec05e8c87fef5e7fa75e098117cb200815aefb650cc3bc71685062ee8291ce");
  assert.equal(SERVICE.pkg, SOLDATA_FIXED + "-cli");
});

test("names map both ways; free text and addresses are left alone", () => {
  const app = { bundle: { route: SOLDATA, [SOLDATA + "Wallets"]: ["Addr" + SOLDATA_FIXED + "x1"] }, exercised: { [SOLDATA]: true, seedBundle: false }, kind: "to_" + SOLDATA, note: SOLDATA + " in a sentence" };
  const stored = toFixed(app);
  assert.equal(stored.bundle.route, SOLDATA_FIXED);
  assert.deepEqual(stored.bundle[SOLDATA_FIXED + "Wallets"], ["Addr" + SOLDATA_FIXED + "x1"], "values that are not names stay");
  assert.equal(stored.exercised[SOLDATA_FIXED], true);
  assert.equal(stored.kind, "to_" + SOLDATA_FIXED);
  assert.equal(stored.note, app.note, "text is never rewritten");
  assert.deepEqual(fromFixed(stored), app);
  assert.equal(nameToFixed("exercised." + SOLDATA), "exercised." + SOLDATA_FIXED);
  assert.equal(nameToFixed("9x" + SOLDATA + "Ab3"), "9x" + SOLDATA + "Ab3");
});

test("the phone link: engine methods, events, topics and error codes", () => {
  assert.equal(wireName("engine.status"), ENGINE_FIXED + ".status");
  assert.equal(appName(ENGINE_FIXED + ".start"), "engine.start");
  assert.equal(appName("trade.buy"), "trade.buy");
  assert.equal(appName(wireName("engine.")), "engine.");
  assert.equal(wireCode("E_" + SOLDATA.toUpperCase() + "_RATE"), "E_" + SOLDATA_FIXED.toUpperCase() + "_RATE");
  assert.equal(wireCode("E_BUSY"), "E_BUSY");
});

test("the database: engine tables and the settings row keep their stored names", () => {
  assert.equal(sqlToFixed("SELECT * FROM engine_positions WHERE x"), `SELECT * FROM ${ENGINE_FIXED}_positions WHERE x`);
  assert.equal(keyToFixed(ENGINE), ENGINE_FIXED);
  assert.equal(keyFromFixed(ENGINE_FIXED), ENGINE);
  const db = openDb(":memory:");
  db.migrate(ENGINE, ["CREATE TABLE engine_t (id INTEGER)"]);
  assert.ok(db.get("SELECT name FROM sqlite_master WHERE name = ?", ENGINE_FIXED + "_t"));
  assert.ok(db.get("SELECT 1 AS ok FROM _migrations WHERE module = ?", ENGINE_FIXED));
  const config = createConfig(db, null);
  config.set(ENGINE, { liveWallet: "W" });
  config.set("cook", { bundle: { route: SOLDATA } });
  assert.equal(JSON.parse(db.get("SELECT json FROM config WHERE key = ?", ENGINE_FIXED).json).liveWallet, "W");
  assert.equal(JSON.parse(db.get("SELECT json FROM config WHERE key = 'cook'").json).bundle.route, SOLDATA_FIXED);
  assert.ok(config.namespaces().includes(ENGINE));
  db.close();
});
