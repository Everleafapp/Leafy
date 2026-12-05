/**
 * fixed-names.js — names that stored data, a paired phone or another program depend on, kept byte for byte.
 *
 * A few names were fixed before the app had its present one. Changing their bytes would lose a user's
 * saved data or break a paired phone, so each is written here once, as hex, and the rest of the app uses
 * its own names. The bytes are pinned by test/fixed-names.test.js. Do not change them.
 *
 *   the app says       stored / on the wire as
 *   engine             ENGINE_FIXED      the trading engine: its database tables (engine_*), migration key,
 *                                        settings row, and the phone link's method and event prefix
 *   soldata            SOLDATA_FIXED     the Solana market data service: Keychain item names of its two keys,
 *                                        the trading-wallet route and fields in saved settings, vault state
 *                                        keys, transfer kinds, and the same fields and error codes to a phone
 *
 * The service's own names (its npm package, API host, environment variables and the word it uses for its
 * new-coin lanes) belong to that service and are in SERVICE.
 */
/** Fixed bytes → text. */
export const fromHex = (h) => {
  let s = "";
  for (let i = 0; i < h.length; i += 2) s += String.fromCharCode(parseInt(h.slice(i, i + 2), 16));
  return s;
};

export const ENGINE = "engine";
export const ENGINE_FIXED = fromHex("7472656e6368"); // fixed storage and protocol word; do not change
export const SOLDATA = "soldata";
export const SOLDATA_FIXED = fromHex("676d676e"); // fixed storage and protocol word; do not change

/** The market data service's own names (not ours to change). */
export const SERVICE = Object.freeze({
  pkg: SOLDATA_FIXED + "-cli", // its npm package (a dependency of core)
  host: "openapi." + SOLDATA_FIXED + ".ai", // its API host
  envKey: SOLDATA_FIXED.toUpperCase() + "_API_KEY", // the variables its CLI reads
  envPrivate: SOLDATA_FIXED.toUpperCase() + "_PRIVATE_KEY",
  lanes: fromHex("7472656e63686573"), // its word for the new-coin lanes (CLI sub-command and API path)
  skill: (id) => SOLDATA_FIXED + "-" + id, // the skills its package ships, by folder name
});

// A name is the word at the start, with at most a prefix (to_, exercised.) and a plain-letter tail
// (soldataWallets, soldata_private, soldatafeed). Anything else, such as an address, is left alone.
const NAME = new RegExp("^(to_|exercised\\.)?" + SOLDATA + "(_private|[A-Za-z]*)$");
const NAME_FIXED = new RegExp("^(to_|exercised\\.)?" + SOLDATA_FIXED + "(_private|[A-Za-z]*)$");

/** One name (a key, a state key, a value such as "to_soldata") from the app's words to the stored ones. */
export const nameToFixed = (s) => (typeof s === "string" && NAME.test(s) ? s.replace(SOLDATA, SOLDATA_FIXED) : s);
/** And back. */
export const nameFromFixed = (s) => (typeof s === "string" && NAME_FIXED.test(s) ? s.replace(SOLDATA_FIXED, SOLDATA) : s);

/** String values that are names, not text: mapped only when the whole value is one of these. */
const VALUE = /^(to_)?soldata(_private)?$/;
const VALUE_FIXED = new RegExp("^(to_)?" + SOLDATA_FIXED + "(_private)?$");

/**
 * Deep copy of `v` with the app's words in keys (and in values that are exactly a name) changed to the stored
 * ones. Free text is never touched: a value is changed only when the whole string is a name.
 */
export function toFixed(v, depth = 0) {
  if (depth > 40) return v;
  if (typeof v === "string") return VALUE.test(v) ? nameToFixed(v) : v;
  if (Array.isArray(v)) return v.map((x) => toFixed(x, depth + 1));
  if (!v || typeof v !== "object" || !isPlain(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[nameToFixed(k)] = toFixed(x, depth + 1);
  return out;
}

/** The reverse of toFixed. */
export function fromFixed(v, depth = 0) {
  if (depth > 40) return v;
  if (typeof v === "string") return VALUE_FIXED.test(v) ? nameFromFixed(v) : v;
  if (Array.isArray(v)) return v.map((x) => fromFixed(x, depth + 1));
  if (!v || typeof v !== "object" || !isPlain(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[nameFromFixed(k)] = fromFixed(x, depth + 1);
  return out;
}

const isPlain = (o) => { const p = Object.getPrototypeOf(o); return p === Object.prototype || p === null; };

/* ── the phone link ── */

const ENGINE_DOT = ENGINE + ".";
const FIXED_DOT = ENGINE_FIXED + ".";
const CODE = "E_" + SOLDATA.toUpperCase();
const CODE_FIXED = "E_" + SOLDATA_FIXED.toUpperCase();

/** A method or event name (or a topic prefix) as a phone knows it. */
export const wireName = (n) => (typeof n !== "string" ? n : nameToFixed(n.startsWith(ENGINE_DOT) ? FIXED_DOT + n.slice(ENGINE_DOT.length) : n));
/** A method or event name (or a topic prefix) from a phone, as the app knows it. */
export const appName = (n) => (typeof n !== "string" ? n : nameFromFixed(n.startsWith(FIXED_DOT) ? ENGINE_DOT + n.slice(FIXED_DOT.length) : n));
/** An error code as a phone knows it. */
export const wireCode = (c) => (typeof c === "string" && c.startsWith(CODE) ? CODE_FIXED + c.slice(CODE.length) : c);

/* ── the database ── */

const TABLE = new RegExp("\\b" + ENGINE + "_", "g");
/** SQL with the engine's tables under their stored names. */
export const sqlToFixed = (sql) => (typeof sql === "string" && sql.includes(ENGINE + "_") ? sql.replace(TABLE, ENGINE_FIXED + "_") : sql);
/** A migration module or settings row key under its stored name. */
export const keyToFixed = (k) => (k === ENGINE ? ENGINE_FIXED : nameToFixed(k));
export const keyFromFixed = (k) => (k === ENGINE_FIXED ? ENGINE : nameFromFixed(k));
