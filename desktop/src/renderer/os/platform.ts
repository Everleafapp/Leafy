/** platform.ts — which system the app runs on, for key labels and the title bar (macOS draws its window buttons over the command bar). */
export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
/** The command key as the person's keyboard labels it. */
export const MOD = IS_MAC ? "⌘" : "Ctrl ";
/** The option key. */
export const ALT = IS_MAC ? "⌥" : "Alt ";
