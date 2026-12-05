/** kit.tsx — the small parts every app is built from, in the Seed Vault look (see styles.css and brand/README.md). */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useCell } from "../lib/store.ts";
import { link } from "../lib/live.ts";
import { Icon } from "./icons.tsx";
import { MARK } from "./markGeometry.ts";

/** Honest empty state. */
export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: Parameters<typeof Icon>[0]["name"] }) {
  return (
    <div className="empty">
      {icon ? <Icon name={icon} size={20} className="mute" /> : <Star size={18} />}
      <div className="t">{title}</div>
      {children ? <div className="d">{children}</div> : null}
    </div>
  );
}

/** The daemon has no such module yet (E_NO_METHOD) or the link is down. Never a fake. */
export function Offline({ module, methods }: { module: string; methods?: string[] }) {
  const lk = useCell(link);
  if (!lk.connected) {
    return (
      <div className="empty">
        <span className="offline-badge">Agent {lk.daemon === "starting" ? "starting" : "not running"}</span>
        <div className="d">{lk.note || "Reconnecting to the agent. Nothing is shown until it answers."}</div>
      </div>
    );
  }
  return (
    <div className="empty">
      <span className="offline-badge">{module} offline</span>
      <div className="d">The daemon is running but has no {module.toLowerCase()} module yet, so there is nothing real to show here.</div>
      {methods?.length ? <div className="mono">{methods.join("  ")}</div> : null}
    </div>
  );
}

export function Gate({ ok, module, methods, children }: { ok: boolean | null; module: string; methods?: string[]; children: ReactNode }) {
  const lk = useCell(link);
  if (!lk.connected || ok === false) return <Offline module={module} methods={methods} />;
  if (ok === null) return <div className="empty"><span className="cap">Linking…</span></div>;
  return <>{children}</>;
}

export function Switch({ on, onChange, label, agent, disabled, title }: { on: boolean; onChange: (v: boolean) => void; label?: string; agent?: boolean; disabled?: boolean; title?: string }) {
  return (
    <button className={"sw" + (on ? " on" : "") + (agent ? " agentc" : "")} onClick={() => onChange(!on)} disabled={disabled} title={title} role="switch" aria-checked={on}>
      <span className="track"><span className="knob" /></span>
      {label ? <span className="cap">{label}</span> : null}
    </button>
  );
}

/** A switch that hands the agent more authority: amber, and plainly worded about what turning it on allows. */
export function CautionSwitch({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: ReactNode; disabled?: boolean }) {
  return (
    <div className={"caution" + (on ? " on" : "")}>
      <Icon name="warn" size={13} />
      <div className="grow">
        <div className="caution-l">{label}</div>
        {hint ? <div className="caution-h">{hint}</div> : null}
      </div>
      <span className={"chip" + (on ? " cau" : "")}>{on ? "allowed" : "off"}</span>
      <Switch on={on} onChange={onChange} disabled={disabled} />
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange, counts }: { value: T; options: (T | [T, string])[]; onChange: (v: T) => void; counts?: Partial<Record<T, number>> }) {
  return (
    <div className="seg">
      {options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return (
          <button key={v} className={v === value ? "on" : ""} onClick={() => onChange(v)}>
            {l}{counts && counts[v] !== undefined ? <span className="n">{counts[v]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function Gauge({ value, max = 100, tone, marks }: { value?: number; max?: number; tone?: "pos" | "cau" | "neg" | "you"; marks?: number[] }) {
  const p = value === undefined ? 0 : Math.max(0, Math.min(1, value / max)) * 100;
  return (
    <div className="gauge">
      <i className={tone} style={{ width: p + "%" }} />
      {marks?.map((m) => <b key={m} style={{ left: (m / max) * 100 + "%" }} />)}
    </div>
  );
}

export function Tile({ label, children, sub, className }: { label: string; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={"tile " + (className ?? "")}>
      <span className="cap sm">{label}</span>
      <div className="v">{children}</div>
      {sub !== undefined ? <div className="s">{sub}</div> : null}
    </div>
  );
}

/** A deterministic glyph per token: symmetric 5×5 pattern from the mint, in neutral greys (colour is reserved for meaning).
 *  Drawn once per mint into a cached data: URL, so a long feed costs one <img> per row, not 25 SVG rects. */
const glyphCache = new Map<string, string>();
function glyphUrl(mint: string): string {
  let url = glyphCache.get(mint);
  if (url) return url;
  let h = 2166136261;
  for (let i = 0; i < mint.length; i++) { h ^= mint.charCodeAt(i); h = Math.imul(h, 16777619); }
  let rects = "";
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    if ((h >>> 0) % 100 < 46) {
      const sh = 96 + ((h >>> 8) % 70), fill = `rgb(${sh},${sh + 12},${sh + 30})`;
      rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="${fill}"/>`;
      if (x < 2) rects += `<rect x="${5 - x}" y="${y + 1}" width="1" height="1" fill="${fill}"/>`;
    }
  }
  url = "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="#eef3fa"/>${rects}</svg>`);
  if (glyphCache.size > 2000) glyphCache.clear();
  glyphCache.set(mint, url);
  return url;
}

export function TokenGlyph({ mint, symbol, size = 18, image }: { mint: string; symbol?: string; size?: number; image?: string }) {
  const [imgOk, setImgOk] = useState(true);
  if (image && imgOk && image.startsWith("https://")) {
    return <img className="glyph" width={size} height={size} src={"leafy://app/img?u=" + encodeURIComponent(image)} onError={() => setImgOk(false)} alt="" style={{ width: size, height: size }} />;
  }
  return <img className="glyph" width={size} height={size} src={glyphUrl(mint)} alt={symbol ?? ""} style={{ width: size, height: size }} draggable={false} />;
}

/** Live clock-driven re-render (for ages, countdowns). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/** Fixed-row virtual list: renders only what is visible. */
export interface VListApi { scrollToIndex(i: number, align?: "start" | "center" | "end" | "nearest"): void; scrollToBottom(): void; el(): HTMLDivElement | null }
export function VList<T>({ items, rowH = 26, render, overscan = 4, className, onScrollTop, onScrollBottom, api }: { items: T[]; rowH?: number; render: (item: T, i: number) => ReactNode; overscan?: number; className?: string; onScrollTop?: (atTop: boolean) => void; onScrollBottom?: (atBottom: boolean) => void; api?: React.RefObject<VListApi | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  if (api) api.current = {
    el: () => ref.current,
    scrollToBottom: () => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; },
    scrollToIndex: (i, align = "nearest") => {
      const el = ref.current; if (!el) return;
      const top = i * rowH, vis = el.clientHeight;
      let to = el.scrollTop;
      if (align === "start") to = top;
      else if (align === "center") to = top - vis / 2 + rowH / 2;
      else if (align === "end") to = top - vis + rowH;
      else if (top < el.scrollTop) to = top; else if (top + rowH > el.scrollTop + vis) to = top - vis + rowH;
      el.scrollTo({ top: Math.max(0, to), behavior: "smooth" });
    },
  };
  const [st, setSt] = useState(0);
  const [h, setH] = useState(400);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const first = Math.max(0, Math.floor(st / rowH) - overscan);
  const last = Math.min(items.length, Math.ceil((st + h) / rowH) + overscan);
  return (
    <div ref={ref} className={"scroll " + (className ?? "")} onScroll={(e) => { const el = e.target as HTMLDivElement, t = el.scrollTop; setSt(t); onScrollTop?.(t < 4); onScrollBottom?.(el.scrollHeight - t - el.clientHeight < 4); }}>
      <div style={{ height: items.length * rowH, position: "relative" }}>
        <div style={{ position: "absolute", top: first * rowH, left: 0, right: 0 }}>
          {items.slice(first, last).map((it, i) => render(it, first + i))}
        </div>
      </div>
    </div>
  );
}

/** Small inline sparkline on canvas. */
export function Spark({ data, w = 80, h = 18, tone }: { data: number[]; w?: number; h?: number; tone?: "pos" | "neg" | "auto" | "agent" }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = devicePixelRatio || 1;
    c.width = w * dpr; c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    if (data.length < 2) return;
    const lo = Math.min(...data), hi = Math.max(...data), span = hi - lo || 1;
    const col = token(tone === "agent" ? "--el-gold" : tone === "neg" || (tone === "auto" && data[data.length - 1] < data[0]) ? "--el-vermilion" : tone === "pos" || tone === "auto" ? "--el-chlorophyll" : "--el-silver-deep");
    g.beginPath();
    data.forEach((v, i) => { const x = (i / (data.length - 1)) * (w - 2) + 1, y = h - 2 - ((v - lo) / span) * (h - 4); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.strokeStyle = col; g.lineWidth = 1.2; g.stroke();
    g.lineTo(w - 1, h); g.lineTo(1, h); g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, h); grad.addColorStop(0, col + "2e"); grad.addColorStop(1, col + "00");
    g.fillStyle = grad; g.fill();
  }, [data, w, h, tone]);
  return <canvas ref={ref} style={{ width: w, height: h, display: "block" }} />;
}

/** Click-to-copy text (addresses, mints). */
export function Copy({ text, children }: { text: string; children: ReactNode }) {
  const [ok, setOk] = useState(false);
  return (
    <span className="sel" style={{ cursor: "copy" }} title="Copy" onClick={(e) => { e.stopPropagation(); if (copyText(text)) { setOk(true); setTimeout(() => setOk(false), 900); } }}>
      {children}{ok ? <span className="pos" style={{ marginLeft: 4, fontSize: 10 }}>copied</span> : null}
    </span>
  );
}

/** Copy without the clipboard permission (all permissions are denied in this app). */
export function copyText(text: string) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

/* ── Leafy parts: the leaf, the key-cell sign, gilt and quiet buttons, tags, tallies, the record ── */

/**
 * The key-cell sign: a 2 x 2 block of key cells, one lit (the website's Seed). The brand's small sign: live markers,
 * bullets, the loader. The lit cell is vault light; the others take the current colour, faint.
 */
export function Star({ size = 10, className, title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg className={"star" + (className ? " " + className : "")} width={size} height={size} viewBox="0 0 20 20" aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
      {title ? <title>{title}</title> : null}
      <rect className="c0" x="1" y="1" width="8" height="8" rx="1" fill="currentColor" opacity="0.35" />
      <rect className="c1" x="11" y="1" width="8" height="8" rx="1" />
      <rect className="c3" x="11" y="11" width="8" height="8" rx="1" fill="currentColor" opacity="0.35" />
      <rect className="c2" x="1" y="11" width="8" height="8" rx="1" fill="currentColor" opacity="0.35" />
    </svg>
  );
}
export const Seed = Star;

const veinD = (v: readonly (number | string)[]) => `M${v[1]} ${v[2]}${v[5]}`;
const LIT = MARK.tips[MARK.lit];

/** The Everleaf leaf, flat, in the current colour: veins cut through to the ground, the next key lit (vault light with `lit`). */
export function Mark({ size = 24, className, lit }: { size?: number; className?: string; lit?: boolean }) {
  const id = "mk" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const w = MARK.veinWidths;
  return (
    <svg className={className} width={size} height={size} viewBox={MARK.viewBox} aria-hidden style={{ flex: "none", display: "block" }}>
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="-40" y="-20" width="1100" height="1100">
          <rect x="-40" y="-20" width="1100" height="1100" fill="#fff" />
          {MARK.veins.map((v, i) => <path key={i} d={veinD(v)} fill="none" stroke="#000" strokeWidth={w[v[0] as number]} strokeLinecap="round" />)}
          {MARK.nodes.map(([lv, x, y], i) => (lv === 0 ? null : <circle key={i} cx={x} cy={y} r={lv === 3 ? w[3] * 1.5 : w[lv] * 0.95} fill="#000" />))}
          <circle cx={LIT[0]} cy={LIT[1]} r={w[3] * 3.4} fill="#000" />
        </mask>
      </defs>
      <g mask={`url(#${id})`}>
        <path d={MARK.outline} fill="currentColor" />
        <path d={MARK.stem} fill="none" stroke="currentColor" strokeWidth={w[0] + 4} strokeLinecap="round" />
      </g>
      <circle cx={LIT[0]} cy={LIT[1]} r={w[3] * 2.1} fill={lit ? "var(--el-gold)" : "currentColor"} />
    </svg>
  );
}

/** A hairline rule. */
export const StarRule = ({ className }: { className?: string }) => <div className={"star-rule" + (className ? " " + className : "")} aria-hidden />;

/** An arrow for a button that takes you somewhere. */
export function Arrow({ size = 16 }: { size?: number }) {
  return (
    <svg className="arr" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </svg>
  );
}

type BtnProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "className"> & { size?: "sm" | "lg"; arrow?: boolean; className?: string };

/** Gilt: the primary action, a flat vault-light fill. One per view. */
export function Gilt({ size, arrow, className, children, ...rest }: BtnProps) {
  return <button className={"gilt" + (size ? " " + size : "") + (className ? " " + className : "")} {...rest}>{children}{arrow ? <Arrow size={size === "lg" ? 19 : size === "sm" ? 13 : 15} /> : null}</button>;
}

/** Quiet: every other action, white with a hairline. */
export function Quiet({ size, arrow, className, children, ...rest }: BtnProps) {
  return <button className={"quiet" + (size ? " " + size : "") + (className ? " " + className : "")} {...rest}>{children}{arrow ? <Arrow size={size === "lg" ? 19 : size === "sm" ? 13 : 15} /> : null}</button>;
}

/** Tag: a small square label for a kind or a state. Chains use <Glass> (ui/ChainTag.tsx), never this. */
export function Tag({ children, on, size, title, className }: { children: ReactNode; on?: boolean; size?: "sm" | "lg"; title?: string; className?: string }) {
  return <span className={"tag" + (on ? " on" : "") + (size ? " " + size : "") + (className ? " " + className : "")} title={title}>{children}</span>;
}

/**
 * Tally: a live figure in tabular numerals. When the value changes it gets an ink underline for a
 * moment (one opacity/transform animation on a pseudo-element); the first render is never lit, and
 * prefers-reduced-motion skips it (styles.css).
 */
export function Tally({ value, pad = 0, className, title }: { value: string; pad?: number; className?: string; title?: string }) {
  const text = value.padStart(pad, " ");
  const prev = useRef<string | null>(null);
  const litAt = useRef(0);
  if (prev.current !== null && prev.current !== text) litAt.current = performance.now();
  useLayoutEffect(() => { prev.current = text; });
  const lit = performance.now() - litAt.current < 700;
  return <span key={lit ? litAt.current : 0} className={"tally" + (lit ? " lit" : "") + (className ? " " + className : "")} title={title}>{text}</span>;
}

/** Charter: a record, a plain white sheet with one hairline. The body on the left, the seal (what it comes to) on the right, or below with `vertical`. */
export function Charter({ body, seal, vertical, className }: { body: ReactNode; seal?: ReactNode; vertical?: boolean; className?: string }) {
  return (
    <div className={"charter" + (vertical ? " v" : "") + (className ? " " + className : "")}>
      <div className="charter-body">{body}</div>
      {seal ? <div className="charter-seal">{seal}</div> : null}
    </div>
  );
}

/** Reads a colour token off the document, for canvas drawing (follows the day / night theme). */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

