/**
 * VaultMover.tsx — Vault Mover, in the Vault: Leafy moves funds out of wallets whose public key is
 * exposed into your Leaf Vault, one chain at a time, after you approve each batch.
 *
 * Scan reads every wallet Leafy holds on every chain it can read (on demand, kept 60 s). Each chain
 * is a ruled table: wallet, exposed?, value, will move, stays. Chains with a vault (Elysium, BNB
 * Chain) carry one batch and one "Approve and move" button; the first ready batch is the screen's
 * one vault-light action. While a chain is not live the button is off and says why.
 */
import { Fragment, useEffect, useState } from "react";
import type { MoverBatch, MoverPlan, MoverRun, MoverStepEvent } from "../../../../shared/contract.ts";
import { ChainBadge } from "../ui/ChainTag.tsx";
import { call, on, errMsg } from "../lib/bridge.ts";
import { useHas } from "../lib/query.ts";
import * as f from "../lib/fmt.ts";
import { Gilt, Quiet, Tag, Copy } from "../ui/kit.tsx";
import { Confirm2, Note } from "../ui/Guard.tsx";
import { Icon } from "../ui/icons.tsx";
import "./mover.css";

const NOT_LIVE = "Moving opens when the vault factory on this chain goes live (beta, unaudited, up to $500 per vault).";
const amt = (x?: number) => (x === undefined || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: x >= 1 ? 4 : 6 }));
const money = (x: number | null | undefined) => (x === null || x === undefined ? "no price" : f.usd(x, 2));

export function VaultMover() {
  const ok = useHas("leaf.mover.plan");
  const [plan, setPlan] = useState<MoverPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, MoverStepEvent[]>>({});
  const [results, setResults] = useState<Record<string, MoverRun>>({});

  useEffect(() => on("mover.step", (d: MoverStepEvent) => setProgress((p) => ({ ...p, [d.batchId]: [...(p[d.batchId] ?? []).filter((x) => !(x.n === d.n && x.status === d.status)), d] }))), []);

  if (ok === false) return <div className="vm-empty dim">Vault Mover is not in this version of the Leafy daemon. Restart Leafy after updating.</div>;

  const scan = async (refresh: boolean) => {
    setBusy(true); setErr(null);
    try { setPlan((await call("leaf.mover.plan", { refresh })) as MoverPlan); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const move = async (b: MoverBatch) => {
    const a = (await call("leaf.mover.approve", { batchId: b.id })) as { approval: string };
    setAsking(null);
    const r = (await call("leaf.mover.run", { batchId: b.id, approval: a.approval })) as MoverRun;
    setResults((x) => ({ ...x, [b.id as string]: r }));
    void scan(true);
  };

  const firstReady = plan?.batches.find((b) => b.status === "ready")?.id ?? null;
  const exposedUsd = plan?.totals.exposedUsd ?? 0;

  return (
    <div className="vm">
      <div className="vm-head">
        <div className="col" style={{ gap: 4, minWidth: 0 }}>
          <span className="vm-title">Vault Mover</span>
          <span className="dim vm-lede">Leafy moves funds from wallets whose public key is exposed into your Leaf Vault, chain by chain. You approve each batch; each transfer is signed with that wallet's own key.</span>
        </div>
        <span className="grow" />
        {plan ? <Quiet size="sm" onClick={() => void scan(true)} disabled={busy}><Icon name="refresh" size={11} />{busy ? "Scanning…" : "Scan again"}</Quiet>
          : <Gilt size="sm" onClick={() => void scan(false)} disabled={busy}>{busy ? "Scanning…" : "Scan my wallets"}</Gilt>}
      </div>
      {plan ? (
        <div className="vm-sum">
          <div><span className="cap sm">Exposed value</span><b className="num">{f.usd(exposedUsd, 2)}</b></div>
          <div><span className="cap sm">Will move</span><b className="num">{f.usd(plan.batches.reduce((s, b) => s + b.movesUsd, 0), 2)}</b></div>
          <div><span className="cap sm">Cap per vault</span><b className="num">{f.usd(plan.capUsd)}</b></div>
          <div><span className="cap sm">Scanned</span><b className="num">{f.ago(plan.scannedAt)} ago</b></div>
        </div>
      ) : null}
      {err ? <div className="vm-pad"><Note tone="neg" icon>{err}</Note></div> : null}
      {!plan ? (
        <div className="vm-empty">
          <ol className="vm-how">
            <li><b>Scan.</b> <span className="dim">Every wallet Leafy holds a key for, on every chain it reads. An EVM wallet is exposed once it has sent; a Solana address is always exposed.</span></li>
            <li><b>Plan.</b> <span className="dim">One batch per chain with a vault, up to $500 per vault. Gas for the fees stays in each wallet.</span></li>
            <li><b>Approve and move.</b> <span className="dim">One batch at a time. Nothing moves without your approval.</span></li>
          </ol>
          <span className="dim">Nothing is read until you scan.</span>
        </div>
      ) : (
        <>
          {plan.batches.map((b) => (
            <Batch key={b.chain} b={b} primary={b.id !== null && b.id === firstReady} asking={asking === b.id} onAsk={() => setAsking(b.id)} onCancel={() => setAsking(null)} onMove={() => move(b)} events={b.id ? progress[b.id] : undefined} result={b.id ? results[b.id] : undefined} />
          ))}
          {plan.elsewhere.length ? (
            <section className="vm-chain">
              <div className="vm-ch"><span className="vm-chn">Other chains</span><span className="dim">No vault on these chains yet</span></div>
              <table className="vm-tbl">
                <thead><tr><th>Chain</th><th>Wallet</th><th>Exposed?</th><th className="r">Value</th><th>Will move</th><th>Stays</th></tr></thead>
                <tbody>
                  {plan.elsewhere.flatMap((e) => e.rows.map((r, i) => (
                    <tr key={e.chain + r.wallet}>
                      <td>{i === 0 ? <span className="row" style={{ gap: 6 }}><ChainBadge chain={e.chain} />{e.name}</span> : null}</td>
                      <td><Wallet label={r.label} address={r.wallet} /></td>
                      <td><Exposed v={r.exposed} /></td>
                      <td className="r num">{money(r.valueUsd)}</td>
                      <td className="dim">—</td>
                      <td className="dim">everything · no vault on this chain yet</td>
                    </tr>
                  )))}
                </tbody>
              </table>
              <div className="vm-foot dim">{plan.elsewhere[0].later}</div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

function Wallet({ label, address }: { label: string; address: string }) {
  return <span className="vm-w"><span>{label}</span> <span className="num dim"><Copy text={address}>{f.short(address, 5)}</Copy></span></span>;
}
function Exposed({ v }: { v: boolean | null }) {
  return v === null ? <span className="dim">unknown</span> : v ? <span className="vm-x">Exposed</span> : <span className="dim">Not exposed</span>;
}

function Batch({ b, primary, asking, onAsk, onCancel, onMove, events, result }: { b: MoverBatch; primary: boolean; asking: boolean; onAsk: () => void; onCancel: () => void; onMove: () => Promise<unknown>; events?: MoverStepEvent[]; result?: MoverRun }) {
  const wallets = [...new Set([...b.steps.map((s) => s.from), ...b.stays.map((s) => s.wallet)])];
  const label = (a: string) => b.steps.find((s) => s.from === a)?.label ?? b.stays.find((s) => s.wallet === a)?.label ?? "";
  const ready = b.status === "ready";
  const Btn = primary ? Gilt : Quiet;
  const last = (n: number) => events?.filter((e) => e.n === n).at(-1);
  return (
    <section className="vm-chain" data-everleaf-target={"mover:" + b.chain}>
      <div className="vm-ch">
        <ChainBadge chain={b.chain} />
        <span className="vm-chn">{b.name}</span>
        <span className="dim">→ Leaf Vault</span>
        {b.to ? <span className="num dim"><Copy text={b.to}>{f.short(b.to, 6)}</Copy></span> : <span className="dim">address not known yet</span>}
        <span className="grow" />
        <Tag size="sm">{b.live ? "Live · beta, unaudited" : "Not live yet"}</Tag>
        {b.roomUsd !== undefined ? <Tag size="sm" title="The beta cap less what the vault holds already">room {f.usd(b.roomUsd)}</Tag> : null}
      </div>
      {wallets.length ? (
        <table className="vm-tbl">
          <thead><tr><th>Wallet</th><th>Exposed?</th><th className="r">Value</th><th>Will move</th><th>Stays</th></tr></thead>
          <tbody>
            {wallets.map((w) => {
              const steps = b.steps.filter((s) => s.from === w);
              const stays = b.stays.filter((s) => s.wallet === w);
              const value = steps.reduce((s, x) => s + x.usd, 0) + stays.reduce((s, x) => s + (x.usd ?? 0), 0);
              return (
                <tr key={w}>
                  <td><Wallet label={label(w)} address={w} /></td>
                  <td><Exposed v={steps.length > 0 || stays.some((s) => !/Not exposed/.test(s.reason))} /></td>
                  <td className="r num">{f.usd(value, 2)}</td>
                  <td>{steps.length ? steps.map((s) => {
                    const ev = last(s.n);
                    return <div key={s.n} className="num">{amt(s.units)} {s.asset} <span className="dim">{f.usd(s.usd, 2)}</span>{ev ? <span className={"vm-st " + ev.status}> · {ev.status}</span> : null}</div>;
                  }) : <span className="dim">—</span>}</td>
                  <td>{stays.length ? stays.map((s, i) => <div key={i}><span className="num">{s.what}</span> <span className="dim">· {s.reason}</span></div>) : <span className="dim">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <div className="vm-none dim">{b.note}</div>}
      {b.status === "no_vault" || b.status === "error" ? (wallets.length ? <div className="vm-foot dim">{b.note}</div> : null) : null}
      {ready ? (
        <div className="vm-act">
          <span className="num">{b.steps.length} transfer{b.steps.length === 1 ? "" : "s"} · {f.usd(b.movesUsd, 2)}</span>
          {b.staysUsd ? <span className="dim">· {f.usd(b.staysUsd, 2)} stays</span> : null}
          <span className="grow" />
          {!b.live ? <span className="dim vm-why">{NOT_LIVE}</span> : null}
          <Btn size="sm" disabled={!b.live || asking} onClick={onAsk} title={b.live ? undefined : NOT_LIVE}>Approve and move</Btn>
        </div>
      ) : null}
      {asking && b.live ? (
        <div className="vm-pad">
          <Confirm2 tone="you" question={<>Sign and send {b.steps.length} transfer{b.steps.length === 1 ? "" : "s"} on {b.name} to your Leaf Vault ({f.usd(b.movesUsd, 2)})? Each is signed with the wallet's own key; the fees are paid from it.</>} yes="Approve and move" onYes={onMove} onNo={onCancel} />
        </div>
      ) : null}
      {result ? (
        <div className="vm-pad">
          <Note tone={result.ok ? "pos" : "neg"} icon>{result.ok ? `Moved: ${result.done} of ${result.of} transfers confirmed.` : `Stopped at transfer ${result.stoppedAt}: ${result.error ?? "it did not go through"}. ${result.done} of ${result.of} were confirmed.`}</Note>
          {result.steps.map((s) => s.txHash ? <Fragment key={s.n}><div className="num dim vm-tx">#{s.n} {s.asset} {f.short(s.txHash, 8)} · {s.status}</div></Fragment> : null)}
        </div>
      ) : null}
    </section>
  );
}
