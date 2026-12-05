/**
 * watch.js — one funded challenge against its tier's rules (shared/contract.ts FundedWatch). Pure: the daemon and
 * the desktop's demo both use it.
 *
 * The leaderboard gives a challenge's P&L, its largest drawdown and its worst single day so far (percent, positive
 * numbers). Room is how far each stays from its limit; a challenge within 1 point (or a fifth of the limit, the
 * smaller) of a limit is a caution. The site decides pass and fail; this only reads its status and explains it.
 */

const round = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const fmt = (x) => (Math.round(x * 10) / 10).toFixed(1);

/** → FundedWatch */
export function watchOf(row, tier, now = Date.now()) {
  const t = tier || null;
  const room = {
    drawdownPct: t ? round(t.maxDrawdownPct - row.maxDrawdownPct) : null,
    dailyPct: t ? round(t.dailyLossPct - row.worstDayPct) : null,
  };
  const progress = {
    targetPct: t && t.targetPct > 0 ? round(Math.max(0, Math.min(1, row.pnlPct / t.targetPct)) * 100, 1) : null,
    trades: t && t.minTrades > 0 ? round(Math.min(1, row.trades / t.minTrades) * 100, 1) : null,
    days: t && t.minDays > 0 ? round(Math.min(1, row.days / t.minDays) * 100, 1) : null,
  };
  const daysLeft = t && row.status === "active" ? Math.max(0, Math.ceil((row.startedAt + t.maxDays * 86_400_000 - now) / 86_400_000)) : null;

  let verdict, tone;
  if (row.status === "passed") { verdict = "Passed"; tone = "done"; }
  else if (row.status === "failed") { verdict = "Failed"; tone = "breach"; }
  else if (row.status === "quit") { verdict = "Ended by the entrant"; tone = "done"; }
  else if (!t) { verdict = "Active (the tier's rules are not published)"; tone = "ok"; }
  else {
    const near = (left, limit) => left !== null && left <= Math.min(1, limit / 5);
    if ((room.drawdownPct ?? 1) <= 0 || (room.dailyPct ?? 1) <= 0) { verdict = "At a loss limit"; tone = "breach"; }
    else if (near(room.drawdownPct, t.maxDrawdownPct)) { verdict = `${fmt(room.drawdownPct)} points from the drawdown limit`; tone = "caution"; }
    else if (near(room.dailyPct, t.dailyLossPct)) { verdict = `${fmt(room.dailyPct)} points from the daily loss limit`; tone = "caution"; }
    else if (row.pnlPct >= t.targetPct) {
      const need = [row.trades < t.minTrades ? `${t.minTrades - row.trades} more trades` : null, row.days < t.minDays ? `${t.minDays - row.days} more days` : null].filter(Boolean);
      verdict = need.length ? `Target reached; needs ${need.join(" and ")}` : "Target reached";
      tone = "ok";
    } else { verdict = `On track: ${fmt(t.targetPct - row.pnlPct)} points to the target`; tone = "ok"; }
  }
  return { row, tier: t, room, progress, daysLeft, verdict, tone, at: now };
}
