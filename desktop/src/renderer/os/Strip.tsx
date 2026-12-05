/**
 * Strip.tsx — the two bars of the shell. The command bar (top): the mark and name, the command
 * field, the chain picker (all 15, Elysium first), the auto trader's chain, mode, notices that light
 * only for real conditions, master switches and a guarded close-all. The status bar (bottom): link,
 * mode, chain, tape, lock, equity, open P&L, goal, the agent's state, layouts and the clock.
 */
import { useEffect, useRef, useState } from "react";
import { useCell, useSel } from "../lib/store.ts";
import { link, sys, keys, security, portfolio, engine, openPos, tokens, approvals, voiceState, has, methods, evRate, applyChain, agent, thoughts, prefs } from "../lib/live.ts";
import { call, errMsg, errCode } from "../lib/bridge.ts";
import { useChain, CHAIN_INFO } from "../lib/chain.ts";
import type { ChainId, ChainState, ChainSetParams } from "../../types/desktop.ts";
import * as f from "../lib/fmt.ts";
import { Icon } from "../ui/icons.tsx";
import { Switch, useNow, Tally, Star } from "../ui/kit.tsx";
import { Glass, ChainPicker } from "../ui/ChainTag.tsx";
import { useMarketView, marketInfo } from "../lib/market.ts";
import { ApprovalCard } from "../ui/Approval.tsx";
import { open as openApp, PRESETS, applyPreset } from "./wm.ts";
import { paletteOpen } from "./Palette.tsx";
import { SpacePill } from "./SpacePill.tsx";
import { spaceUi } from "./spaces.ts";
import { markDay, markNight } from "./brand.ts";
import { MOD, ALT } from "./platform.ts";

function ModeSwitch() {
  const pf = useCell(portfolio);
  const s = useCell(sys);
  const mode = pf?.mode ?? s?.mode ?? "paper";
  const [guard, setGuard] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canArm = has("trade.arm");
  const ch = useChain();
  const arm = async (m: "paper" | "live") => {
    setBusy(true); setErr(null);
    try {
      await call("trade.arm", m === "live" ? { mode: "live", confirm: phrase } : { mode: "paper" });
      if (s) sys.set({ ...s, mode: m });
      setGuard(false); setPhrase("");
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  if (mode === "live") {
    return (
      <div className="grp">
        <div className="ann neg" title="Live trading is armed: real orders">Live<small>armed</small></div>
        <button className="btn" onClick={() => arm("paper")} disabled={busy} title="Disarm: back to paper">Disarm</button>
      </div>
    );
  }
  if (!ch.liveAllowed) {
    return (
      <div className="grp" title={`Paper only on ${ch.info.short} for now: live trading works on Solana only. Switch the chain to Solana to arm live.`}>
        <div className="gs"><span className="cap">Mode</span><span className="mode-word">Paper</span></div>
        <div className="ann info">Paper only<small>on {ch.info.short} for now</small></div>
      </div>
    );
  }
  return (
    <div className="grp" style={{ position: "relative" }}>
      <div className="gs"><span className="cap">Mode</span><span className="mode-word">Paper</span></div>
      <div className={"guard mode" + (guard ? " open" : "")} title="Arm live trading (guarded)">
        <div className="lbl" style={{ color: "var(--mute)" }}>Live<small>guarded</small></div>
        <button className="cover" aria-label="Lift guard to arm live" onClick={() => { setGuard(true); setErr(null); }} disabled={!canArm} />
      </div>
      {guard ? (
        <div className="pop" style={{ top: 40, left: 0, width: 300 }} onKeyDown={(e) => e.key === "Escape" && setGuard(false)}>
          <span className="cap neg">Arm live trading</span>
          <div style={{ fontSize: 12, color: "var(--text2)", lineHeight: 1.45, marginBottom: 8 }}>Real orders, real {ch.unit} on {ch.info.name}. Needs a Solana trading key. Type <b className="mono">ARM LIVE</b> to confirm.</div>
          <form className="row" onSubmit={(e) => { e.preventDefault(); arm("live"); }}>
            <input className="input mono grow" autoFocus value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="ARM LIVE" spellCheck={false} />
            <button className="btn danger" disabled={busy || phrase !== "ARM LIVE"}>Arm</button>
            <button type="button" className="btn ghost" onClick={() => setGuard(false)}>Cancel</button>
          </form>
          {err ? <div className="neg" style={{ marginTop: 6, fontSize: 11.5 }}>{err}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** The chain on screen: one dropdown with all 15, Elysium first. It sets what the Feed, the lanes, the coin pages and the Launch app show. */
function ChainView() {
  const mv = useMarketView();
  const ms = useCell(methods);
  if (!ms?.has("market.view.get")) return null;
  return (
    <div className="grp" data-everleaf-target="btn:chain">
      <div className="gs">
        <span className="cap">Chain</span>
        <ChainPicker value={mv.view} onChange={(c) => void mv.set(c)} size="sm" note={(c) => (c.direct ? { text: "direct feed" } : c.rank ? null : { text: "coin pages" })} />
      </div>
    </div>
  );
}

/**
 * The auto trader's chain. The rule-based trader reads a chain directly, and today that is
 * BNB Chain or Solana. Elysium is listed first and marked as coming online: its trader starts
 * when the Everleaf contracts are deployed there (until then Elysium trades on paper from the Feed).
 */
function TraderChain() {
  const ch = useChain();
  const ms = useCell(methods);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ busy: boolean; text: string } | null>(null);
  const can = !!ms?.has("chain.set");
  useEffect(() => { setErr(null); }, [ch.trade]);
  if (!ms?.has("chain.get")) return null;
  const set = async (p: ChainSetParams) => {
    setBusy(true); setErr(null);
    try { applyChain((await call("chain.set", p as Record<string, unknown>)) as ChainState); if (p.trade) setOpen(false); }
    catch (e) { setErr({ busy: errCode(e) === "E_BUSY", text: errMsg(e) }); }
    finally { setBusy(false); }
  };
  const other: ChainId = ch.trade === "bsc" ? "sol" : "bsc";
  const opts: [ChainId, string][] = [["bsc", "Four.meme and Flap launches · paper only"], ["sol", "pump.fun launches · paper, live once armed"]];
  return (
    <div className="grp w-sm" style={{ position: "relative" }} data-everleaf-target="btn:trader-chain">
      <button className="gs trader-sw" onClick={() => { setOpen((v) => !v); setErr(null); }} title={`The auto trader works on ${ch.info.name} (${ch.unit}). Click to change.`}>
        <span className="cap">Auto trader</span>
        <span className="v row" style={{ gap: 4 }}><Glass chain={ch.trade} />{ch.watchOther ? <Glass chain={other} size="sm" title={`Also watching ${CHAIN_INFO[other].name}`} /> : null}</span>
      </button>
      {open ? (
        <div className="pop" style={{ top: 46, left: 0, width: 320 }} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <span className="cap">The auto trader works on</span>
          <div className="col" style={{ gap: 4 }}>
            <button className="chain-opt" disabled title="The Elysium trader starts once the Everleaf contracts are deployed there">
              <Glass chain="elysium" size="lg" />
              <span className="grow">Elysium<small>Coming online. Until then, trade Elysium coins on paper from the Feed.</small></span>
              <span className="chip cau">soon</span>
            </button>
            {opts.map(([id, sub]) => (
              <button key={id} className={"chain-opt" + (ch.trade === id ? " on" : "")} disabled={busy || !can || ch.trade === id} onClick={() => void set({ trade: id })}>
                <Glass chain={id} size="lg" />
                <span className="grow">{CHAIN_INFO[id].name}<small>{sub}</small></span>
                {ch.trade === id ? <span className="chip pos">now</span> : null}
              </button>
            ))}
          </div>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <Switch on={ch.watchOther} disabled={busy || !can} onChange={(v) => void set({ watchOther: v })} title="Watch only: the trader enters coins on its own chain" />
            <span style={{ fontSize: 12, color: "var(--text2)" }}>Also show {CHAIN_INFO[other].name} launches</span>
          </div>
          <div style={{ fontSize: 11, color: "var(--dim)", lineHeight: 1.45, marginTop: 8 }}>Each chain keeps its own paper balance, so {CHAIN_INFO.bsc.native} and {CHAIN_INFO.sol.native} never mix. Switching needs no open positions and live trading disarmed.</div>
          {err ? <div className={err.busy ? "cau" : "neg"} style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.4 }}>{err.text}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

function CloseAll() {
  const open = useCell(openPos);
  const [armed, setArmed] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const n = open.size;
  const lift = () => { setArmed(true); setMsg(null); if (t.current) clearTimeout(t.current); t.current = setTimeout(() => setArmed(false), 4000); };
  const fire = async () => {
    setArmed(false);
    const ids = [...open.keys()];
    const res = await Promise.allSettled(ids.map((id) => call("trade.close", { id })));
    const bad = res.filter((r) => r.status === "rejected").length;
    setMsg(bad ? `${bad} of ${ids.length} failed` : `closed ${ids.length}`);
    setTimeout(() => setMsg(null), 4000);
  };
  return (
    <div className="grp">
      <div className={"guard" + (armed ? " open" : "")} title={n ? `Close all ${n} open positions (guarded)` : "Nothing open"}>
        {armed ? <button className="act neg" onClick={fire}>Close {n}</button> : <div className="lbl" style={{ color: n ? "var(--text2)" : "var(--mute)" }}>Close all<small>{msg ?? (n ? `${n} open` : "none open")}</small></div>}
        {!armed ? <button className="cover" onClick={lift} disabled={!n || !has("trade.close")} aria-label="Lift guard: close all" /> : null}
      </div>
    </div>
  );
}

function Cautions() {
  const k = useCell(keys);
  const tr = useCell(engine);
  const sec = useCell(security);
  const ap = useCell(approvals);
  const ms = useCell(methods);
  const stalled = useSel(openPos, (m) => [...m.values()].filter((p) => {
    const t = tokens.get().map.get(p.mint);
    return t && (t.flags.includes("FEES_STALL") || t.fees.growth < 0.7);
  }).map((p) => "$" + p.symbol).join(" "));
  const [showAp, setShowAp] = useState(false);
  const engineOn = !!ms?.has("engine.status");
  const lag = tr?.lagMs ?? 0;
  const rpcBad = engineOn && tr && (tr.running && (lag > 1500 || !tr.sources.rpc));
  const high = ap.some((a) => a.risk === "high");
  useEffect(() => { if (!ap.length) setShowAp(false); }, [ap.length]);
  return (
    <div className="grp" style={{ position: "relative" }}>
      <div className="cautions">
        <div className={"ann" + (stalled ? " cau" : "")} title={stalled ? "Fees stalling on held: " + stalled : "Fees growing on every held coin"}>Fee stall</div>
        <div className={"ann" + (rpcBad ? (lag > 4000 ? " neg" : " cau") : "")} title={engineOn ? `Tape lag ${lag} ms${tr?.rpcHost ? " · RPC " + tr.rpcHost : ""}` : "Engine module offline"}>RPC lag</div>
        <div className={"ann" + (k.soldata === false ? " cau" : "")} title={k.soldata ? "Solana data key present" : "No Solana data key: market data enrichment and live Solana swaps unavailable"}>Data key</div>
        <div className={"ann" + (k.x_bearer === false ? " cau" : "")} title={k.x_bearer ? "X key present" : "No X bearer: X tracker idle"}>X key</div>
        <div className={"ann click" + (ap.length ? (high ? " neg blink" : " cau blink") : "")} title={ap.length ? "The agent is waiting for your approval" : "No approvals pending"} onClick={() => ap.length && setShowAp((v) => !v)}>Approve{ap.length ? ` ${ap.length}` : ""}</div>
        <div className={"ann click" + (sec && !sec.ok ? " neg" : "")} title={sec ? sec.checks.filter((c) => !c.ok).map((c) => c.label).join(", ") || "All security checks pass" : "Security not checked yet"} onClick={() => openApp("security")}>Sec fail</div>
      </div>
      {showAp && ap.length ? (
        <div className="pop" style={{ top: 44, right: 0, width: 420, display: "flex", flexDirection: "column", gap: 8 }}>
          {ap.map((a) => <ApprovalCard key={a.id} a={a} />)}
        </div>
      ) : null}
    </div>
  );
}

function Masters() {
  const tr = useCell(engine);
  const vs = useCell(voiceState);
  const ms = useCell(methods);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); setTimeout(() => setErr(null), 5000); } finally { setBusy(""); }
  };
  const tOn = !!tr?.running;
  const vOn = vs.state !== "off";
  return (
    <div className="grp" style={{ gap: 12, position: "relative" }}>
      <div className="col" style={{ gap: 4 }}>
        <span className="cap sm">Engine</span>
        <Switch on={tOn} disabled={!ms?.has("engine.start") || busy === "t"} title={ms?.has("engine.start") ? (tOn ? "Stop the engine" : "Start the engine") : "Engine module offline"}
          onChange={(v) => run("t", async () => engine.set(await call(v ? "engine.start" : "engine.stop", {}) as never))} />
      </div>
      <div className="col" style={{ gap: 4 }}>
        <span className="cap sm">Voice</span>
        <Switch on={vOn} disabled={!ms?.has("voice.start") || busy === "v"} title={ms?.has("voice.start") ? (vOn ? "Stop listening" : "Start listening") : "Voice module offline"}
          onChange={(v) => run("v", async () => { const r = (await call(v ? "voice.start" : "voice.stop", {})) as { state: "off" | "idle" | "listening" | "hearing" | "thinking" | "speaking" }; voiceState.set({ state: r.state, level: 0 }); })} />
      </div>
      {err ? <div className="pop" style={{ top: 44, left: 0, width: 260, fontSize: 12 }}><span className="neg">{err}</span></div> : null}
    </div>
  );
}

/** The mark and the name: the Leafy tile, LEAFY in the stencil, the family under it. */
function Brand() {
  const s = useCell(sys);
  const night = useCell(prefs).theme === "night";
  return (
    <div className="grp brand" title={"Leafy, the Everleaf agent" + (s?.version ? " " + s.version : "")}>
      <img className="brand-mark" src={night ? markNight : markDay} alt="" draggable={false} />
      <span className="brand-word"><b>LEAFY</b><small>Everleaf agent</small></span>
    </div>
  );
}

/** The command field: what the palette does, in the bar where people look for it. */
function CommandField() {
  return (
    <button className="cmd-field" onClick={() => paletteOpen.set(true)} data-everleaf-target="btn:palette" title={"Open an app, run a command, find a coin  " + MOD + "K"}>
      <Icon name="search" size={13} />
      <span className="grow">Open an app, run a command…</span>
      <kbd>{MOD}K</kbd>
    </button>
  );
}

/**
 * The command bar across the top: the mark, the command field, the chain on screen and the auto trader's chain,
 * the mode, then (right) the workspace pill, notices that light only for real conditions, the master switches
 * and a guarded close-all. Quiet when all is well; colour only where something needs you.
 */
export function Strip() {
  const split = useSel(spaceUi, (u) => u.split);
  return (
    <header className="strip">
      <Brand />
      <CommandField />
      <ChainView />
      <TraderChain />
      <ModeSwitch />
      <div className="grp flex" />
      {split ? <div className="dock-pill"><SpacePill /></div> : null}
      <Cautions />
      <Masters />
      <CloseAll />
    </header>
  );
}

/**
 * The status bar along the bottom: the link to the agent, demo, the trading chain, the tape, the lock, the trader's
 * equity, open P&L and goal, then the agent's state, the layouts and the clock. Every reading is live or a dash.
 */
export function StatusBar() {
  const lk = useCell(link);
  const pf = useCell(portfolio);
  const tr = useCell(engine);
  const sec = useCell(security);
  const s = useCell(sys);
  const rate = useCell(evRate);
  const ag = useCell(agent);
  const th = useCell(thoughts);
  const now = useNow(1000);
  const ch = useChain();
  const mv = useMarketView();
  const ms = useCell(methods);
  const openCount = useSel(openPos, (m) => m.size);
  const openPnl = useSel(openPos, (m) => { let x = 0; for (const p of m.values()) x += p.pnlSol; return +x.toFixed(4); });
  const ports = sec?.ports.length ?? null;
  const perMin = th.filter((t) => now - t.at < 60_000).length;
  const lamp = !lk.connected ? (lk.daemon === "down" ? "neg" : "cau") : "ok";
  const mode = pf?.mode ?? s?.mode ?? "paper";
  const goalPct = pf?.goalPct;
  return (
    <footer className="statusbar" aria-label="Status">
      <div className={"sb" + (lk.connected ? "" : " click")} title={lk.connected ? `Agent ${s?.version ?? ""} · pid ${s?.pid ?? "?"} · ${s?.modules.length ?? 0} modules` : lk.note || "Not connected"}>
        <span className={"lamp " + lamp} />
        <span className="k">Agent</span>
        <span className="num">{lk.connected ? <>{rate}<small>ev/s</small></> : lk.daemon}</span>
      </div>
      {lk.demo ? <div className="sb demo" title="Demo mode: everything on screen is scripted, nothing is real"><span className="k">Demo</span>scripted</div> : null}
      <div className={"sb" + (mode === "live" ? " alert" : "")} title={mode === "live" ? "Live trading is armed: real orders" : "Paper trading: no real money"}>
        <span className="k">Mode</span><span className="num">{mode === "live" ? "LIVE" : "Paper"}</span>
      </div>
      <div className="sb" title={`Board: ${marketInfo(mv.view).name} · auto trader: ${ch.info.name}`}>
        <span className="k">Chain</span><Glass chain={mv.view} size="sm" /><span className="num">{marketInfo(mv.view).name}</span>
        {mv.view !== ch.trade ? <><span className="k" style={{ marginLeft: 4 }}>Trader</span><Glass chain={ch.trade} size="sm" /></> : null}
      </div>
      <div className="sb w-sm" title={tr ? `tape ${tr.sources.tape} · rpc ${tr.sources.rpc ? "up" : "down"}${tr.rpcHost ? " (" + tr.rpcHost + ")" : ""} · ${tr.tracked} tokens tracked` : "Engine module offline"}>
        <span className="k">Tape</span>
        {tr ? <span className="num">{f.int(tr.eventsPerSec)}<small>ev/s</small> <span className={tr.lagMs > 1500 ? "cau" : ""}>{f.int(tr.lagMs)}</span><small>ms</small></span> : <span className="num mute">{ms && !ms.has("engine.status") ? "offline" : f.DASH}</span>}
      </div>
      <div className={"sb click" + (ports ? " alert" : "")} onClick={() => openApp("security")} title={sec ? sec.checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.label}: ${c.detail ?? ""}`).join("\n") : "Not checked"}>
        <Icon name="lock" size={11} className={sec?.ok ? "pos" : "mute"} /><span className="num">{ports === null ? f.DASH : ports}</span><span className="k">ports</span>
      </div>
      <div className="sb click" onClick={() => openApp("positions")} title="The trader's equity on its chain">
        <span className="k">Equity</span><span className="num"><Tally value={f.sol(pf?.equitySol, 3)} /><small>{ch.unit}</small></span>
        <span className="num w-md" style={{ color: "var(--text2)" }}>{f.usd(pf?.equityUsd)}</span>
      </div>
      <div className="sb click" onClick={() => openApp("positions")} title="Open positions and their unrealised P&L">
        <span className="k">Open</span><span className="num">{ms?.has("trade.positions") ? openCount : f.DASH}</span>
        <span className={"num " + f.tone(openPnl)}>{openCount ? f.ssol(openPnl, 3) : ""}{openCount ? <small>{ch.unit}</small> : null}</span>
      </div>
      <div className="sb w-md" title={pf ? `Goal ${f.usd(pf.goalUsd)} · cycle ${pf.cycle} · ${f.pct(goalPct, 2)}` : ""}>
        <span className="k">Goal</span><div className="pnl-bar"><GoalTicks pct={goalPct} /></div><span className="num">{f.pct(goalPct, 1)}</span>
      </div>
      <div className="sb click" onClick={() => openApp("funded")} title="Funded agent accounts: challenges, rules and the leaderboard">
        <Icon name="funded" size={11} /><span className="k">Funded</span>
      </div>
      <div className="grow" />
      <div className="sb" title="The agent's state, and its thoughts in the last minute">
        <Star size={9} className={ag.state === "idle" ? "" : "live"} /><span className="num">{ag.state}</span><span className="k w-sm">{perMin}/min</span>
      </div>
      <div className="presets w-sm">
        {Object.entries(PRESETS).map(([k, p]) => (
          <button key={k} className="pre" onClick={() => applyPreset(k)} title={p.name + ": " + p.hint}><kbd>{ALT}{p.key}</kbd>{p.short}</button>
        ))}
      </div>
      <div className="sb w-lg"><span className="num">{f.clock(now)}</span></div>
    </footer>
  );
}

/** Goal progress on a log ladder: $1k, $10k, $100k marks, so early progress is visible. */
function GoalTicks({ pct }: { pct?: number }) {
  const usd = pct === undefined ? 0 : (pct / 100) * 100_000;
  const pos = usd <= 100 ? 0 : Math.min(1, Math.log10(usd / 100) / 3);
  return (
    <div className="gauge" style={{ height: 6 }}>
      <i className="pos" style={{ width: pos * 100 + "%" }} />
      <b style={{ left: "33.3%" }} /><b style={{ left: "66.6%" }} />
    </div>
  );
}
