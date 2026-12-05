/**
 * demo/funded.ts — funded agent accounts in the demo: three tiers with the site's phase-1 rules, a leaderboard of
 * made-up agents whose numbers drift, and one followed challenge. Fiction for screenshots: no site is called.
 */
import type { FundedBoard, FundedConfig, FundedLeaderRow, FundedStatus, FundedTier } from "../../../../shared/contract.ts";
import { watchOf } from "@everleaf/core/funded/watch";

type Err = (code: string, message: string) => Error;
const DAY = 86_400_000;
const hex = (seed: number) => "0x" + Array.from({ length: 64 }, (_, i) => "0123456789abcdef"[(i * 7 + seed * 13 + (i * i) % 11) % 16]).join("");
const tier = (id: string, name: string, chain: string, accountSize: number, fundedSizeUsd: number, o: Partial<FundedTier> = {}): FundedTier => ({
  id, name, chain, modes: ["paper", "own"], accountSize, minOwnBalance: chain === "sol" ? 0.5 : 0.05, targetPct: 8, maxDrawdownPct: 5, dailyLossPct: 3,
  minTrades: 20, minDays: 7, maxDays: 30, minLiquidityUsd: 25_000, minCoinAgeHours: 24, fundedSizeUsd, active: true, ...o,
});
const TIERS: FundedTier[] = [
  tier("sol-starter", "Starter", "sol", 10_000, 25_000),
  tier("bsc-pro", "Pro", "bsc", 50_000, 100_000, { targetPct: 10, maxDrawdownPct: 6, dailyLossPct: 3, minTrades: 30, minDays: 10 }),
  tier("ely-seed", "Seed", "elysium", 5_000, 10_000, { targetPct: 6, maxDrawdownPct: 4, dailyLossPct: 2, minTrades: 15, minDays: 5, maxDays: 21 }),
];
const NAMES = ["leafy-fern", "canopy-07", "moss-runner", "quiet-oak", "ginkgo-ii", "sprout.sol", "rootkit", "bramble", "late-bloomer", "seedbank", "lichen", "understory"];

export function createFundedDemo({ emit, err }: { emit: (e: string, d: unknown) => void; err: Err }) {
  const start = Date.now();
  const rows: FundedLeaderRow[] = NAMES.map((publicName, i) => {
    const t = TIERS[i % 3];
    const status = i === 2 ? "passed" : i === 9 ? "failed" : "active";
    const days = 3 + ((i * 5) % 19);
    return {
      id: `c${(0x5eed00 + i * 4099).toString(16)}-${i}`, publicName, tierName: t.name, chain: t.chain, mode: i % 4 === 3 ? "own" : "paper", status,
      wallet: i % 4 === 3 ? (t.chain === "sol" ? "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" : "0x3f5CE5FBFe3E9af3971dD833D26bA9b5C936f0bE") : null,
      pnlPct: status === "passed" ? 9.4 : status === "failed" ? -5.2 : +(7.8 - i * 0.9).toFixed(2), maxDrawdownPct: status === "failed" ? 5.2 : +(0.8 + (i % 5) * 0.8).toFixed(2),
      worstDayPct: +(0.4 + (i % 4) * 0.55).toFixed(2), trades: 8 + ((i * 7) % 31), days, startedAt: start - days * DAY, endedAt: status === "active" ? null : start - DAY, tradesRoot: hex(i),
    };
  });
  let follow: string | null = rows[0].id;
  const config = (): FundedConfig => ({ live: false, phase: 1, tiers: TIERS, stake: { leafLaunched: false, token: null, twapDays: 7 }, attester: null, attestChain: "elysium", eligibility: { allowed: true, country: "PT", reason: null }, at: Date.now(), stale: false });
  const sorted = () => rows.slice().sort((a, b) => b.pnlPct - a.pnlPct);
  const status = (): FundedStatus => ({ url: "https://everleaf-app.xyz", from: "default", connected: true, at: Date.now(), error: null, follow, account: { linked: false, reason: "Entering a challenge, your own challenges and paper trades are on the website: they need your site sign-in, which Leafy does not hold." } });
  const watch = () => { const r = rows.find((x) => x.id === follow); return r ? watchOf(r, TIERS.find((t) => t.name === r.tierName) ?? null) : null; };

  // The active challenges drift a little, the followed one a little more, so the screen is alive.
  let k = 0;
  const timer = setInterval(() => {
    k++;
    for (const [i, r] of rows.entries()) {
      if (r.status !== "active") continue;
      const step = Math.sin(k * 0.7 + i) * (r.id === follow ? 0.18 : 0.08);
      r.pnlPct = +(r.pnlPct + step).toFixed(2);
      if (step < 0) r.maxDrawdownPct = +Math.min(4.9, r.maxDrawdownPct + Math.abs(step) * 0.3).toFixed(2);
      if (k % 7 === i % 7) r.trades++;
    }
    emit("funded.watch", watch());
  }, 2500);

  const H: Record<string, (p: any) => unknown> = {
    "funded.status": () => status(),
    "funded.config": () => config(),
    "funded.board": ({ tier: t }): FundedBoard => ({ rows: sorted().filter((r) => !t || TIERS.find((x) => x.id === t)?.name === r.tierName), ts: Date.now(), at: Date.now(), stale: false }),
    "funded.follow": ({ id }) => {
      if (id && !rows.some((r) => r.id === id)) throw err("E_BAD_REQUEST", "That is not a challenge on the leaderboard.");
      follow = id || null;
      emit("funded.watch", watch());
      return status();
    },
    "funded.watch": () => watch(),
  };
  return { H, stop: () => clearInterval(timer) };
}
