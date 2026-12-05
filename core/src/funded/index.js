/**
 * funded — funded agent accounts: agent trading competitions run by the website (shared/contract.ts, "Funded agent
 * accounts"). Leafy reads the site's public routes through the market relay (client.js): the tiers and their
 * rules, the leaderboard, and one challenge the owner follows, checked against its tier's limits (watch.js).
 *
 * Nothing here trades or signs. The account routes (own challenges, entering, paper trades) need a site sign-in,
 * which the desktop does not hold; funded.status says so in `account`, and the Funded screen sends the owner to the
 * site for those.
 *
 * Settings (namespace "funded"): follow (a challenge id from the leaderboard; blank = none).
 * RPC: funded.status, funded.config, funded.board, funded.follow, funded.watch. Event: funded.watch.
 */
import { createFundedClient, FundedError } from "./client.js";
import { resolveBaseUrl } from "../market/client.js";
import { watchOf } from "./watch.js";

export const FUNDED_DEFAULTS = { follow: "", refreshSec: 30 };
const ACCOUNT = {
  linked: false,
  reason: "Entering a challenge, your own challenges and paper trades are on the website: they need your site sign-in, which Leafy does not hold.",
};
const CHALLENGE_ID = /^[A-Za-z0-9_-]{6,64}$/;

export async function register(ctx) {
  const { rpc, RpcError, config, bus } = ctx;
  const log = ctx.log.child ? ctx.log.child("funded") : ctx.log;
  config.define("funded", FUNDED_DEFAULTS);
  const cfg = () => config.get("funded");
  config.describe?.("funded", {
    title: "Funded accounts", group: "Trading", order: 7,
    fields: [
      { key: "follow", label: "Followed challenge", type: "text", advanced: true, help: "A challenge id from the leaderboard. Leafy shows it against its tier's limits. Pick one in the Funded app." },
      { key: "refreshSec", label: "Refresh", type: "number", min: 10, max: 600, step: 5, unit: "s", advanced: true, help: "How often the followed challenge is read again while the agent runs." },
    ],
  });

  const base = () => resolveBaseUrl({ setting: config.get("market")?.baseUrl, relayUrl: config.get("remote")?.relayUrl });
  const client = createFundedClient({ baseUrl: () => base().url, userAgent: `Leafy-agent/${ctx.version || "0"}` });
  const E = (e) => (e instanceof FundedError ? new RpcError(e.code === "E_BAD" ? "E_BAD_REQUEST" : e.code, e.message) : e);
  const wrap = (fn) => async (p = {}, meta = {}) => { try { return await fn(p || {}, meta); } catch (e) { throw E(e); } };

  const status = () => {
    const b = base(), c = client.status();
    return { url: b.url, from: b.from, connected: !!c.okAt && !c.error, at: c.okAt, error: c.error, account: ACCOUNT, follow: cfg().follow || null };
  };

  /** The followed challenge from the leaderboard, with its tier's rules. null when none is followed or it is gone. */
  async function watch(fresh = false) {
    const id = cfg().follow;
    if (!id) return null;
    const [conf, board] = await Promise.all([client.config({ fresh }), client.board({ fresh })]);
    const row = board.rows.find((r) => r.id === id);
    if (!row) return null;
    const tier = conf.tiers.find((t) => t.name === row.tierName) || null;
    return watchOf(row, tier);
  }

  rpc.handle("funded.status", () => status());
  rpc.handle("funded.config", wrap(({ refresh }) => client.config({ fresh: refresh === true })));
  rpc.handle("funded.board", wrap(({ tier, refresh }) => client.board({ tier, fresh: refresh === true })));
  rpc.handle("funded.watch", wrap(({ refresh }) => watch(refresh === true)));
  rpc.handle("funded.follow", wrap(async ({ id }) => {
    if (id !== null && id !== undefined && id !== "" && !CHALLENGE_ID.test(String(id))) throw new RpcError("E_BAD_REQUEST", "That is not a challenge id.");
    config.set("funded", { follow: id ? String(id) : "" });
    poll();
    return status();
  }));

  // While a challenge is followed, read it again now and then and tell the desktop (and anything else listening).
  let timer = null, last = "", stopped = false;
  async function poll() {
    clearTimeout(timer);
    if (cfg().follow) {
      try {
        const w = await watch(true);
        const sig = JSON.stringify(w && { ...w, at: 0 });
        if (sig !== last) { last = sig; bus.emit("funded.watch", w); }
      } catch (e) { log.debug?.("funded: " + (e?.message || e)); }
    }
    if (stopped) return;
    timer = setTimeout(poll, Math.max(10, Math.min(600, Number(cfg().refreshSec) || 30)) * 1000);
    timer.unref?.();
  }
  return {
    start: () => { timer = setTimeout(poll, 3000); timer.unref?.(); },
    stop: () => { stopped = true; clearTimeout(timer); },
  };
}
