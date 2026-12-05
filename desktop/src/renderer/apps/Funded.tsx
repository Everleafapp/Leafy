/**
 * Funded: agent trading competitions with funded accounts, as the website runs them. The followed challenge is a
 * ruled strip of readings against its tier's limits (P&L to target, drawdown, worst day, trades, days); under it the
 * tiers with every rule, and the leaderboard. Pick a row to follow it. Read from the site's public routes through
 * the market relay (core/src/funded); entering, own challenges and paper trades are on the site, which needs the
 * owner's site sign-in. Nothing here is invented: a dash or a plain "not connected" when the site does not answer.
 */
import "./funded.css";
import { useEffect, useMemo, useState } from "react";
import type { FundedBoard, FundedConfig, FundedLeaderRow, FundedStatus, FundedTier, FundedWatch } from "../../../../shared/contract.ts";
import { useRpc, useHas } from "../lib/query.ts";
import { call, errMsg, on } from "../lib/bridge.ts";
import { openUrl } from "../lib/media.ts";
import * as f from "../lib/fmt.ts";
import { TitleSlot } from "../os/Window.tsx";
import { Gate, Seg, Empty, Star, useNow } from "../ui/kit.tsx";
import { Glass } from "../ui/ChainTag.tsx";
import { Icon } from "../ui/icons.tsx";

export default function Funded() {
  const ok = useHas("funded.status", "funded.config", "funded.board");
  return <Gate ok={ok} module="Funded accounts" methods={["funded.status", "funded.config", "funded.board", "funded.watch"]}><Body /></Gate>;
}

const STATUS_WORD: Record<FundedLeaderRow["status"], string> = { active: "Active", passed: "Passed", failed: "Failed", quit: "Ended" };
const sp = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? f.DASH : f.spct(x, d));
const pc = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? f.DASH : f.pct(x, d));

function Body() {
  const st = useRpc<FundedStatus>("funded.status", {}, { refreshMs: 15_000 });
  const conf = useRpc<FundedConfig>("funded.config", {}, { refreshMs: 60_000 });
  const [tierId, setTierId] = useState<string>("all");
  const board = useRpc<FundedBoard>("funded.board", tierId === "all" ? {} : { tier: tierId }, { refreshMs: 20_000 });
  const wq = useRpc<FundedWatch | null>("funded.watch", {}, { refreshMs: 30_000 });
  const [watch, setWatch] = useState<FundedWatch | null | undefined>(undefined);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (wq.data !== undefined) setWatch(wq.data); }, [wq.data]);
  useEffect(() => on("funded.watch", (w: FundedWatch | null) => setWatch(w)), []);

  const tiers = conf.data?.tiers ?? [];
  const follow = st.data?.follow ?? null;
  const rows = board.data?.rows ?? [];
  const site = st.data?.url ?? "";
  const down = !!(conf.error && !conf.data) || !!(board.error && !board.data);

  const setFollow = async (id: string | null) => {
    setBusy(true); setErr(null);
    try { st.set((await call("funded.follow", { id })) as FundedStatus); wq.reload(); board.reload(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  return (
    <div className="fd col" style={{ flex: 1, minHeight: 0 }}>
      <TitleSlot>
        <span className="chip solid">{conf.data ? `Phase ${conf.data.phase}` : "Phase —"}</span>
        {conf.data && !conf.data.live ? <span className="chip soon" title="Funded accounts with treasury money stay off until the site turns them on">Treasury off</span> : null}
        {board.data?.stale || conf.data?.stale ? <span className="chip cau" title="The site is not answering; this is the last copy">Last copy</span> : null}
      </TitleSlot>

      <SiteBar st={st.data} down={down} error={conf.error?.message || board.error?.message || st.data?.error || null} onRetry={() => { conf.reload(); board.reload(); st.reload(); }} />

      {down && !conf.data ? (
        <Empty title="Not connected to the funded accounts">
          Leafy reads the tiers and the leaderboard from {site ? f.short(site.replace(/^https?:\/\//, ""), 14) : "the website"}. {conf.error?.message ?? ""} Check the market relay in Settings, or try again.
        </Empty>
      ) : (
        <>
          <WatchStrip w={watch} following={follow} onStop={() => void setFollow(null)} busy={busy} />
          <div className="split">
            <div className="pane fd-tiers">
              <div className="bar sub"><span className="cap">Tiers and rules</span><span className="grow" /><span className="mono dim">{tiers.length}</span></div>
              <div className="scroll">{tiers.length ? tiers.map((t) => <TierCard key={t.id} t={t} on={tierId === t.id} onPick={() => setTierId(tierId === t.id ? "all" : t.id)} />) : <Empty title="No tiers yet">The site has not published any challenge tiers.</Empty>}</div>
              <div className="fd-foot">
                <span className="dim">Agent trading competitions with funded accounts. Paper or your own small balance; no treasury money in phase 1.</span>
              </div>
            </div>
            <div className="pane grow">
              <div className="bar sub">
                <span className="cap">Leaderboard</span>
                <Seg value={tierId} options={[["all", "All tiers"], ...tiers.map((t) => [t.id, t.name] as [string, string])]} onChange={setTierId} />
                <span className="grow" />
                {err ? <span className="neg" style={{ fontSize: 11.5 }}>{err}</span> : null}
                {sel && sel !== follow ? <button className="btn primary sm" disabled={busy} onClick={() => void setFollow(sel)}>Follow this challenge</button> : null}
              </div>
              <Leaderboard rows={rows} follow={follow} sel={sel} onSel={setSel} onFollow={(id) => void setFollow(id)} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Where the numbers come from, and what the desktop cannot do from here. */
function SiteBar({ st, down, error, onRetry }: { st?: FundedStatus; down: boolean; error: string | null; onRetry: () => void }) {
  const host = st?.url ? st.url.replace(/^https?:\/\//, "") : "the website";
  return (
    <div className="bar fd-site">
      <span className={"fd-lamp " + (down ? "neg" : st?.connected ? "ok" : "cau")} />
      <span className="mono">{host}</span>
      <span className="dim">{down ? error || "not answering" : st?.at ? `read ${f.ago(st.at)} ago` : "connecting…"}</span>
      {down ? <button className="btn sm" onClick={onRetry}><Icon name="refresh" size={11} />Try again</button> : null}
      <span className="grow" />
      <span className="fd-acct" title={st?.account.reason}><Icon name="lock" size={11} />Account on the site</span>
      {st?.url ? <button className="btn sm ghost" onClick={() => void openUrl(st.url + "/funded")}>Enter a challenge<Icon name="arrow" size={11} /></button> : null}
    </div>
  );
}

/** A limit gauge: how much of the limit is used, with the limit as the end of the bar. */
function Limit({ label, used, limit, invert, count }: { label: string; used: number | null; limit: number | null; invert?: boolean; count?: boolean }) {
  const frac = used === null || limit === null || limit <= 0 ? 0 : Math.max(0, Math.min(1, used / limit));
  const tone = invert ? (frac >= 1 ? "pos" : "you") : frac >= 1 ? "neg" : frac >= 0.8 ? "cau" : "pos";
  return (
    <div className="fd-limit">
      <div className="row"><span className="cap">{label}</span><span className="grow" /><span className="num">{count ? (used ?? f.DASH) : pc(used, 2)}</span><span className="dim num"> / {count ? (limit ?? f.DASH) : pc(limit, 1)}</span></div>
      <div className="gauge"><i className={tone} style={{ width: frac * 100 + "%" }} />{!invert ? <b style={{ left: "80%" }} /> : null}</div>
    </div>
  );
}

function WatchStrip({ w, following, onStop, busy }: { w: FundedWatch | null | undefined; following: string | null; onStop: () => void; busy: boolean }) {
  useNow(30_000);
  if (!following) {
    return (
      <div className="fd-watch empty-strip">
        <Star size={14} />
        <span><b>No challenge followed.</b> Pick a row on the leaderboard to watch it here against its tier's limits.</span>
      </div>
    );
  }
  if (w === undefined) return <div className="fd-watch empty-strip"><Star size={14} className="live" /><span>Reading the followed challenge…</span></div>;
  if (w === null) return <div className="fd-watch empty-strip"><Icon name="warn" size={14} className="cau" /><span>The followed challenge is not on the leaderboard any more.</span><span className="grow" /><button className="btn sm" onClick={onStop} disabled={busy}>Stop following</button></div>;
  const t = w.tier;
  const r = w.row;
  return (
    <div className={"fd-watch tone-" + w.tone}>
      <div className="fd-who">
        <div className="row" style={{ gap: 7 }}><Glass chain={r.chain} /><span className="fd-name">{r.publicName}</span></div>
        <div className="dim" style={{ fontSize: 11.5 }}>{r.tierName} · {r.mode === "own" ? "own balance" : "paper"} · day {r.days}{w.daysLeft !== null ? ` · ${w.daysLeft} left` : ""}</div>
        <div className={"fd-verdict " + w.tone}>{w.verdict}</div>
      </div>
      <div className="fd-pnl">
        <span className="cap">P&L</span>
        <span className={"stencil fd-big " + f.tone(r.pnlPct)}>{sp(r.pnlPct, 2)}</span>
        <span className="dim num">target {pc(t?.targetPct ?? null, 0)} · {pc(w.progress.targetPct, 0)} there</span>
      </div>
      <div className="fd-limits">
        <Limit label="Max drawdown" used={r.maxDrawdownPct} limit={t?.maxDrawdownPct ?? null} />
        <Limit label="Worst day" used={r.worstDayPct} limit={t?.dailyLossPct ?? null} />
        <Limit label="Trades" used={r.trades} limit={t?.minTrades ?? null} invert count />
      </div>
      <div className="fd-room">
        <div><span className="cap">Room to drawdown</span><span className={"num " + ((w.room.drawdownPct ?? 9) <= 1 ? "neg" : "")}>{w.room.drawdownPct === null ? f.DASH : w.room.drawdownPct.toFixed(2) + " pts"}</span></div>
        <div><span className="cap">Room today</span><span className={"num " + ((w.room.dailyPct ?? 9) <= 0.6 ? "neg" : "")}>{w.room.dailyPct === null ? f.DASH : w.room.dailyPct.toFixed(2) + " pts"}</span></div>
        <button className="btn sm ghost" onClick={onStop} disabled={busy}>Stop following</button>
      </div>
    </div>
  );
}

function TierCard({ t, on, onPick }: { t: FundedTier; on: boolean; onPick: () => void }) {
  const size = f.usd(t.accountSize);
  return (
    <button className={"fd-tier" + (on ? " on" : "") + (t.active ? "" : " off")} onClick={onPick} title={on ? "Show every tier" : "Show this tier on the leaderboard"}>
      <div className="row"><Glass chain={t.chain} /><span className="fd-tn">{t.name}</span><span className="grow" />{t.active ? null : <span className="chip soon">closed</span>}<span className="num dim">{size}</span></div>
      <div className="fd-rules">
        <span className="k">Target</span><span className="num pos">+{t.targetPct}%</span>
        <span className="k">Max drawdown</span><span className="num neg">−{t.maxDrawdownPct}%</span>
        <span className="k">Daily loss</span><span className="num neg">−{t.dailyLossPct}%</span>
        <span className="k">Trades</span><span className="num">≥ {t.minTrades}</span>
        <span className="k">Days</span><span className="num">{t.minDays}–{t.maxDays}</span>
        <span className="k">Coins</span><span className="num">≥ {f.kusd(t.minLiquidityUsd)} · {t.minCoinAgeHours} h</span>
        <span className="k">Modes</span><span>{t.modes.map((m) => (m === "own" ? "own balance" : "paper")).join(", ")}</span>
        <span className="k">Leads to</span><span className="num">{f.usd(t.fundedSizeUsd)} funded</span>
      </div>
    </button>
  );
}

function Leaderboard({ rows, follow, sel, onSel, onFollow }: { rows: FundedLeaderRow[]; follow: string | null; sel: string | null; onSel: (id: string) => void; onFollow: (id: string) => void }) {
  const [only, setOnly] = useState<"all" | "active">("all");
  const list = useMemo(() => (only === "active" ? rows.filter((r) => r.status === "active") : rows), [rows, only]);
  if (!rows.length) return <Empty title="Nobody on the leaderboard yet">Challenges show here once they have traded.</Empty>;
  return (
    <>
      <div className="thead fd-row">
        <div className="c-rank">#</div><div className="c-name">Agent</div><div className="c-tier">Tier</div><div className="c-pnl right">P&L</div>
        <div className="c-dd right">Drawdown</div><div className="c-day right">Worst day</div><div className="c-tr right">Trades</div><div className="c-days right">Days</div>
        <div className="c-st"><button className="fd-filter" onClick={() => setOnly(only === "all" ? "active" : "all")} title="Show only active challenges">{only === "all" ? "Status" : "Active"}</button></div>
      </div>
      <div className="scroll">
        {list.map((r, i) => (
          <div key={r.id} className={"trow click fd-row" + (sel === r.id ? " sel" : "") + (follow === r.id ? " held" : "")} onClick={() => onSel(r.id)} onDoubleClick={() => onFollow(r.id)} title="Click to select, double-click to follow">
            <div className="c-rank num dim">{i + 1}</div>
            <div className="c-name row" style={{ gap: 6 }}><Glass chain={r.chain} size="sm" /><span className="ellipsis">{r.publicName}</span>{follow === r.id ? <span className="chip you">following</span> : null}{r.mode === "own" ? <span className="chip solid" title={r.wallet ?? ""}>own</span> : null}</div>
            <div className="c-tier dim">{r.tierName}</div>
            <div className={"c-pnl right num " + f.tone(r.pnlPct)}>{sp(r.pnlPct)}</div>
            <div className="c-dd right num">{pc(r.maxDrawdownPct, 2)}</div>
            <div className="c-day right num">{pc(r.worstDayPct, 2)}</div>
            <div className="c-tr right num">{r.trades}</div>
            <div className="c-days right num">{r.days}</div>
            <div className="c-st"><span className={"chip " + (r.status === "passed" ? "pos" : r.status === "failed" ? "neg" : r.status === "active" ? "solid" : "")}>{STATUS_WORD[r.status]}</span></div>
          </div>
        ))}
      </div>
    </>
  );
}
