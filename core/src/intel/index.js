/**
 * intel — signals from outside the chain: the KOLscan leaderboard and X.
 *
 *   ctx.services.intel.kol   wallets(), get(address), refresh(), leaderboard()
 *   ctx.services.intel.x     available(), account(handle), mentions(query, sinceSec)
 *
 * Both only make outbound HTTPS requests. Nothing here listens.
 */
import { createKol } from "./kol.js";
import { createX } from "./x.js";

const KOL_EVERY_MS = 30 * 60_000;

export async function register(ctx) {
  const { db, bus, config, keys, rpc, RpcError } = ctx;
  const log = ctx.log.child("intel");
  config.define("kol", { autoRefresh: true });

  // The wallet tracker loads after intel, so its list is looked up at call time.
  const trackedSet = async () => new Set(rpc.has("wallets.list") ? (await rpc.call("wallets.list", { status: "all" })).map((w) => w.address) : []);

  const kol = createKol({ db, bus, log, think: ctx.think, trackedSet });
  const x = createX({ db, bus, config, keys, log, think: ctx.think });
  ctx.services.intel = { kol, x };

  // the board is open: an old list is fetched again in the background (this answer is the stored one)
  rpc.handle("kol.leaderboard", (p) => { if (config.get("kol").autoRefresh !== false && Date.now() - kol.lastAt() > KOL_EVERY_MS) kol.refresh().catch(() => {}); return kol.leaderboard(p || {}); });
  rpc.handle("kol.refresh", async () => { try { return await kol.refresh(); } catch (e) { throw new RpcError("E_UPSTREAM", e.message); } });
  rpc.handle("kol.status", () => ({ at: kol.lastAt(), ...(kol.lastError() ? { lastError: kol.lastError() } : {}) }));

  rpc.handle("x.feed", (p) => x.feed(p || {}));
  rpc.handle("x.watches", () => x.watches());
  rpc.handle("x.watch.add", (p) => { try { return x.addWatch(p || {}); } catch (e) { throw new RpcError("E_BAD_REQUEST", e.message); } });
  rpc.handle("x.watch.remove", ({ id }) => x.removeWatch(id));
  rpc.handle("x.account", ({ handle }) => x.account(handle));
  rpc.handle("x.status", () => x.status());
  rpc.handle("x.search", async ({ query, sinceSec }) => (await x.mentions(query, sinceSec)) || { count: 0, posts: [] });
  rpc.handle("x.poll", async () => ({ fresh: await x.pollOnce() }));

  // The KOL list feeds the Feed (auto-tracked wallets) and the KOL board. It is fetched only
  // while one of them is in use: the Feed is running, or the board was asked for and is old.
  // Nothing is fetched while Leafy sits idle.
  let timer = null;
  const inUse = () => { try { return !!ctx.services.engine?.active?.(); } catch { return false; } };
  const stale = () => Date.now() - kol.lastAt() > KOL_EVERY_MS;
  const kolTick = async () => { if (config.get("kol").autoRefresh !== false && inUse() && stale()) { try { await kol.refresh(); } catch { /* logged in kol.js */ } } };
  ctx.services.intel.wake = () => { if (config.get("kol").autoRefresh !== false && stale()) kol.refresh().catch(() => {}); };
  return {
    start() {
      timer = setInterval(kolTick, 60_000); timer.unref?.(); // a local check each minute; a fetch only when in use and old
      x.start();
    },
    stop() { clearInterval(timer); x.stop(); },
  };
}
