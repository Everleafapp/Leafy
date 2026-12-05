#!/usr/bin/env node
/**
 * dist.mjs — Leafy installers for macOS, Windows and Linux with electron-builder (pinned in package.json).
 *
 *   node scripts/dist.mjs                    every target this machine can try: mac, win, linux
 *   node scripts/dist.mjs --mac --linux      some of them
 *   node scripts/dist.mjs --out <dir>        somewhere else (default desktop/release/<version>)
 *
 * Targets: macOS .dmg + .zip (arm64 and x64), Windows NSIS .exe + .zip (x64), Linux AppImage + .deb (x64).
 *
 * The app is staged exactly like package.mjs does it: a small starter (main.mjs), the desktop built into a scratch
 * folder, the agent's core/src and skills, and the agent's production packages (plain JavaScript, no native code,
 * so one staging serves every platform). electron-builder only copies node_modules it can trace from a package.json,
 * so the packages are staged aside and put into the app's node_modules after packing (afterPack), replacing whatever
 * it traced. No asar: the agent runs as a plain Node script on the app's own executable (ELECTRON_RUN_AS_NODE).
 * The macOS bundle gets an ad-hoc signature after packing (no key: Apple silicon will not start an unsealed app).
 *
 * Nothing is signed: CSC_IDENTITY_AUTO_DISCOVERY is off and no identity is given, so no key is touched. macOS builds
 * are not notarized (first open: right-click → Open); Windows shows SmartScreen until a signed build exists.
 * Nothing is published (publish: null).
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NAME, BUNDLE_ID } from "./brand.mjs";
import { stageApp } from "./package.mjs";

process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
delete process.env.CSC_LINK; delete process.env.CSC_KEY_PASSWORD; delete process.env.WIN_CSC_LINK; delete process.env.WIN_CSC_KEY_PASSWORD;

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const VERSION = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version;
const ELECTRON = require("electron/package.json").version;
const OUT = arg("--out") || join(desktop, "release", VERSION);
const picked = ["mac", "win", "linux"].filter((p) => process.argv.includes("--" + p));
const PLATFORMS = picked.length ? picked : ["mac", "win", "linux"];

const SUMMARY = "Leafy, the Everleaf trading agent: watches new coins on 15 chains, trades on paper money until you arm it, follows funded challenges.";

function config(appDir, modules) {
  return {
    appId: BUNDLE_ID,
    productName: NAME,
    copyright: "Everleaf",
    electronVersion: ELECTRON,
    directories: { app: appDir, output: OUT, buildResources: join(desktop, "assets") },
    files: ["**/*"],
    asar: false,
    npmRebuild: false,
    nodeGypRebuild: false,
    buildDependenciesFromSource: false,
    publish: null,
    extraMetadata: { homepage: "https://everleaf-app.xyz", author: { name: "Everleaf", email: "noreply@everleaf-app.xyz" }, desktopName: "leafy.desktop" },
    afterPack: async (ctx) => {
      const mac = ctx.electronPlatformName === "darwin";
      const bundle = mac ? join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`) : null;
      const app = mac ? join(bundle, "Contents", "Resources", "app") : join(ctx.appOutDir, "resources", "app");
      rmSync(join(app, "node_modules"), { recursive: true, force: true });
      cpSync(modules, join(app, "node_modules"), { recursive: true });
      if (mac) {
        try { execFileSync("/usr/bin/xattr", ["-cr", bundle]); } catch { /* none */ }
        execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });
        execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], { stdio: "ignore" });
      }
    },
    artifactName: "${productName}-${version}-${os}-${arch}.${ext}",
    mac: {
      target: [{ target: "dmg", arch: ["arm64", "x64"] }, { target: "zip", arch: ["arm64", "x64"] }],
      icon: join(desktop, "assets", "leafy.icns"),
      category: "public.app-category.finance",
      identity: null,
      hardenedRuntime: false,
      gatekeeperAssess: false,
      extendInfo: {
        NSMicrophoneUsageDescription: "Leafy listens only while Voice is turned on. Speech is turned into text on this Mac.",
        NSAppleEventsUsageDescription: "Leafy controls another app only after you approve that request.",
        LSApplicationCategoryType: "public.app-category.finance",
      },
    },
    dmg: { title: "${productName} ${version}", writeUpdateInfo: false },
    win: {
      target: [{ target: "nsis", arch: ["x64"] }, { target: "zip", arch: ["x64"] }],
      icon: join(desktop, "assets", "leafy.ico"),
      signAndEditExecutable: true, // icon and version info are written in JavaScript (resedit); signing stays off
      signExecutable: false,
    },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, shortcutName: NAME, uninstallDisplayName: NAME, differentialPackage: false },
    linux: {
      target: [{ target: "AppImage", arch: ["x64"] }, { target: "deb", arch: ["x64"] }],
      icon: join(desktop, "assets", "icons"),
      executableName: "leafy",
      category: "Finance",
      synopsis: "The Everleaf trading agent",
      description: SUMMARY,
      maintainer: "Everleaf <noreply@everleaf-app.xyz>",
      vendor: "Everleaf",
      desktop: { entry: { Name: NAME, Comment: "The Everleaf trading agent", StartupWMClass: NAME } },
    },
    deb: { packageName: "leafy", depends: ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0"] },
  };
}

const human = (n) => (n > 2 ** 20 ? (n / 2 ** 20).toFixed(1) + " MB" : (n / 1024).toFixed(0) + " KB");

async function main() {
  const builder = await import("electron-builder");
  mkdirSync(OUT, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "leafy-dist-"));
  const results = [];
  try {
    const dist = join(work, "dist");
    console.log("Building the desktop into " + dist);
    execFileSync(process.execPath, [join(desktop, "scripts", "build.mjs"), "--dist", dist], { cwd: desktop, stdio: ["ignore", "inherit", "inherit"] });
    const appDir = join(work, "app");
    stageApp(appDir, dist);
    const modules = join(work, "agent_modules");
    renameSync(join(appDir, "node_modules"), modules);
    for (const p of PLATFORMS) {
      const targets = { mac: builder.Platform.MAC, win: builder.Platform.WINDOWS, linux: builder.Platform.LINUX }[p].createTarget();
      console.log(`\n== ${p} ==`);
      try {
        const files = await builder.build({ targets, config: config(appDir, modules) });
        results.push({ p, ok: true, files: files.filter((f) => !/\.(blockmap|yml|yaml)$/.test(f)) });
      } catch (e) {
        results.push({ p, ok: false, error: String(e?.message || e).split("\n").slice(0, 6).join("\n") });
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log("\nLeafy " + VERSION + " (Electron " + ELECTRON + ")");
  for (const r of results) {
    if (!r.ok) { console.log(`  ${r.p}: FAILED\n    ${r.error.replace(/\n/g, "\n    ")}`); continue; }
    for (const f of r.files) { try { console.log(`  ${r.p}: ${f} (${human(statSync(f).size)})`); } catch { console.log(`  ${r.p}: ${f}`); } }
  }
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

main().catch((e) => { console.error("dist: " + (e?.message || e)); process.exit(1); });
