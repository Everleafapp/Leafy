/**
 * Dock.tsx — the rail down the left: every app in four groups (trade, mind, intel, system), what is open and
 * focused, where the agent is working, approvals waiting; the agent's berth at its foot.
 * A click opens an app, brings it forward, or tucks it away when it is already in front.
 */
import { useState } from "react";
import type { AppId } from "../../../../shared/contract.ts";
import { useCell } from "../lib/store.ts";
import { approvals } from "../lib/live.ts";
import { APPS, DOCK_ORDER, GROUP_NAMES } from "./registry.ts";
import { wm, open, focus, minimize, agentTouch } from "./wm.ts";
import { Icon } from "../ui/icons.tsx";
import { useNow } from "../ui/kit.tsx";
import { paletteOpen } from "./Palette.tsx";
import { MOD } from "./platform.ts";

export function Dock() {
  const s = useCell(wm);
  const touch = useCell(agentTouch);
  const ap = useCell(approvals);
  const now = useNow(1000);
  const [tip, setTip] = useState<{ y: number; text: string; key?: string } | null>(null);

  const click = (id: AppId) => {
    const w = s.wins[id];
    if (!w) open(id);
    else if (w.min) focus(id);
    else if (s.focus === id) minimize(id);
    else focus(id);
  };
  const hover = (text: string, key?: string) => (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ y: r.top + r.height / 2 - 12, text, key });
  };

  let lastGroup = "";
  return (
    <nav className="rail" aria-label="Apps">
      <div className="rail-apps" onScroll={() => setTip(null)}>
        <button className="dk cmd" onClick={() => paletteOpen.set(true)} onMouseEnter={hover("Open anything", MOD + "K")} onMouseLeave={() => setTip(null)} aria-label="Open anything">
          <Icon name="search" size={16} />
        </button>
        {DOCK_ORDER.map((id) => {
          const meta = APPS[id];
          const w = s.wins[id];
          const head = meta.group !== lastGroup;
          lastGroup = meta.group;
          const on = s.focus === id && w && !w.min;
          const cls = "dk" + (w ? " open" : "") + (on ? " focused" : "");
          const agentHere = now - (touch[id] ?? 0) < 8000;
          const badge = id === "chat" && ap.length ? ap.length : 0;
          return (
            <span key={id} style={{ display: "contents" }}>
              {head ? <><span className="sep" /><span className="grp-l">{GROUP_NAMES[meta.group]}</span></> : null}
              <button className={cls} onClick={() => click(id)} data-everleaf-target={"app:" + id} aria-label={meta.title} aria-pressed={!!on}
                onMouseEnter={hover(meta.title + (w?.min ? " (tucked away)" : ""))} onMouseLeave={() => setTip(null)}>
                <Icon name={id} size={17} />
                {agentHere ? <span className="agentdot" title="The agent is working here" /> : null}
                {badge ? <span className="badge">{badge}</span> : null}
              </button>
            </span>
          );
        })}
      </div>
      {/* The agent's berth: the orb sits here unless the owner drags it somewhere else (os/Orb.tsx). */}
      <div className="rail-berth" aria-hidden><span className="berth-l">Leafy</span></div>
      {tip ? <div className="tip" style={{ left: "calc(var(--rail-w) + 6px)", top: tip.y }}>{tip.text}{tip.key ? <kbd>{tip.key}</kbd> : null}</div> : null}
    </nav>
  );
}
