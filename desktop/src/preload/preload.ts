/**
 * preload.ts — the only bridge between the sandboxed UI and the main process:
 *   window.everleaf.call(method, params?)  → Promise<result>, rejects with {code, message}
 *   window.everleaf.on(topicPrefix, fn)    → unsubscribe()
 *   window.everleaf.status()               → {connected, daemon, demo, note?}
 *   window.everleaf.openUrl(url)           → true when an https link was handed to the browser
 * Nothing else is exposed: no ipcRenderer, no Node, no generic send.
 */
import { contextBridge, ipcRenderer } from "electron";

type Evt = { event: string; data: unknown; ts: number; seq: number };
const listeners = new Map<number, { prefix: string; fn: (e: Evt) => void }>();
let nextId = 1;

ipcRenderer.on("everleaf:evts", (_e, batch: Evt[]) => {
  if (!Array.isArray(batch)) return;
  for (const evt of batch) {
    if (!evt || typeof evt.event !== "string") continue;
    for (const l of listeners.values()) {
      if (l.prefix === "*" || evt.event.startsWith(l.prefix)) {
        try { l.fn(evt); } catch (err) { console.error("everleaf.on listener", err); }
      }
    }
  }
});

contextBridge.exposeInMainWorld("everleaf", {
  async call(method: string, params?: Record<string, unknown>) {
    const r = await ipcRenderer.invoke("everleaf:call", String(method), params ?? {});
    if (r && r.ok) return r.result;
    throw { code: r?.error?.code || "E_INTERNAL", message: r?.error?.message || "call failed" };
  },
  on(prefix: string, fn: (e: Evt) => void) {
    if (typeof fn !== "function") throw new TypeError("listener must be a function");
    const id = nextId++;
    listeners.set(id, { prefix: String(prefix), fn });
    return () => { listeners.delete(id); };
  },
  status() {
    return ipcRenderer.invoke("everleaf:status");
  },
  openUrl(url: string) {
    return ipcRenderer.invoke("everleaf:open-url", String(url));
  },
});
