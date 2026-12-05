/**
 * render.mjs: rasterises images with Electron's own Chromium (no image tools to install).
 * Run by make.mjs as `electron brand/build/render.mjs <jobs.json>`; each job is
 *   { src: "/abs/file.svg|png", out: "/abs/out.png", w, h, pad?: 0..0.5, bg?: "#rrggbb" }
 * and becomes a w x h PNG with the source centred and fitted (contain), transparent unless bg is set.
 */
import { app, BrowserWindow } from "electron";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const jobs = JSON.parse(readFileSync(process.argv[process.argv.length - 1], "utf8"));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-device-scale-factor", "1");
if (process.platform === "darwin") app.dock?.hide();

app.whenReady().then(async () => {
  const dir = mkdtempSync(join(tmpdir(), "leafy-render-"));
  const win = new BrowserWindow({ show: false, width: 256, height: 256, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setFrameRate(60);
  let n = 0;
  try {
    for (const j of jobs) {
      const pad = Math.round(Math.min(j.w, j.h) * (j.pad || 0));
      const html = join(dir, `j${n++}.html`);
      writeFileSync(html, `<!doctype html><html><body style="margin:0;width:${j.w}px;height:${j.h}px;overflow:hidden;background:${j.bg || "transparent"}">` +
        `<img src="${pathToFileURL(j.src).href}" style="display:block;box-sizing:border-box;padding:${pad}px;width:${j.w}px;height:${j.h}px;object-fit:contain;image-rendering:auto"></body></html>`);
      win.setContentSize(j.w, j.h);
      await win.loadFile(html);
      await win.webContents.executeJavaScript("new Promise((r) => { const i = document.images[0]; (i.complete ? Promise.resolve() : new Promise((d) => (i.onload = i.onerror = d))).then(() => requestAnimationFrame(() => requestAnimationFrame(r))); })");
      const img = await win.webContents.capturePage({ x: 0, y: 0, width: j.w, height: j.h });
      const png = img.getSize().width === j.w ? img : img.resize({ width: j.w, height: j.h, quality: "best" });
      writeFileSync(j.out, png.toPNG());
    }
  } catch (e) {
    console.error("render: " + (e?.message || e));
    process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
});
