/**
 * Keys.tsx — secrets go into the macOS Keychain through the daemon and are
 * write-only: the UI can set or delete a key and see whether it is present,
 * never read a value back. The typed value lives in an uncontrolled input and
 * is wiped before the call is even sent.
 */
import { useRef, useState, type FormEvent } from "react";
import type { SecretStoreInfo } from "../../../../shared/contract.ts";
import { call, errMsg } from "../lib/bridge.ts";
import { useRpc, useHas } from "../lib/query.ts";
import { useCell } from "../lib/store.ts";
import { keys as keyCell, link } from "../lib/live.ts";
import { Gate, Empty } from "../ui/kit.tsx";
import { Icon } from "../ui/icons.tsx";
import { TitleSlot } from "../os/Window.tsx";
import { Arrow, Way } from "./sx.tsx";
import "./keys.css";

const WHAT: Record<string, [string, string]> = {
  anthropic: ["Anthropic", "The chat brain, launch names and tickers, and the narrative read."],
  openrouter: ["OpenRouter", "A second way to reach the same Claude models. Used when Anthropic has no key, or when you pick it in Settings, Model."],
  soldata: ["Solana data key", "Solana market data: token analysis, holders, smart money, wallet stats and the copy check."],
  soldata_private: ["Solana trading key", "Signs live Solana swaps. Real Solana trading cannot be armed without it."],
  bsc_rpc_url: ["BNB Chain RPC", "Your own BSC JSON-RPC link (https or wss) for the Four.meme and Flap launch stream and the BNB wallet balance. Asked first; public BSC endpoints take over while it fails or lags, and are used without it."],
  rpc_url: ["Solana RPC", "Your own Solana RPC link for the pump.fun trade stream, vault balances and transfers. Asked first; public Solana endpoints take over while it fails or lags."],
  elysium_rpc_url: ["Elysium RPC", "Your own Elysium JSON-RPC link (https). Asked first; the public Elysium nodes take over while it fails or lags, and are used without it."],
  pumpportal: ["PumpPortal", "The PumpPortal trade stream. Launching from vault wallets works without it (optional)."],
  pinata: ["Pinata", "Stores the coin's picture and details when you launch from vault wallets. Paste the JWT from pinata.cloud."],
  x_bearer: ["X bearer", "The X tracker: watched accounts, searches and mentions."],
  xai: ["xAI", "Grok live search finds X posts too, as a second source next to the X key (optional)."],
  telegram: ["Telegram bot token", "The Telegram bot that talks to you for Leafy. From @BotFather."],
  elevenlabs: ["ElevenLabs", "Cloud text to speech instead of macOS voices (optional)."],
};
/** Terminals: keys grouped by what they open, model keys first. */
const GROUPS: [string, string, string[]][] = [
  ["Model", "Leafy needs one of these to think", ["anthropic", "openrouter"]],
  ["Trading and market data", "BNB Chain first, then Solana", ["bsc_rpc_url", "soldata", "soldata_private", "rpc_url", "elysium_rpc_url", "pumpportal", "pinata"]],
  ["Social feeds", "What people are saying", ["x_bearer", "xai"]],
  ["Phone and voice", "Reach Leafy away from this computer", ["telegram", "elevenlabs"]],
];
const label = (n: string) => (WHAT[n] ?? [n])[0];

export default function Keys() {
  const ok = useHas("sys.keys.names", "sys.keys.set");
  return (
    <Gate ok={ok} module="Keys" methods={["sys.keys.names", "sys.keys.set", "sys.keys.delete"]}>
      <Body />
    </Gate>
  );
}

function Body() {
  const names = useRpc<string[]>("sys.keys.names", {});
  const store = useRpc<SecretStoreInfo>("sys.secrets.status", {}, { refreshMs: 30_000 });
  const status = useCell(keyCell);
  const lk = useCell(link);
  const [editing, setEditing] = useState<string | null>(null);
  const list = names.data ?? Object.keys(status);
  const set = list.filter((n) => status[n]).length;
  const known = new Set(GROUPS.flatMap((g) => g[2]));
  const groups: [string, string, string[]][] = [...GROUPS.map(([t, h, xs]) => [t, h, xs.filter((n) => list.includes(n))] as [string, string, string[]]), ["Other", "", list.filter((n) => !known.has(n))]];
  const hasModel = !!(status.anthropic || status.openrouter);
  const modelName = list.includes("anthropic") ? "anthropic" : list.includes("openrouter") ? "openrouter" : null;

  return (
    <div className="ky col" style={{ flex: 1 }}>
      <TitleSlot>
        <span className="sx-gate"><span className="num">{set}/{list.length}</span>&nbsp;set</span>
      </TitleSlot>
      <div className="scroll col">
        {list.length && modelName && !hasModel ? (
          <div className="sx-board sx-in">
            <Arrow size={22} />
            <div className="grow">
              <div className="sx-board-t">Add a model key first</div>
              <div className="sx-board-s">Leafy needs Anthropic or OpenRouter to think. Paste one and you are ready.</div>
            </div>
            <button className="sx-fac" onClick={() => setEditing(modelName)}>Paste {label(modelName)} key</button>
          </div>
        ) : list.length ? (
          <div className="sx-board ok">
            <Icon name="check" size={20} className="pos" />
            <div className="grow">
              <div className="sx-board-t">{set === list.length ? "Every key is set" : `Ready to think · ${set} of ${list.length} keys set`}</div>
              <div className="sx-board-s">Add the others when you need what they open.</div>
            </div>
          </div>
        ) : null}
        <div className="sx-note">
          <Icon name="lock" size={13} />
          <span>Kept in {store.data?.label ? store.data.label : "this computer's secure store"}{lk.demo ? " (demo: nothing is stored)" : ""}. Write-only: no screen in Leafy can show a key again.</span>
        </div>
        {store.data?.needsPassphrase || store.data?.locked ? <Unlock info={store.data} onDone={() => { store.reload(); names.reload(); }} /> : null}
        {list.length ? groups.filter((g) => g[2].length).map(([t, h, xs], gi) => (
          <div key={t} className="col" style={{ flex: "none" }}>
            <Way tone={gi === 0 && !hasModel ? "signal" : "plain"} count={`${xs.filter((n) => status[n]).length}/${xs.length}`} hint={h}>{t}</Way>
            <div className="sx-group">
              {xs.map((n) => <KeyRow key={n} primary={gi === 0 && !hasModel} name={n} present={!!status[n]} editing={editing === n} onEdit={(v) => setEditing(v ? n : null)} />)}
            </div>
          </div>
        )) : <Empty title={names.loading ? "Loading" : "No key names"} />}
        <div className="sx-pad" />
      </div>
    </div>
  );
}

function KeyRow({ name, present, editing, onEdit, primary }: { primary?: boolean; name: string; present: boolean; editing: boolean; onEdit: (v: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [title, desc] = WHAT[name] ?? [name, ""];
  const isUrl = name === "rpc_url" || name === "bsc_rpc_url" || name === "elysium_rpc_url";

  const save = async () => {
    const el = input.current;
    if (!el) return;
    let value = el.value;
    el.value = ""; // wipe before the call goes out
    if (!value.trim()) return;
    setBusy(true); setErr(null);
    try {
      await call("sys.keys.set", { name, value: value.trim() });
      keyCell.update((k) => ({ ...k, [name]: true }));
      setOk("Saved"); setTimeout(() => setOk(null), 2500);
      onEdit(false);
    } catch (e) { setErr(errMsg(e)); } finally { value = ""; setBusy(false); }
  };
  const del = async () => {
    setBusy(true); setErr(null);
    try {
      await call("sys.keys.delete", { name });
      keyCell.update((k) => ({ ...k, [name]: false }));
      setConfirm(false);
      setOk("Deleted"); setTimeout(() => setOk(null), 2500);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };

  return (
    <div className={"sx-row ky-row" + (editing ? " editing" : "") + (confirm ? " confirm" : "")}>
      <div className="row" style={{ gap: 10, alignItems: "center" }}>
        <span className={"sx-gate " + (present ? "pos" : "off")}>{present ? "SET" : "OFF"}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 7 }}>
            <span className="sx-name">{title}</span>
            {ok ? <span className="ky-ok">{ok}</span> : null}
          </div>
          <div className="sx-desc">{desc}</div>
        </div>
        {confirm ? (
          <>
            <span className="ky-ask">Delete this key?</span>
            <button className="sx-stop sm" onClick={del} disabled={busy}>Delete</button>
            <button className="sx-fac sm" onClick={() => setConfirm(false)}>Keep</button>
          </>
        ) : editing ? null : present ? (
          <>
            <button className="sx-fac sm" onClick={() => { onEdit(true); setErr(null); }}>Replace</button>
            <button className="btn ghost icon" title="Delete key" aria-label={"Delete " + title} disabled={busy} onClick={() => setConfirm(true)}><Icon name="trash" size={12} /></button>
          </>
        ) : (
          <button className={(primary ? "sx-go" : "sx-fac") + " sm"} onClick={() => { onEdit(true); setErr(null); }}><Icon name="plus" size={11} />Add</button>
        )}
      </div>
      {editing ? (
        <form className="row ky-form sx-in" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input ref={input} className="input mono grow" type="password" autoFocus autoComplete="off" spellCheck={false} placeholder={`Paste the ${title}${isUrl ? " URL" : /key|token/i.test(title) ? "" : " key"}`}
            onKeyDown={(e) => { if (e.key === "Escape") { (e.target as HTMLInputElement).value = ""; onEdit(false); } }} />
          <button className="sx-go" disabled={busy}>{busy ? "Saving…" : <>Save to the secure store<Arrow size={12} /></>}</button>
          <button type="button" className="sx-fac" onClick={() => { if (input.current) input.current.value = ""; onEdit(false); }}>Cancel</button>
        </form>
      ) : null}
      {err ? <div className="neg ky-err">{err}</div> : null}
    </div>
  );
}

/**
 * Linux without a keyring keeps keys in a file sealed with a passphrase. Until it is given, nothing can be read or
 * stored; the passphrase goes to the agent once and is never saved or shown.
 */
function Unlock({ info, onDone }: { info: SecretStoreInfo; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (!pw) return;
    setBusy(true); setErr(null);
    try { await call("sys.secrets.unlock", { passphrase: pw }); setPw(""); onDone(); }
    catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <form className="sx-board sx-in" onSubmit={go}>
      <Icon name="lock" size={20} />
      <div className="grow col" style={{ gap: 6 }}>
        <div className="sx-board-t">Unlock the key file</div>
        <div className="sx-board-s">{info.reason || "This computer has no keyring, so keys are kept in a file sealed with your passphrase. Give it once per start."}</div>
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Passphrase" />
          <button className="sx-fac" disabled={busy || !pw}>{busy ? "Unlocking…" : "Unlock"}</button>
        </div>
        {err ? <div className="neg" style={{ fontSize: 12 }}>{err}</div> : null}
      </div>
    </form>
  );
}
