# Leafy and Everleaf brand kit

Leafy is the Everleaf trading agent for macOS, Windows and Linux. Everleaf is the product family: the website, the Leaf Vault and the funded agent accounts. Both use the website's "Seed Vault" look: concrete greys, near-black ink, hairline rules, square corners, and one teal "vault light" kept for the next action.

Everything in this folder is made by `node brand/build/make.mjs`. Don't edit the output by hand.

## What's here

| Folder | What | Files |
| --- | --- | --- |
| `leafy/` | The Leafy mark is the leaf on a square key-cell tile. It also has a wordmark (LEAFY) and a lockup (mark + wordmark). | SVG, plus PNG at 64/256/512/1024 (mark) or 256 px high (wordmark, lockup). Each comes `on-light` and `on-dark`. |
| `everleaf/` | The Everleaf mark is the bare flat leaf. It also has a wordmark (EVERLEAF) and a lockup. | Same sizes as `leafy/`. |
| `icons/` | App icons: `leafy.icns` (macOS), `leafy.ico` (Windows, 16 to 256 px), `png/leafy-<n>.png` (Linux, 16 to 1024 px), the tray images, and the SVG sources (`app-icon-mac.svg` sits on Apple's icon grid; `app-icon-square.svg` is full bleed). | |
| `chains/` | Logos for all 15 chains as square 256 px PNG, plus SVG where the source is one (Base). | |
| `venues/`, `launchpads/` | Logos for the trading venues and launchpads, as square 256 px PNG. | |
| `build/` | The sources and scripts: `mark.json` (the leaf geometry, the same as the website's), `type-paths.json` (the wordmarks as outlines, made by `outline.py`), `make.mjs` (the whole kit) and `render.mjs` (PNG rendering in Electron). | |

The chain, venue and launchpad logos belong to their owners. They come unchanged from the website's `public/brand` folder; the build only fits them into a square. Sources smaller than 256 px are scaled up and look soft at full size: Solana is 96 px; MegaETH, Monad, Stable, Tron, X Layer and every venue and launchpad logo are 128 px. Use them only to name the chain or venue, at its colours and shape. Never redraw, recolour or combine them with our marks.

## The marks

- **The leaf** is a ginkgo leaf whose veins form a binary Merkle tree. The stem is the root, every fork is a hash node, and every vein tip is a one-time key. One tip is lit: the next key. It is drawn in one flat colour, with the veins cut through to the ground and the lit tip in vault light.
- **Leafy** is the leaf on a square ink tile with a 6/64 corner, over a faint 32-unit module grid. Use it for the app, its icon and anywhere the agent itself is meant.
- **Everleaf** is the bare leaf. Use it for the product family, the website and the Leaf Vault.
- **Wordmarks** are set in Big Shoulders Stencil 800, caps, tracked 0.06 em, and stored as outlines. Leave at least half the mark's height clear around a lockup. Don't stretch, outline, add shadows or gradients, or recolour the lit tip to anything but vault light.
- **The small sign** is a 2 x 2 block of key cells with one cell lit. It is the bullet, the live marker and the loader in the app (`desktop/src/renderer/ui/kit.tsx`, `Seed`).

## Colours (from the website's `tokens.css`)

| Role | Day | Night | Token |
| --- | --- | --- | --- |
| Ground (concrete) | `#eceeed` | `#0b0e0d` | `--el-ground` |
| Raised (bars, table heads) | `#f5f6f6` | `#111514` | `--el-raised` |
| Panel | `#ffffff` | `#141918` | `--el-panel` |
| Ink | `#0d1211` | `#e8eceb` | `--el-ink` |
| Ink 2 / Ink 3 | `#3a4341` / `#59625f` | `#b2bbb9` / `#8a9492` | `--el-ink-2`, `--el-ink-3` |
| Rules | ink at 9 / 15 / 26 % | ink at 8 / 14 / 24 % | `--el-rule`, `-2`, `-3` |
| **Vault light** (next action only) | `#19c2a8`, text `#0a6c5f` | `#3fe3c9` | `--el-gold`, `--el-gold-ink` |
| Up / buy | `#1f8f4e`, text `#156e3d` | `#3fcf7f` | `--el-chlorophyll` |
| Down / sell | `#d23b2c`, text `#ad291c` | `#f2604f` | `--el-vermilion` |
| Caution | `#835600` | `#f0c060` | `--el-amber-ink` |

Chain colours (`--el-glass-*`) tint chain tiles only, at a 16% fill with a 50% hairline border.

The rules:
- One vault-light element per screen.
- Green and red appear only on numbers that move, and on buy and sell.
- Never use gold, vellum, frames, drop capitals, blackletter, gradients or glow.

## Type

| Use | Font |
| --- | --- |
| Headings (caps, short) | Big Shoulders 800 |
| Wordmark, big figures | Big Shoulders Stencil 800 |
| Interface and text | Inter 400 to 700 |
| Prices, amounts, addresses, hashes | JetBrains Mono, tabular |

All four fonts are under the SIL Open Font License 1.1 and are self-hosted in `desktop/src/renderer/fonts` (no CDN).

## Rebuilding

```sh
node brand/build/make.mjs                    # the kit, the app icons and desktop/assets
node brand/build/make.mjs --site <dir>       # copy the logos from another website checkout
python3 brand/build/outline.py               # only when a wordmark changes (needs: pip install fonttools brotli)
```

`.icns` files can only be made on macOS (with `iconutil`). Everything else builds on any system that can run Electron.
