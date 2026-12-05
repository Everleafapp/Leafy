/**
 * Grove.tsx — the Leaf Vault as a living plant. The vault's signer is a Merkle tree of 4,096
 * one-time keys; the Grove draws it as one: the trunk is the root, six forks make 64 twigs, and
 * each twig carries 64 leaves. Spent leaves have fallen to the ground, the next leaf to sign is
 * lit gold, the last twig's 16 reserved buds wait to regrow the tree. Beside it: leaves left (the
 * tree regrows at 64), the guardian, the regrow history, the move from an exposed wallet, and the
 * 24-word phrase (shown only after SHOW LEAF WORDS, then checked).
 *
 * Spending is off in this release: the screen says "Coming soon · beta, unaudited, deposit cap".
 */
import { useEffect, useMemo, useState } from "react";
import type { LeafChain, LeafGrove, LeafMovePlan, LeafStatus } from "../../../../shared/contract.ts";
import { call, on, errMsg } from "../lib/bridge.ts";
import { useRpc, useHas } from "../lib/query.ts";
import * as f from "../lib/fmt.ts";
import { Gate, Empty, Copy, Gauge, Seg, Switch, Gilt, Quiet, Tag, Star } from "../ui/kit.tsx";
import { TypedConfirm, Note } from "../ui/Guard.tsx";
import { Icon } from "../ui/icons.tsx";
import { TitleSlot, useWin } from "../os/Window.tsx";
import "./grove.css";

type Tab = "leaves" | "regrowth" | "move" | "phrase" | "settings";
const REVEAL = "SHOW LEAF WORDS";
const CHAINS: [LeafChain, string][] = [["elysium", "Elysium"], ["bsc", "BNB Chain"]];

export default function Grove() {
  const ok = useHas("leaf.status");
  return (
    <Gate ok={ok} module="Leaf Vault" methods={["leaf.status", "leaf.grove", "leaf.create"]}>
      <Body />
    </Gate>
  );
}

function Body() {
  const win = useWin();
  const [chain, setChain] = useState<LeafChain>((win.params.chain as LeafChain) || "elysium");
  const st = useRpc<LeafStatus>("leaf.status", { chain }, { refreshMs: 60_000, deps: [chain] });
  const gv = useRpc<LeafGrove>("leaf.grove", { chain }, { refreshMs: 30_000, deps: [chain] });
  const [tab, setTab] = useState<Tab>((win.params.tab as Tab) || "leaves");
  const [building, setBuilding] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { reload: r1 } = st, { reload: r2 } = gv;
  useEffect(() => on("leaf.tree", (x) => { setBuilding(x.building ? x.progress : null); if (!x.building) { r1(); r2(); } }), [r1, r2]);
  useEffect(() => on("leaf.signed", () => { r1(); r2(); }), [r1, r2]);
  useEffect(() => on("leaf.regrown", () => { r1(); r2(); }), [r1, r2]);
  useEffect(() => { if (win.params.tab) setTab(win.params.tab as Tab); }, [win.params.tab]);
  const s = st.data, g = gv.data;
  if (!s) return <div className="empty"><span className="cap">{st.error ? st.error.message : "Loading"}</span></div>;

  const plant = async () => { setErr(null); try { await call("leaf.create", {}); r1(); r2(); } catch (e) { setErr(errMsg(e)); } };
  const v = g?.vault ?? s.vaults[chain] ?? null;

  return (
    <div className="gv col" style={{ flex: 1 }}>
      <TitleSlot><span className="gv-beta"><Star size={8} /> {s.live ? "Beta · unaudited" : "Coming soon"}</span></TitleSlot>
      <div className="gv-strip row">
        <Seg value={chain} options={CHAINS} onChange={(c) => setChain(c)} />
        <span className="grow" />
        <Tag size="sm" title="Spending opens once the vault factories are deployed and the code is audited">{s.live ? "Live" : "Coming soon"}</Tag>
        <Tag size="sm">Beta, unaudited</Tag>
        <Tag size="sm" title="The most a vault should hold until the audit">Deposit cap {f.usd(s.depositCapUsd)}</Tag>
      </div>

      {!s.hasPhrase ? (
        <Seedbed onPlant={plant} building={building} err={err} />
      ) : (
        <>
          <div className="gv-main">
            <Plant grove={g} building={building} />
            <aside className="gv-side">
              <LeavesLeft v={v} regrowAt={s.regrowAt} />
              <div className="gv-card">
                <span className="cap sm">Vault on {CHAINS.find((c) => c[0] === chain)![1]}</span>
                {v ? (
                  <>
                    <div className="gv-addr num sel"><Copy text={v.address}>{f.short(v.address, 6)}</Copy></div>
                    <div className="s dim">{v.deployed ? "Deployed" : "Address ready · deployed with its first spend"}</div>
                  </>
                ) : <div className="s dim">The address appears once the vault factory is on this chain.</div>}
              </div>
              <div className="gv-card">
                <span className="cap sm">Tree</span>
                <div className="gv-big num">{v ? "No. " + (v.epoch + 1) : "No. 1"}</div>
                <div className="s dim">{v?.regrows.length ? `regrew ${v.regrows.length} time${v.regrows.length === 1 ? "" : "s"}` : "never regrown"} · {v ? v.reservedLeft : 16} reserved buds</div>
              </div>
              <div className="gv-card">
                <span className="cap sm">Guardian</span>
                <div className="row" style={{ gap: 6 }}>
                  <span className={"gv-dot" + (v?.guardian.set ? " on" : "")} />
                  <span>{v?.guardian.set ? "Set" : "Off"}</span>
                </div>
                <div className="s dim">An optional paper backup tree that can replace the main one after a 7-day lock.</div>
              </div>
            </aside>
          </div>
          <div className="gv-tabs row">
            <Seg value={tab} options={[["leaves", "Fallen leaves"], ["regrowth", "Regrowth"], ["move", "Move to the Vault"], ["phrase", "Phrase"], ["settings", "Settings"]]} onChange={setTab} />
          </div>
          <div className="gv-pane">
            {tab === "leaves" ? <Fallen grove={g} /> : null}
            {tab === "regrowth" ? <Regrowth v={v} /> : null}
            {tab === "move" ? <Move chain={chain} /> : null}
            {tab === "phrase" ? <Phrase backedUp={s.backedUp} onDone={r1} /> : null}
            {tab === "settings" ? <Settings s={s} onDone={r1} /> : null}
          </div>
        </>
      )}
      <div className="gv-foot dim">Every leaf signs once. Leaf Vault keys rest on hashes, not curves, so a future quantum computer cannot work them out from what is public. The chains themselves still use curve keys.</div>
    </div>
  );
}

/* ───────────── first run ───────────── */

function Seedbed({ onPlant, building, err }: { onPlant: () => void; building: number | null; err: string | null }) {
  const [restoring, setRestoring] = useState(false);
  const [words, setWords] = useState("");
  const [rerr, setRerr] = useState<string | null>(null);
  const restore = async () => { setRerr(null); try { await call("leaf.restore", { words }); setWords(""); } catch (e) { setRerr(errMsg(e)); } };
  return (
    <div className="gv-seedbed">
      <svg className="gv-sprout" viewBox="0 0 120 120" aria-hidden>
        <path d="M60 104 C60 84 60 70 60 58" />
        <path className="lf" d="M60 70 C44 70 32 58 30 44 C46 44 58 54 60 70Z" />
        <path className="lf" d="M60 62 C76 62 88 50 90 36 C74 36 62 46 60 62Z" />
        <circle className="lit" cx="60" cy="50" r="5" />
        <path className="soil" d="M14 106 H106" />
      </svg>
      <h2>Plant a Leaf Vault</h2>
      <p className="dim">A wallet whose only signer is a tree of 4,096 one-time keys built on hashes. Every leaf signs once; when the tree runs low it regrows from a leaf kept for that. Making it is free: its address is known before it exists.</p>
      {building !== null ? <div className="gv-build"><Gauge value={building * 100} tone="pos" /><span className="cap sm">Growing the tree… {Math.round(building * 100)}%</span></div> : null}
      <div className="row" style={{ gap: 8, justifyContent: "center" }}>
        <Gilt onClick={onPlant} disabled={building !== null}>Plant my vault</Gilt>
        <Quiet onClick={() => setRestoring((x) => !x)}>Restore from 24 words</Quiet>
      </div>
      {err ? <Note tone="neg" icon>{err}</Note> : null}
      {restoring ? (
        <div className="gv-restore">
          <textarea className="input" rows={3} value={words} onChange={(e) => setWords(e.target.value)} placeholder="the 24 words, in order" spellCheck={false} autoComplete="off" />
          <Note>After a restore, the leaves the vault used on-chain and 32 more are skipped, so a leaf signed but never sent is never used again.</Note>
          <div className="row" style={{ gap: 8 }}><Gilt size="sm" onClick={restore} disabled={words.trim().split(/\s+/).length !== 24}>Restore</Gilt>{rerr ? <span className="neg">{rerr}</span> : null}</div>
        </div>
      ) : null}
    </div>
  );
}

/* ───────────── the plant ───────────── */

interface Twig { i: number; x: number; y: number; a: number }
const DEPTH = 6; // 2^6 = 64 twigs of 64 leaves
const PER = 64;

/** The tree's geometry: a trunk and six forks, fixed for every vault so the picture is stable. */
function useTwigs() {
  return useMemo(() => {
    const twigs: Twig[] = [];
    const branches: { x1: number; y1: number; x2: number; y2: number; w: number }[] = [];
    const grow = (x: number, y: number, a: number, len: number, d: number, idx: number) => {
      const x2 = x + Math.cos(a) * len, y2 = y - Math.sin(a) * len;
      branches.push({ x1: x, y1: y, x2, y2, w: Math.max(1, 9 - d * 1.35) });
      if (d === DEPTH) { twigs.push({ i: idx, x: x2, y: y2, a }); return; }
      const spread = 0.62 - d * 0.055;
      grow(x2, y2, a + spread, len * 0.74, d + 1, idx * 2);
      grow(x2, y2, a - spread, len * 0.74, d + 1, idx * 2 + 1);
    };
    // The root is at the bottom; leaf 0 sits on the left, leaf 4095 on the right.
    const kids = (x: number, y: number) => { grow(x, y, Math.PI / 2 + 0.55, 64, 1, 0); grow(x, y, Math.PI / 2 - 0.55, 64, 1, 1); };
    branches.push({ x1: 300, y1: 392, x2: 300, y2: 300, w: 12 });
    kids(300, 300);
    twigs.sort((p, q) => p.i - q.i);
    return { twigs, branches };
  }, []);
}

function Plant({ grove, building }: { grove?: LeafGrove; building: number | null }) {
  const { twigs, branches } = useTwigs();
  const v = grove?.vault;
  const next = v?.nextLeaf ?? 0;
  const nextTwig = Math.min(63, Math.floor(next / PER));
  const fallen = twigs.filter((t) => (t.i + 1) * PER <= next && t.i < 63);
  // Fallen leaves on the ground: one for each bare twig, laid out by a fixed pattern.
  const ground = fallen.map((t, k) => ({ x: 70 + ((t.i * 97) % 460), y: 396 + ((t.i * 37) % 14), r: (t.i * 53) % 180, k }));
  return (
    <div className="gv-plant" role="img" aria-label={`The tree: ${v ? v.leavesLeft.toLocaleString("en-US") : "4,080"} of 4,080 signing leaves left; leaf ${next.toLocaleString("en-US")} is next.`}>
      <svg viewBox="0 0 600 420" preserveAspectRatio="xMidYMid meet">
        <defs>
          <radialGradient id="gv-glow"><stop offset="0" stopColor="var(--el-gold-bright)" stopOpacity="0.9" /><stop offset="1" stopColor="var(--el-gold)" stopOpacity="0" /></radialGradient>
          <linearGradient id="gv-soil" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--el-silver)" stopOpacity="0.55" /><stop offset="1" stopColor="var(--el-silver)" stopOpacity="0" /></linearGradient>
        </defs>
        <rect x="20" y="392" width="560" height="28" fill="url(#gv-soil)" />
        <path className="gv-ground" d="M20 392 H580" />
        {branches.map((b, k) => <line key={k} className="gv-branch" x1={b.x1} y1={b.y1} x2={b.x2} y2={b.y2} strokeWidth={b.w} />)}
        {twigs.map((t) => {
          const start = t.i * PER;
          const spent = Math.max(0, Math.min(PER, next - start));
          const reserved = t.i === 63;
          if (spent >= PER && !reserved) return null; // bare: its leaves are on the ground
          const lit = t.i === nextTwig && !building;
          const deg = 90 - (t.a * 180) / Math.PI;
          const cls = "gv-leaf" + (lit ? " lit" : spent > 0 ? " turning" : "") + (reserved ? " reserved" : "");
          return (
            <g key={t.i} transform={`translate(${t.x.toFixed(1)} ${t.y.toFixed(1)}) rotate(${deg.toFixed(1)})`}>
              {lit ? <circle className="gv-halo" r="17" fill="url(#gv-glow)" /> : null}
              <path className={cls} d="M0 2 C-7 -2 -8 -12 0 -20 C8 -12 7 -2 0 2Z" style={spent > 0 && !lit ? { opacity: 1 - (spent / PER) * 0.55 } : undefined} />
              <path className="gv-vein" d="M0 1 V-16" />
              {reserved ? <circle className="gv-bud" cx="0" cy="-23" r="3" /> : null}
            </g>
          );
        })}
        {ground.map((l) => (
          <g key={l.k} transform={`translate(${l.x} ${l.y}) rotate(${l.r}) scale(0.55)`}>
            <path className="gv-leaf fallen" d="M0 2 C-7 -2 -8 -12 0 -20 C8 -12 7 -2 0 2Z" />
          </g>
        ))}
      </svg>
      <div className="gv-legend row">
        <span><i className="sw green" />waiting</span>
        <span><i className="sw gold" />next to sign</span>
        <span><i className="sw silver" />fallen (spent)</span>
        <span><i className="sw bud" />reserved for regrowth</span>
        <span className="grow" />
        <span className="num dim">{building !== null ? `growing… ${Math.round(building * 100)}%` : `leaf ${next.toLocaleString("en-US")} is next`}</span>
      </div>
    </div>
  );
}

function LeavesLeft({ v, regrowAt }: { v: LeafGrove["vault"] | null | undefined; regrowAt: number }) {
  const left = v?.leavesLeft ?? 4080;
  const tone = left <= regrowAt ? "neg" : left <= 256 ? "cau" : "pos";
  return (
    <div className="gv-card gv-left">
      <span className="cap sm">Leaves left</span>
      <div className="gv-big num">{left.toLocaleString("en-US")}<small> of 4,080</small></div>
      <Gauge value={left} max={4080} tone={tone} marks={[regrowAt]} />
      <div className="s dim">{left <= regrowAt ? "Regrowing: one reserved leaf plants the next tree." : `Regrows on its own at ${regrowAt} left.`}</div>
    </div>
  );
}

/* ───────────── tabs ───────────── */

function Fallen({ grove }: { grove?: LeafGrove }) {
  const list = [...(grove?.spent ?? [])].reverse().slice(0, 200);
  if (!list.length) return <Empty title="No leaf has fallen yet" icon="grove">Each spend, trade or regrow uses one leaf. It is written down before it signs, so no leaf ever signs twice.</Empty>;
  return (
    <table className="tbl gv-tbl">
      <thead><tr><th>Leaf</th><th>For</th><th>State</th><th>Chain</th><th>When</th><th>Transaction</th></tr></thead>
      <tbody>
        {list.map((x) => (
          <tr key={x.leaf}>
            <td className="num">{x.leaf.toLocaleString("en-US")}</td>
            <td>{x.purpose}</td>
            <td className={x.state === "failed" ? "neg" : x.state === "claimed" ? "cau" : ""}>{x.state === "claimed" ? "spent, not signed" : x.state}</td>
            <td>{CHAINS.find((c) => c[0] === x.chain)?.[1] ?? x.chain ?? "—"}</td>
            <td className="num dim">{f.ago(x.at)}</td>
            <td className="num dim">{x.tx ? f.short(x.tx, 6) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Regrowth({ v }: { v: LeafGrove["vault"] | null | undefined }) {
  const list = v?.regrows ?? [];
  return (
    <div className="gv-regrow">
      <ol className="gv-rings">
        <li><span className="num">No. 1</span><span className="dim">the first tree, planted with the vault</span></li>
        {list.map((r) => (
          <li key={r.epoch}><span className="num">No. {r.epoch + 1}</span><span className="dim">{f.date(r.at)} · reserved leaf {r.leaf ?? "—"} · root {f.short(r.root, 6)}</span></li>
        ))}
      </ol>
      <Note>A tree has 4,080 signing leaves. At 64 left, one of its 16 reserved leaves signs the next tree's root; the counters start again and the old leaves can never sign anything.</Note>
    </div>
  );
}

function Move({ chain }: { chain: LeafChain }) {
  const plan = useRpc<LeafMovePlan>("leaf.move.plan", { chain }, { deps: [chain] });
  const [err, setErr] = useState<string | null>(null);
  const p = plan.data;
  if (!p) return <div className="empty"><span className="cap">{plan.error ? plan.error.message : "Scanning"}</span></div>;
  const start = async () => { setErr(null); try { await call("leaf.move.start", { chain }); } catch (e) { setErr(errMsg(e)); } };
  return (
    <div className="gv-move">
      <div className="gv-mrow">
        <div className="gv-card">
          <span className="cap sm">Your wallet</span>
          <div className="num sel">{p.from ? f.short(p.from, 6) : "—"}</div>
          <div className={"s " + (p.exposure === "exposed" ? "neg" : "dim")}>{p.exposure === "exposed" ? "Public key exposed" : p.exposure === "hidden" ? "Hidden until it sends" : "Not scanned"}{p.valueUsd != null ? " · " + f.usd(p.valueUsd) : ""}</div>
        </div>
        <Icon name="arrow" size={18} />
        <div className="gv-card">
          <span className="cap sm">Your Leaf Vault</span>
          <div className="num sel">{p.to ? f.short(p.to, 6) : "address after the factory"}</div>
          <div className="s dim">hash-based keys</div>
        </div>
      </div>
      <ol className="gv-steps">{p.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      {p.holdings.length ? <div className="gv-hold">{p.holdings.map((h) => <span key={h.symbol} className="chip">{h.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} {h.symbol}</span>)}</div> : null}
      {p.overCap ? <Note tone="cau" icon>This wallet holds more than the {f.usd(p.depositCapUsd)} beta deposit cap. Move only up to the cap until the audit.</Note> : null}
      <div className="row" style={{ gap: 8 }}>
        <Gilt onClick={start} disabled={!p.live} title={p.live ? undefined : "Coming soon"}>Move everything to the Vault</Gilt>
        <span className="dim">{p.notice}</span>
      </div>
      {err ? <Note tone="cau" icon>{err}</Note> : null}
    </div>
  );
}

function Phrase({ backedUp, onDone }: { backedUp: boolean; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState<string[] | null>(null);
  const [check, setCheck] = useState<Record<number, string>>({});
  const [res, setRes] = useState<boolean | null>(null);
  const ask = useMemo(() => [3, 11, 20], []);
  if (words) {
    return (
      <div className="gv-phrase">
        <Note tone="cau" icon>Write these 24 words on paper, in order. Anyone with them controls the vault. They are not copied anywhere.</Note>
        <ol className="gv-words">{words.map((w, i) => <li key={i}><span className="num dim">{i + 1}</span> {w}</li>)}</ol>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {ask.map((n) => <label key={n} className="gv-ask"><span className="cap sm">Word {n}</span><input className="input" value={check[n] ?? ""} onChange={(e) => setCheck({ ...check, [n]: e.target.value })} autoComplete="off" spellCheck={false} /></label>)}
          <Gilt size="sm" onClick={async () => { const r = await call("leaf.phrase.confirm", { words: check }); setRes(r.ok); if (r.ok) { setWords(null); onDone(); } }}>Check</Gilt>
          {res === false ? <span className="neg">Not right. Look again.</span> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="gv-phrase">
      <p className="dim">The 24 words are the vault. They live only in this computer's secure store. {backedUp ? "You have checked your paper copy." : "You have not backed them up yet."}</p>
      {asking ? (
        <TypedConfirm phrase={REVEAL} title="Show the 24 words" action="Show" tone="cau" onCancel={() => setAsking(false)} onConfirm={async () => { const r = await call("leaf.phrase.reveal", { confirm: REVEAL }); setWords(r.words); setAsking(false); }}>
          Make sure nobody can see your screen.
        </TypedConfirm>
      ) : <Quiet onClick={() => setAsking(true)}>{backedUp ? "Show the words again" : "Back up the 24 words"}</Quiet>}
    </div>
  );
}

function Settings({ s, onDone }: { s: LeafStatus; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const set = async (patch: Record<string, unknown>) => { setErr(null); try { await call("leaf.settings.set", { patch }); onDone(); } catch (e) { setErr(errMsg(e)); } };
  return (
    <div className="gv-settings">
      <div className="row"><Switch on={s.tradeFromVault} onChange={(x) => set({ tradeFromVault: x })} label="The agent trades from the vault (one leaf a trade)" agent disabled={!s.live} title={s.live ? undefined : "Coming soon"} /></div>
      <div className="row"><Switch on={s.autoRegrow} onChange={(x) => set({ autoRegrow: x })} label={`Regrow on its own at ${s.regrowAt} leaves left`} /></div>
      <Note>One phrase, one Mac. A second device on the same phrase could reuse a leaf; give it its own vault instead.</Note>
      {err ? <Note tone="neg" icon>{err}</Note> : null}
    </div>
  );
}
