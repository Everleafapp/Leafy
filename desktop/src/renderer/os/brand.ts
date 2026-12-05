/** brand.ts — Leafy's brand images, bundled from desktop/assets (made by brand/build/make.mjs). */
/** The Leafy tile (the leaf on a key cell) for light grounds (day) and for dark grounds (night). */
export const markDay = new URL("../../../assets/leafy-mark-day-256.png", import.meta.url).href;
export const markNight = new URL("../../../assets/leafy-mark-night-256.png", import.meta.url).href;
/** The bare Everleaf leaf, flat, for day and night. */
export const leafDay = new URL("../../../assets/everleaf-mark-day.svg", import.meta.url).href;
export const leafNight = new URL("../../../assets/everleaf-mark-night.svg", import.meta.url).href;
/** Chain logos: square PNGs copied from the website's brand folder (brand/chains), never redrawn. */
const CHAIN_LOGOS: Record<string, string> = {
  elysium: new URL("../../../assets/chains/elysium.png", import.meta.url).href,
  bsc: new URL("../../../assets/chains/bsc.png", import.meta.url).href,
  hyperevm: new URL("../../../assets/chains/hyperevm.png", import.meta.url).href,
  sol: new URL("../../../assets/chains/sol.png", import.meta.url).href,
  base: new URL("../../../assets/chains/base.png", import.meta.url).href,
  eth: new URL("../../../assets/chains/eth.png", import.meta.url).href,
  robinhood: new URL("../../../assets/chains/robinhood.png", import.meta.url).href,
  arbitrum: new URL("../../../assets/chains/arbitrum.png", import.meta.url).href,
  avalanche: new URL("../../../assets/chains/avalanche.png", import.meta.url).href,
  arc: new URL("../../../assets/chains/arc.png", import.meta.url).href,
  monad: new URL("../../../assets/chains/monad.png", import.meta.url).href,
  xlayer: new URL("../../../assets/chains/xlayer.png", import.meta.url).href,
  stable: new URL("../../../assets/chains/stable.png", import.meta.url).href,
  megaeth: new URL("../../../assets/chains/megaeth.png", import.meta.url).href,
  tron: new URL("../../../assets/chains/tron.png", import.meta.url).href,
};
export const chainLogo = (id: string): string | null => CHAIN_LOGOS[id] ?? null;
