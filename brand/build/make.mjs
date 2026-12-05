#!/usr/bin/env node
/**
 * make.mjs: builds the brand kit in brand/ and the app icons, from SVG drawn here.
 *
 *   node brand/build/make.mjs                 everything
 *   node brand/build/make.mjs --site <dir>    where the website lives (logos are copied from <dir>/public/brand);
 *                                             or set EVERLEAF_SITE. Without either, the logos already in brand/
 *                                             are kept as they are.
 *
 * Sources (nothing else is drawn by hand):
 *   build/mark.json        the Everleaf leaf (a ginkgo leaf whose veins are a binary Merkle tree), same as the site
 *   build/type-paths.json  LEAFY and EVERLEAF in Big Shoulders Stencil 800, as outlines (outline.py)
 *
 * Writes:
 *   leafy/      the Leafy mark (the leaf on a key-cell tile), wordmark and lockup; SVG + PNG; on light and on dark
 *   everleaf/   the Everleaf mark (the bare flat leaf), wordmark and lockup
 *   icons/      leafy.icns (macOS), leafy.ico (Windows), png/leafy-<n>.png 16..1024 (Linux), app-icon-*.svg
 *   chains/     15 chain logos, square 256 PNG (+ SVG where the source is one)
 *   venues/, launchpads/   venue and launchpad logos, square 256 PNG
 * and copies the icons the desktop build uses into desktop/assets.
 *
 * PNGs are rendered by Electron (render.mjs); .icns by iconutil (macOS only, kept as is elsewhere);
 * .ico is written here (PNG-compressed entries, 16..256).
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BUILD = dirname(fileURLToPath(import.meta.url));
const BRAND = join(BUILD, "..");
const REPO = join(BRAND, "..");
const ASSETS = join(REPO, "desktop", "assets");
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const SITE = arg("--site") || process.env.EVERLEAF_SITE ? resolve(arg("--site") || process.env.EVERLEAF_SITE) : null;

const MARK = JSON.parse(readFileSync(join(BUILD, "mark.json"), "utf8"));
const TYPE = JSON.parse(readFileSync(join(BUILD, "type-paths.json"), "utf8"));

/* ── colours (website tokens.css, Seed Vault) ── */
export const C = {
  ink: "#0d1211", ink2: "#3a4341", concrete: "#eceeed", panel: "#ffffff", nightGround: "#0b0e0d", nightInk: "#e8eceb",
  light: "#19c2a8", lightNight: "#3fe3c9", lightDeep: "#0f9a85",
};

/* ── the leaf, in the mark's own coordinates (viewBox below) ── */
const VB = MARK.viewBox.split(" ").map(Number); // x y w h
const W = MARK.veinWidths;
const lit = MARK.tips[MARK.lit];
const round = (d) => d.replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n) * 10) / 10));
const veinD = (v) => `M${v[1]} ${v[2]}${v[5]}`;

/** The flat leaf: one colour, veins cut through to whatever is behind, the next key lit. */
function leaf(id, { body, lit: litColor }) {
  const cuts = [
    ...MARK.veins.map((v) => `<path d="${veinD(v)}" fill="none" stroke="#000" stroke-width="${W[v[0]]}" stroke-linecap="round"/>`),
    ...MARK.nodes.filter(([lv]) => lv !== 0).map(([lv, x, y]) => `<circle cx="${x}" cy="${y}" r="${lv === 3 ? W[3] * 1.5 : W[lv] * 0.95}" fill="#000"/>`),
    `<circle cx="${lit[0]}" cy="${lit[1]}" r="${W[3] * 3.4}" fill="#000"/>`,
  ].join("");
  return `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="${VB[0] - 20}" y="${VB[1] - 20}" width="${VB[2] + 40}" height="${VB[3] + 40}">` +
    `<rect x="${VB[0] - 20}" y="${VB[1] - 20}" width="${VB[2] + 40}" height="${VB[3] + 40}" fill="#fff"/>${cuts}</mask></defs>` +
    `<g mask="url(#${id})"><path d="${MARK.outline}" fill="${body}"/><path d="${MARK.stem}" fill="none" stroke="${body}" stroke-width="${W[0] + 4}" stroke-linecap="round"/></g>` +
    `<circle cx="${lit[0]}" cy="${lit[1]}" r="${W[3] * 2.1}" fill="${litColor}"/>`;
}
/** The leaf placed in a box (x, y, size), keeping its aspect. */
const leafAt = (id, x, y, size, colors) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="${MARK.viewBox}">${leaf(id, colors)}</svg>`;

const svg = (w, h, body, label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}">${body}</svg>\n`;

/**
 * The Leafy tile: the leaf on a square key cell. `shape` mac = Apple's icon grid (824 of 1024, continuous
 * corner approximated by r 185); square = the full 1024 with a square-cut 6/64 corner (Windows, Linux, marks).
 * A faint 32-unit module grid sits under the leaf, as on the site; it vanishes at small sizes.
 */
function tile({ shape = "square", ground, body, litColor, grid = true, id = "lt" }) {
  const [x, y, s, r] = shape === "mac" ? [100, 100, 824, 185] : [0, 0, 1024, 96];
  const step = s / 16;
  let lines = "";
  if (grid) {
    const gc = ground === C.ink ? "rgba(232,236,235,0.06)" : "rgba(13,18,17,0.06)";
    for (let i = 1; i < 16; i++) lines += `<path d="M${x + i * step} ${y}V${y + s}M${x} ${y + i * step}H${x + s}" stroke="${gc}" stroke-width="${s / 512}"/>`;
    lines = `<clipPath id="${id}c"><rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${r}"/></clipPath><g clip-path="url(#${id}c)">${lines}</g>`;
  }
  const ls = s * 0.86; // the leaf's box (the leaf itself fills ~80% of it)
  return `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${r}" fill="${ground}"/>${lines}` + leafAt(id + "m", x + (s - ls) / 2, y + (s - ls) / 2 + s * 0.012, ls, { body, lit: litColor });
}

/** A word from type-paths.json as a path at cap height `cap`, starting at x, baseline at y. → { el, width } */
function word(name, { x, y, cap, fill }) {
  const t = TYPE[name];
  const k = cap / t.capHeight;
  return { el: `<path transform="translate(${x} ${y}) scale(${k})" d="${round(t.d)}" fill="${fill}"/>`, width: t.advance * k };
}

/* ── the variants ── */
const ON_LIGHT = { ground: C.ink, body: C.concrete, litColor: C.lightNight, ink: C.ink, leafBody: C.ink, leafLit: C.light };
const ON_DARK = { ground: C.nightInk, body: C.nightGround, litColor: C.light, ink: C.nightInk, leafBody: C.nightInk, leafLit: C.lightNight };

function leafyMark(v, id) { return svg(1024, 1024, tile({ ground: v.ground, body: v.body, litColor: v.litColor, id }), "Leafy"); }
function wordmark(name, v) {
  const cap = 300, pad = 0;
  const w = word(name, { x: pad, y: cap, cap, fill: v.ink });
  return svg(Math.ceil(w.width + pad * 2), cap, w.el, name === "LEAFY" ? "Leafy" : "Everleaf");
}
function lockup(kind, v, id) {
  const h = 364, cap = 228;
  const markEl = kind === "leafy"
    ? `<svg x="0" y="0" width="${h}" height="${h}" viewBox="0 0 1024 1024">${tile({ ground: v.ground, body: v.body, litColor: v.litColor, id })}</svg>`
    : leafAt(id, 0, 0, h, { body: v.leafBody, lit: v.leafLit });
  const gap = kind === "leafy" ? 72 : 40;
  const w = word(kind === "leafy" ? "LEAFY" : "EVERLEAF", { x: h + gap, y: (h + cap) / 2, cap, fill: v.ink });
  return svg(Math.ceil(h + gap + w.width), h, markEl + w.el, kind === "leafy" ? "Leafy" : "Everleaf");
}
function everleafMark(v, id) { return svg(1024, 1024, leafAt(id, 0, 0, 1024, { body: v.leafBody, lit: v.leafLit }), "Everleaf"); }

/* ── files ── */
const out = (...p) => { const f = join(BRAND, ...p); mkdirSync(dirname(f), { recursive: true }); return f; };
const put = (rel, text) => { writeFileSync(out(rel), text); return join(BRAND, rel); };
const jobs = [];
const png = (src, rel, w, h = w, extra = {}) => jobs.push({ src, out: out(rel), w, h, ...extra });

for (const [tag, v] of [["on-light", ON_LIGHT], ["on-dark", ON_DARK]]) {
  const lm = put(`leafy/leafy-mark-${tag}.svg`, leafyMark(v, "lm"));
  for (const s of [64, 256, 512, 1024]) png(lm, `leafy/leafy-mark-${tag}-${s}.png`, s);
  const lw = put(`leafy/leafy-wordmark-${tag}.svg`, wordmark("LEAFY", v));
  png(lw, `leafy/leafy-wordmark-${tag}-h256.png`, Math.round((TYPE.LEAFY.advance / TYPE.LEAFY.capHeight) * 256), 256);
  const ll = put(`leafy/leafy-lockup-${tag}.svg`, lockup("leafy", v, "ll"));
  const llw = Number(/viewBox="0 0 (\d+)/.exec(readFileSync(ll, "utf8"))[1]);
  png(ll, `leafy/leafy-lockup-${tag}-h256.png`, Math.round((llw / 364) * 256), 256);

  const em = put(`everleaf/everleaf-mark-${tag}.svg`, everleafMark(v, "em"));
  for (const s of [64, 256, 512, 1024]) png(em, `everleaf/everleaf-mark-${tag}-${s}.png`, s);
  const ew = put(`everleaf/everleaf-wordmark-${tag}.svg`, wordmark("EVERLEAF", v));
  png(ew, `everleaf/everleaf-wordmark-${tag}-h256.png`, Math.round((TYPE.EVERLEAF.advance / TYPE.EVERLEAF.capHeight) * 256), 256);
  const el = put(`everleaf/everleaf-lockup-${tag}.svg`, lockup("everleaf", v, "el"));
  const elw = Number(/viewBox="0 0 (\d+)/.exec(readFileSync(el, "utf8"))[1]);
  png(el, `everleaf/everleaf-lockup-${tag}-h256.png`, Math.round((elw / 364) * 256), 256);
}

// App icons: macOS on Apple's grid; Windows and Linux full-bleed square-cut.
const macIcon = put("icons/app-icon-mac.svg", svg(1024, 1024, tile({ shape: "mac", ground: C.ink, body: C.concrete, litColor: C.lightNight, id: "im" }), "Leafy"));
const sqIcon = put("icons/app-icon-square.svg", svg(1024, 1024, tile({ shape: "square", ground: C.ink, body: C.concrete, litColor: C.lightNight, id: "is" }), "Leafy"));
// Small sizes drop the module grid (it would only blur the edge of the leaf).
const sqSmall = put("icons/app-icon-square-small.svg", svg(1024, 1024, tile({ shape: "square", ground: C.ink, body: C.concrete, litColor: C.lightNight, grid: false, id: "iz" }), "Leafy"));
const macSmall = put("icons/app-icon-mac-small.svg", svg(1024, 1024, tile({ shape: "mac", ground: C.ink, body: C.concrete, litColor: C.lightNight, grid: false, id: "ix" }), "Leafy"));
const LINUX = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
for (const s of LINUX) png(s < 64 ? sqSmall : sqIcon, `icons/png/leafy-${s}.png`, s);
const work = mkdtempSync(join(tmpdir(), "leafy-brand-"));
const iconset = join(work, "leafy.iconset");
mkdirSync(iconset);
for (const s of [16, 32, 128, 256, 512]) {
  jobs.push({ src: s < 64 ? macSmall : macIcon, out: join(iconset, `icon_${s}x${s}.png`), w: s, h: s });
  jobs.push({ src: s * 2 < 64 ? macSmall : macIcon, out: join(iconset, `icon_${s}x${s}@2x.png`), w: s * 2, h: s * 2 });
}
png(macIcon, "icons/app-icon-mac-1024.png", 1024);
// The menu-bar / tray image: the bare leaf in black (macOS tints a template image).
const tray = put("icons/tray-template.svg", everleafMark({ leafBody: "#000", leafLit: "#000" }, "tt"));
png(tray, "icons/tray-template-16.png", 16);
png(tray, "icons/tray-template-32.png", 32);
png(sqSmall, "icons/tray-color-32.png", 32);

/* ── third-party logos: copied from the website, normalised, never drawn here ── */
const CHAINS = [
  ["elysium", "Elysium"], ["bsc", "BNB Chain"], ["hyperevm", "HyperEVM"], ["sol", "Solana"], ["base", "Base"], ["eth", "Ethereum"], ["robinhood", "Robinhood Chain"],
  ["arbitrum", "Arbitrum"], ["avalanche", "Avalanche"], ["arc", "Arc"], ["monad", "Monad"], ["xlayer", "X Layer"], ["stable", "Stable"], ["megaeth", "MegaETH"], ["tron", "Tron"],
];
const siteBrand = SITE ? join(SITE, "public", "brand") : null;
const logoSources = [];
if (siteBrand && existsSync(siteBrand)) {
  for (const [id] of CHAINS) {
    const svgSrc = join(siteBrand, "chains", id + ".svg"), pngSrc = join(siteBrand, "chains", id + ".png");
    if (existsSync(svgSrc)) { copyFileSync(svgSrc, out(`chains/${id}.svg`)); png(svgSrc, `chains/${id}.png`, 256); logoSources.push(svgSrc); }
    else if (existsSync(pngSrc)) { png(pngSrc, `chains/${id}.png`, 256); logoSources.push(pngSrc); }
    else console.warn("no logo for chain " + id);
  }
  for (const dir of ["venues", "launchpads"]) {
    for (const f of readdirSync(join(siteBrand, dir)).filter((f) => /\.(png|svg)$/.test(f))) {
      const src = join(siteBrand, dir, f);
      if (extname(f) === ".svg") copyFileSync(src, out(`${dir}/${f}`));
      png(src, `${dir}/${basename(f, extname(f))}.png`, 256);
      logoSources.push(src);
    }
  }
} else console.log((SITE ? "website not found at " + SITE : "no --site given") + ": logos in brand/ kept as they are");

/* ── render ── */
const require = createRequire(join(REPO, "desktop", "package.json"));
const jobsFile = join(work, "jobs.json");
writeFileSync(jobsFile, JSON.stringify(jobs));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(require("electron"), [join(BUILD, "render.mjs"), jobsFile], { stdio: "inherit", env });

/* ── .icns (macOS tool) and .ico (written here) ── */
if (process.platform === "darwin") execFileSync("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", out("icons/leafy.icns")]);
else console.log("iconutil is macOS only: icons/leafy.icns kept as it is");
writeIco(out("icons/leafy.ico"), [16, 24, 32, 48, 64, 128, 256].map((s) => readFileSync(join(BRAND, "icons", "png", `leafy-${s}.png`))));
rmSync(work, { recursive: true, force: true });

/** ICO with PNG entries (Windows Vista and later read these at every size). */
function writeIco(file, pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((p, i) => {
    const w = p.readUInt32BE(16), h = p.readUInt32BE(20), e = 6 + 16 * i;
    head.writeUInt8(w >= 256 ? 0 : w, e); head.writeUInt8(h >= 256 ? 0 : h, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3); head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(p.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += p.length;
  });
  writeFileSync(file, Buffer.concat([head, ...pngs]));
}

/* ── what the desktop build uses ── */
mkdirSync(join(ASSETS, "chains"), { recursive: true });
const copies = [
  ["icons/leafy.icns", "leafy.icns"], ["icons/leafy.ico", "leafy.ico"], ["icons/png/leafy-512.png", "icon-512.png"], ["icons/app-icon-mac-1024.png", "app-icon-1024.png"],
  ["icons/tray-template-16.png", "trayTemplate.png"], ["icons/tray-template-32.png", "trayTemplate@2x.png"], ["icons/tray-color-32.png", "tray-color.png"],
  ["leafy/leafy-mark-on-light-256.png", "leafy-mark-day-256.png"], ["leafy/leafy-mark-on-dark-256.png", "leafy-mark-night-256.png"],
  ["everleaf/everleaf-mark-on-light.svg", "everleaf-mark-day.svg"], ["everleaf/everleaf-mark-on-dark.svg", "everleaf-mark-night.svg"],
];
for (const [from, to] of copies) if (existsSync(join(BRAND, from))) copyFileSync(join(BRAND, from), join(ASSETS, to));
mkdirSync(join(ASSETS, "icons"), { recursive: true });
for (const s of LINUX) copyFileSync(join(BRAND, "icons", "png", `leafy-${s}.png`), join(ASSETS, "icons", `${s}x${s}.png`));
for (const [id] of CHAINS) if (existsSync(join(BRAND, "chains", id + ".png"))) copyFileSync(join(BRAND, "chains", id + ".png"), join(ASSETS, "chains", id + ".png"));
console.log(`brand kit: ${jobs.length} PNGs, ${logoSources.length} logos copied from the website`);
