/**
 * Orb.tsx — the agent itself, on every screen: a signal-yellow tile carrying the
 * mark (a "you are here" dot and the wayfinding arrow). The agent is the announcement. Its motion follows agent.state
 * (idle, watching, thinking, acting, trading, listening, speaking, error), it
 * drifts toward wherever the agent is working and returns home, it asks
 * visibly when an approval is pending, and hovering opens its mind: the live
 * thought stream, vitals, approvals, and a line to talk to it (chat.send via "orb").
 */
import { useEffect, useRef, useState } from "react";
import type { AgentState, ChatMessage, Ref, ToolCall } from "../../../../shared/contract.ts";
import { Cell, useCell } from "../lib/store.ts";
import { agent, thoughts, approvals, portfolio, engine, openPos, voiceState, link, has, lastAction } from "../lib/live.ts";
import { call, on, errMsg } from "../lib/bridge.ts";
import * as f from "../lib/fmt.ts";
import { unitOf } from "../lib/chain.ts";
import { open as openApp, shownSpace } from "./wm.ts";
import { ApprovalCard } from "../ui/Approval.tsx";
import { useNow } from "../ui/kit.tsx";
import { Icon } from "../ui/icons.tsx";
import { flashRefs } from "./Lines.tsx";

export const orbOpen = new Cell(false);
/** Where the orb wants to be (desk coords), set by the pointer when the agent works somewhere. */
export const orbGoal = { x: -1, y: -1, until: 0 };
/** Current orb centre in viewport coords, for the thought lines. */
export const orbPos = { x: 0, y: 0, r: 14 };

const SIZE = 64;
const HOME_KEY = "leafy.orb.home";

/** Home is the berth at the foot of the rail, unless the owner dragged the agent somewhere else. */
type Home = { dock: true } | { dock?: false; fx: number; fy: number };
function loadHome(): Home {
  try { const v = JSON.parse(localStorage.getItem(HOME_KEY) || "null"); if (v && typeof v.fx === "number") return { fx: v.fx, fy: v.fy }; } catch { /* */ }
  return { dock: true };
}
function berth(layer: DOMRect): { x: number; y: number } {
  const b = document.querySelector(".rail-berth")?.getBoundingClientRect();
  if (b && b.width > 0) return { x: b.left + (b.width - SIZE) / 2 - layer.left, y: b.top + 2 - layer.top };
  return { x: 0, y: layer.height - SIZE - 32 };
}
/** A drop over the rail's foot sends the agent home. */
function overBerth(x: number, y: number): boolean {
  const b = document.querySelector(".rail-berth")?.getBoundingClientRect();
  return !!b && x >= b.left && x <= b.right + 24 && y >= b.top - 24;
}

/* ── the canvas animation ───────────────────────────────────────────── */
/** A square-cut ring centred on (cx, cy), half-size h: the agent is the Leafy tile and its marks are hairline frames. */
function rsq(g: CanvasRenderingContext2D, cx: number, cy: number, h: number, r = 4) {
  g.beginPath();
  g.roundRect(cx - h, cy - h, h * 2, h * 2, Math.min(r * 0.5, h * 0.3));
}
/** The leaf of the mark (outline and stem, from the brand kit's mark.json), radius r, centred on the origin. */
const LEAF_OUTLINE = typeof Path2D === "function" ? new Path2D("M500.0 722.0C495.7 722.0 493.0 729.3 487.0 716.0C481.0 702.7 479.0 668.2 464.1 642.4C449.2 616.6 426.5 588.3 397.7 561.3C368.9 534.2 327.3 504.3 291.2 480.2C255.2 456.1 216.4 435.5 181.2 416.7C145.9 397.9 97.9 384.4 79.7 367.3C61.5 350.2 61.9 334.6 72.0 313.9C82.2 293.2 113.8 262.7 140.7 243.2C167.5 223.6 202.4 211.9 233.2 196.4C264.1 180.9 300.1 159.4 325.8 150.1C351.5 140.9 365.3 139.5 387.4 140.8C409.6 142.2 440.0 146.6 458.7 158.1C477.5 169.5 486.2 209.6 500.0 209.6C513.8 209.6 522.5 169.5 541.3 158.1C560.0 146.6 590.4 142.2 612.6 140.8C634.7 139.5 648.5 140.9 674.2 150.1C699.9 159.4 735.9 180.9 766.8 196.4C797.6 211.9 832.5 223.6 859.3 243.2C886.2 262.7 917.8 293.2 928.0 313.9C938.1 334.6 938.5 350.2 920.3 367.3C902.1 384.4 854.1 397.9 818.8 416.7C783.6 435.5 744.8 456.1 708.8 480.2C672.7 504.3 631.1 534.2 602.3 561.3C573.5 588.3 550.8 616.6 535.9 642.4C521.0 668.2 519.0 702.7 513.0 716.0C507.0 729.3 504.3 722.0 500.0 722.0Z") : null;
const LEAF_STEM = typeof Path2D === "function" ? new Path2D("M522.0 895.0C519.3 881.7 509.7 843.5 506.0 815.0C502.3 786.5 501.0 739.2 500.0 724.0") : null;
function star(g: CanvasRenderingContext2D, r: number) {
  if (!LEAF_OUTLINE || !LEAF_STEM) return;
  const k = r / 430;
  g.save();
  g.scale(k, k);
  g.translate(-500, -518);
  g.fill(LEAF_OUTLINE);
  g.lineWidth = 58; g.lineCap = "round"; g.strokeStyle = g.fillStyle as string;
  g.stroke(LEAF_STEM);
  g.restore();
}
const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function useOrbCanvas(cv: React.RefObject<HTMLCanvasElement | null>, getState: () => { s: AgentState; ask: boolean; level: number; hot: number }) {
  useEffect(() => {
    const c = cv.current!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    c.width = SIZE * dpr; c.height = SIZE * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    const SIGNAL = "25,194,168", RED = "210,59,44", AMBER = "214,150,20";
    const LIT = "#3fe3c9", TILE = "#0d1211", LEAF = "#eceeed";
    let raf = 0, t = 0, last = performance.now(), energy = 0.3, lastDraw = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - lastDraw < 30) return; // ~33 fps is plenty for a 64 px tile
      lastDraw = now;
      const still = reduceMotion();
      const dt = Math.min(0.1, (now - last) / 1000); last = now; t += still ? 0 : dt;
      const { s, ask, level, hot } = getState();
      const target = { idle: 0.15, watching: 0.35, thinking: 0.75, acting: 0.85, trading: 1, listening: 0.5, speaking: 0.7, error: 0.6 }[s] + hot * 0.4;
      energy += (Math.min(1.2, target) - energy) * Math.min(1, dt * 3);
      const cx = SIZE / 2, cy = SIZE / 2;
      g.clearRect(0, 0, SIZE, SIZE);
      const err = s === "error";
      const hue = err ? RED : SIGNAL;
      const H = 17 + (s === "trading" ? 1 : 0) + (still ? 0 : Math.sin(t * (1.1 + energy * 1.6)) * 0.35 * energy);
      g.lineJoin = "round"; g.lineCap = "round";
      // state marks around the disc: thin halos, not glow
      if (s === "watching" || s === "idle") {
        const p = (t * (s === "idle" ? 0.12 : 0.35)) % 1;
        g.strokeStyle = `rgba(${hue},${s === "idle" ? 0.28 : 0.6})`; g.lineWidth = 1.5;
        g.setLineDash([10, 8]); g.lineDashOffset = -p * 72;
        rsq(g, cx, cy, H + 6, 8); g.stroke(); g.setLineDash([]);
      } else if (s === "thinking") {
        for (let k = 0; k < 2; k++) {
          g.strokeStyle = `rgba(${hue},${0.8 - k * 0.3})`; g.lineWidth = 1.6 - k * 0.4;
          g.setLineDash([6 + k * 4, 6]); g.lineDashOffset = (k % 2 ? 1 : -1) * t * (22 + k * 10);
          rsq(g, cx, cy, H + 5 + k * 4, 8 + k * 2); g.stroke();
        }
        g.setLineDash([]);
      } else if (s === "acting" || s === "trading") {
        const per = s === "trading" ? 0.7 : 1.1;
        for (let k = 0; k < 2; k++) {
          const p = ((t / per) + k * 0.5) % 1;
          g.strokeStyle = `rgba(${hue},${(1 - p) * 0.85})`; g.lineWidth = s === "trading" ? 2.2 : 1.5;
          rsq(g, cx, cy, H + 2 + p * 14, 6 + p * 6); g.stroke();
        }
      } else if (s === "listening") {
        g.strokeStyle = `rgba(${hue},0.85)`; g.lineWidth = 2;
        for (let k = 0; k < 5; k++) {
          const hgt = 3 + Math.abs(Math.sin(t * 7 + k * 1.3)) * (3 + level * 10);
          const x = cx - 10 + k * 5;
          g.beginPath(); g.moveTo(x, cy + H + 9 - hgt / 2); g.lineTo(x, cy + H + 9 + hgt / 2); g.stroke();
        }
      } else if (s === "speaking") {
        for (let k = 0; k < 3; k++) { const p = (t * 0.9 + k / 3) % 1; g.strokeStyle = `rgba(${hue},${(1 - p) * 0.75})`; g.lineWidth = 1.6; g.beginPath(); g.arc(cx + H, cy - H, 4 + p * 12, -Math.PI / 2, 0); g.stroke(); }
      } else if (err) {
        if (still || Math.sin(t * 10) > 0) { g.strokeStyle = `rgba(${RED},0.95)`; g.lineWidth = 2; rsq(g, cx, cy, H + 5, 8); g.stroke(); }
      }
      if (ask) {
        const p = still ? 1 : (Math.sin(t * 4) + 1) / 2;
        g.strokeStyle = `rgba(${AMBER},${0.6 + p * 0.4})`; g.lineWidth = 2;
        g.setLineDash([4, 4]); g.lineDashOffset = -t * 12;
        rsq(g, cx, cy, H + 12, 12); g.stroke(); g.setLineDash([]);
      }
      // the tile: flat ink, square-cut, a hairline rim so it reads on the night ground too
      g.fillStyle = err ? "#ad291c" : TILE;
      rsq(g, cx, cy, H, 6); g.fill();
      g.strokeStyle = "rgba(232,236,235,0.28)"; g.lineWidth = 1; rsq(g, cx, cy, H - 0.5, 6); g.stroke();
      // the mark: the leaf, swaying while the agent thinks, beating while it acts; its next key lit
      const beat = still ? 0 : (s === "acting" || s === "trading" ? Math.sin(t * 9) * 0.9 : s === "thinking" ? Math.sin(t * 3) * 0.5 : 0);
      g.save();
      g.translate(cx, cy);
      if (!still && s === "thinking") g.rotate(Math.sin(t * 1.6) * 0.22);
      g.fillStyle = LEAF;
      const lr = H * 0.62 + beat;
      star(g, lr);
      if (!err) { const k = lr / 430; g.fillStyle = LIT; g.beginPath(); g.arc((655.4 - 500) * k, (255.6 - 518) * k, Math.max(1.4, 26 * k), 0, Math.PI * 2); g.fill(); }
      g.restore();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [cv, getState]);
}

/* ── the orb's conversation ─────────────────────────────────────────── */
interface Reply { sessionId: string; messageId?: string; text: string; thinking: string; tools: ToolCall[]; done: boolean; error?: string }
const SESSION_KEY = "leafy.orb.session";

function useOrbChat() {
  const [reply, setReply] = useState<Reply | null>(null);
  const cur = useRef<Reply | null>(null);
  const set = (r: Reply | null) => { cur.current = r; setReply(r ? { ...r } : null); };
  useEffect(() => {
    const offs = [
      on("chat.message", (m: ChatMessage) => {
        const r = cur.current;
        if (r && m.sessionId === r.sessionId && m.role === "assistant" && !r.done && (!r.messageId || r.messageId === m.id)) { r.messageId = m.id; if (m.text) r.text = m.text; set(r); }
      }),
      on("chat.delta", (d: { sessionId: string; messageId: string; text?: string; thinking?: string }) => {
        const r = cur.current;
        if (!r || d.sessionId !== r.sessionId || (r.messageId && d.messageId !== r.messageId)) return;
        r.messageId = d.messageId;
        if (d.text) r.text += d.text;
        if (d.thinking) r.thinking += d.thinking;
        set(r);
      }),
      on("chat.tool", (d: { sessionId: string; messageId: string; tool: ToolCall }) => {
        const r = cur.current;
        if (!r || d.sessionId !== r.sessionId) return;
        r.tools = [...r.tools.filter((x) => x.id !== d.tool.id), d.tool];
        set(r);
      }),
      on("chat.done", (m: ChatMessage) => {
        const r = cur.current;
        if (!r || m.sessionId !== r.sessionId || m.role !== "assistant") return;
        r.text = m.text || r.text; r.done = true; set(r);
      }),
    ];
    return () => offs.forEach((o) => o());
  }, []);
  const send = async (text: string) => {
    let sid: string | undefined;
    try { sid = localStorage.getItem(SESSION_KEY) || undefined; } catch { /* */ }
    set({ sessionId: sid ?? "", text: "", thinking: "", tools: [], done: false });
    try {
      const r = (await call("chat.send", { text, via: "orb", sessionId: sid })) as { sessionId: string; messageId: string };
      try { localStorage.setItem(SESSION_KEY, r.sessionId); } catch { /* */ }
      const c = cur.current!;
      c.sessionId = r.sessionId;
      set(c);
    } catch (e) {
      set({ sessionId: sid ?? "", text: "", thinking: "", tools: [], done: true, error: errMsg(e) });
    }
  };
  return { reply, send, clear: () => set(null) };
}

/* ── component ──────────────────────────────────────────────────────── */
export function Orb() {
  const ref = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const st = useCell(agent);
  const vs = useCell(voiceState);
  const ap = useCell(approvals);
  const isOpen = useCell(orbOpen);
  const lk = useCell(link);
  const [pinned, setPinned] = useState(false);
  const [home, setHome] = useState<Home>(loadHome);
  const [docked, setDocked] = useState(true);
  const hoverT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [panelSide, setPanelSide] = useState({ left: true, up: true });

  const shown: AgentState = vs.state === "listening" || vs.state === "hearing" ? "listening" : vs.state === "speaking" ? "speaking" : st.state;
  const live = useRef({ s: shown, ask: ap.length > 0, level: vs.level, hot: 0 });
  live.current.s = !lk.connected ? "idle" : shown;
  live.current.ask = ap.length > 0;
  live.current.level = vs.level;
  const getState = useRef(() => live.current).current;
  useOrbCanvas(cv, getState);

  // Each action makes the orb hotter for a moment.
  useEffect(() => lastAction.subscribe(() => { live.current.hot = 1; }), []);

  // Motion: spring toward the goal (or home), gentle bob, decay of heat.
  // The desk rect is measured on resize only, so the loop never forces layout.
  useEffect(() => {
    let raf = 0, x = -1, y = -1, vx = 0, vy = 0, last = performance.now();
    const el0 = ref.current!;
    let desk = el0.parentElement!.getBoundingClientRect();
    let dockAt = berth(desk);
    const ro = new ResizeObserver(() => { desk = el0.parentElement!.getBoundingClientRect(); dockAt = berth(desk); });
    ro.observe(el0.parentElement!);
    const reBerth = setInterval(() => { dockAt = berth(desk); }, 500); // the dock's free space moves as apps open and the pill comes and goes
    let wasDocked = true;
    let lastView = shownSpace(), jumpAt = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const el = ref.current; if (!el) return;
      const dragging = el.classList.contains("drag");
      // Entering the person's own space: the orb does not fly across their windows. A moment later
      // (once the pill has rendered and the berth beside it is known) it fades in at home.
      const view = shownSpace();
      if (view !== lastView) { lastView = view; jumpAt = view !== "agent" ? now + 80 : 0; }
      let jump = false;
      if (jumpAt && now >= jumpAt) { jumpAt = 0; dockAt = berth(desk); jump = true; }
      const hx = home.dock ? dockAt.x : Math.max(8, Math.min(desk.width - SIZE - 8, home.fx * (desk.width - SIZE - 16) + 8));
      const hy = home.dock ? dockAt.y : Math.max(8, Math.min(desk.height - SIZE - 8, home.fy * (desk.height - SIZE - 16) + 8));
      let gx = hx, gy = hy;
      // In the person's own space the orb stays home: it does not fly over their windows.
      const away = orbGoal.until > Date.now() && !dragging && !orbOpen.get() && shownSpace() === "agent";
      if (away) { gx = orbGoal.x; gy = orbGoal.y; }
      if (jump && !dragging && x >= 0 && Math.hypot(x - gx, y - gy) > 40) {
        x = gx; y = gy; vx = 0; vy = 0;
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
      }
      const nowDocked = !!home.dock && !away && !dragging && Math.hypot(x - hx, y - hy) < 24;
      if (nowDocked !== wasDocked) { wasDocked = nowDocked; setDocked(nowDocked); }
      if (dragging) { gx = Number(el.dataset.dx); gy = Number(el.dataset.dy); }
      if (x < 0) { x = gx; y = gy; }
      const k = dragging ? 60 : 9, d = dragging ? 14 : 5.2;
      vx += ((gx - x) * k - vx * d) * dt; vy += ((gy - y) * k - vy * d) * dt;
      x += vx * dt; y += vy * dt;
      const bob = wasDocked ? 0 : Math.sin(now / 900) * 2.2;
      el.style.transform = `translate(${x.toFixed(1)}px, ${(y + bob).toFixed(1)}px)`;
      orbPos.x = desk.left + x + SIZE / 2; orbPos.y = desk.top + y + bob + SIZE / 2;
      live.current.hot = Math.max(0, live.current.hot - dt * 0.5);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); clearInterval(reBerth); };
  }, [home]);

  // Open the mind on hover; keep it while pinned, typing, or a reply streams.
  const enter = () => { if (hoverT.current) clearTimeout(hoverT.current); hoverT.current = setTimeout(() => { place(); orbOpen.set(true); }, 140); };
  const leave = () => { if (hoverT.current) clearTimeout(hoverT.current); hoverT.current = setTimeout(() => { if (!pinned && !document.activeElement?.closest(".mind")) orbOpen.set(false); }, 420); };
  const place = () => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect(), d = el.parentElement!.getBoundingClientRect();
    setPanelSide({ left: r.left - d.left > 400, up: r.top - d.top > 300 });
  };
  useEffect(() => { if (isOpen) place(); }, [isOpen]);

  // Drag to move it out of the way; the release point becomes home.
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = ref.current!;
    const desk = el.parentElement!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const ox = e.clientX - r.left, oy = e.clientY - r.top;
    const sx = e.clientX, sy = e.clientY;
    let dragging = false;
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or lost pointer */ }
    const mv = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      if (!dragging) { dragging = true; el.classList.add("drag"); orbOpen.set(false); }
      el.dataset.dx = String(ev.clientX - desk.left - ox); el.dataset.dy = String(ev.clientY - desk.top - oy);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up);
      if (!dragging) { place(); setPinned(true); orbOpen.set(true); return; }
      el.classList.remove("drag");
      const fx = (ev.clientX - desk.left - ox - 8) / (desk.width - SIZE - 16), fy = (ev.clientY - desk.top - oy - 8) / (desk.height - SIZE - 16);
      // dropped on the dock: back to the berth; anywhere else becomes the new home
      const onDock = overBerth(ev.clientX, ev.clientY);
      const h: Home = onDock ? { dock: true } : { fx: Math.max(0, Math.min(1, fx)), fy: Math.max(0, Math.min(1, fy)) };
      setHome(h);
      try { if (onDock) localStorage.removeItem(HOME_KEY); else localStorage.setItem(HOME_KEY, JSON.stringify(h)); } catch { /* */ }
    };
    el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up);
  };

  const label = !lk.connected ? "offline" : shown;
  return (
    <div ref={ref} className={"orb" + (docked ? " docked" : "")} data-overlay onPointerEnter={enter} onPointerLeave={leave} onPointerDown={down} data-everleaf-target="orb" aria-label={"The agent is " + label}>
      <canvas ref={cv} />
      <span className="orb-tag">{ap.length ? <span className="cau">needs you</span> : label}</span>
      {ap.length && !isOpen ? <AskBubble left={panelSide.left} onOpen={() => { place(); orbOpen.set(true); setPinned(true); }} title={ap[0].title} /> : null}
      {isOpen ? (
        <div className="mind" style={{ [panelSide.left ? "right" : "left"]: SIZE + 4, [panelSide.up ? "bottom" : "top"]: 0 }}
          onPointerEnter={enter} onPointerLeave={leave} onPointerDown={(e) => e.stopPropagation()}>
          <Mind pinned={pinned} setPinned={setPinned} />
        </div>
      ) : null}
    </div>
  );
}

function AskBubble({ title, onOpen, left }: { title: string; onOpen: () => void; left: boolean }) {
  return (
    <div className="appr" onPointerDown={(e) => { e.stopPropagation(); onOpen(); }}
      style={{ position: "absolute", [left ? "right" : "left"]: SIZE + 2, top: 6, width: 230, padding: "6px 8px", cursor: "pointer", pointerEvents: "auto", boxShadow: "0 10px 28px rgba(36, 64, 110, 0.45)", background: "var(--panel)" }}>
      <div className="t"><span className="chip cau">Approve?</span><span className="ttl ellipsis" style={{ fontSize: 11.5 }}>{title}</span></div>
    </div>
  );
}

function Mind({ pinned, setPinned }: { pinned: boolean; setPinned: (v: boolean) => void }) {
  const st = useCell(agent);
  const th = useCell(thoughts);
  const ap = useCell(approvals);
  const pf = useCell(portfolio);
  const tr = useCell(engine);
  const op = useCell(openPos);
  const now = useNow(1000);
  const { reply, send, clear } = useOrbChat();
  const [text, setText] = useState("");
  const stream = useRef<HTMLDivElement>(null);
  const recent = th.slice(-40);
  const perMin = th.filter((t) => now - t.at < 60_000).length;
  useEffect(() => { const el = stream.current; if (el) el.scrollTop = el.scrollHeight; }, [th.length]);
  const canChat = has("chat.send");
  const openRef = (r: Ref) => {
    if (r.type === "memory") openApp("memory", { id: r.id });
    else if (r.type === "token") openApp("feed", { mint: r.id });
    else if (r.type === "position") openApp("positions", { id: r.id });
    else if (r.type === "wallet") openApp("wallets", { address: r.id });
  };
  return (
    <>
      <div className="hd">
        <span className="state">{st.state}</span>
        <span className="detail grow ellipsis">{st.detail || "—"}</span>
        <button className="btn sm" style={pinned ? { background: "var(--ink)", color: "var(--signal)" } : undefined} onClick={() => setPinned(!pinned)} title="Keep open" aria-pressed={pinned}>{pinned ? "Pinned" : "Pin"}</button>
        <button className="btn sm ghost icon" onClick={() => { setPinned(false); orbOpen.set(false); }} title="Close (esc)" aria-label="Close"><Icon name="close" size={12} /></button>
      </div>
      <div className="vit">
        <div><span className="cap">Equity</span><span className="num">{f.sol(pf?.equitySol, 3)}{pf ? <small className="mute"> {unitOf(pf)}</small> : null}</span></div>
        <div><span className="cap">Open</span><span className="num">{has("trade.positions") ? op.size : f.DASH}</span></div>
        <div><span className="cap">Tape</span><span className="num">{tr ? f.int(tr.eventsPerSec) + "/s" : f.DASH}</span></div>
        <div><span className="cap">Thoughts</span><span className="num">{perMin}/m</span></div>
      </div>
      {ap.length ? <div style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6, borderBottom: "1px solid var(--line2)", maxHeight: 300, overflow: "auto" }}>{ap.map((a) => <ApprovalCard key={a.id} a={a} compact />)}</div> : null}
      <div className="stream" ref={stream}>
        {recent.length ? recent.map((t, i) => (
          <div key={t.id} className={"mind-th" + (i >= recent.length - 3 ? " fresh" : "")} onPointerEnter={() => t.refs.length && flashRefs(t.refs)}>
            <span className="mt">{f.clock(t.at)}</span>
            <span className={"mk " + t.kind} title={t.kind} />
            <span className="mtx">
              {t.text}
              {t.refs.length ? <> {t.refs.filter((r) => r.type !== "app").slice(0, 3).map((r) => <span key={r.type + r.id} className="mref" style={{ cursor: "pointer", marginLeft: 6, fontSize: 11 }} onClick={() => openRef(r)}>↗{r.label ?? r.type}</span>)}</> : null}
            </span>
          </div>
        )) : <div className="empty" style={{ minHeight: 100 }}><span className="d">{has("agent.thoughts") || has("agent.state") ? "No thoughts yet. The agent thinks out loud when a module is working." : "The agent module is not running, so there is no thought stream yet."}</span></div>}
      </div>
      {reply ? (
        <div className="reply">
          <span className="cap sm agent who">Leafy {reply.done ? "" : "· replying"}</span>
          {reply.error ? <span className="neg">{reply.error}</span> : null}
          {reply.tools.map((t) => <div key={t.id} className="mono dim" style={{ fontSize: 10.5 }}>{t.status === "running" ? "⋯" : t.status === "ok" ? "✓" : "✗"} {t.name}</div>)}
          {reply.text || (!reply.done && !reply.error ? <span className="dim">{reply.thinking ? "thinking: " + reply.thinking.slice(-120) : "…"}</span> : null)}
        </div>
      ) : null}
      <form onSubmit={(e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(""); send(v); }}>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={canChat ? "Ask the agent, or tell it what to do…" : "Chat module offline"} disabled={!canChat}
          onKeyDown={(e) => { if (e.key === "Escape") { (e.target as HTMLInputElement).blur(); orbOpen.set(false); } }} />
        {reply?.done ? <button type="button" className="btn ghost sm" onClick={clear}>Clear</button> : null}
        <button className="btn primary" disabled={!canChat || !text.trim()}>Send</button>
      </form>
    </>
  );
}
