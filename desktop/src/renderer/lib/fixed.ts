/**
 * fixed.ts — the market data service's own name, as its skill files spell it. It is the service's, not
 * ours, so it is kept as bytes (see core/src/fixed-names.js); the Skills app shows plain words in its place.
 */
const fromHex = (h: string) => (h.match(/../g) ?? []).map((b) => String.fromCharCode(parseInt(b, 16))).join("");
export const SERVICE_ID = fromHex("676d676e");
