/**
 * demo/leaf.ts — the Leaf Vault in the demo: a grown tree with some leaves fallen, two regrows,
 * a guardian set, and an exposed wallet to move from. Fiction for screenshots: no phrase, no
 * Keychain, no chain. Spending stays "coming soon" as in the real app (LEAF_VAULT_LIVE off).
 */
import type { LeafChain, LeafGrove, LeafMovePlan, LeafSpent, LeafStatus, LeafVaultState, MoverBatch, MoverPlan, MoverScan } from "../../../../shared/contract.ts";
import { evmAddr, addr } from "./world.ts";

type Err = (code: string, message: string) => Error;
const NOTICE = "Coming soon. Beta, unaudited, deposit limits apply.";
const NAMES: Record<LeafChain, string> = { elysium: "Elysium", bsc: "BNB Chain" };
const hex = (n: number) => "0x" + Array.from({ length: n }, (_, i) => "0123456789abcdef"[(i * 7 + n * 13 + (i * i) % 11) % 16]).join("");

export function createLeafDemo({ emit, err }: { emit: (e: string, d: unknown) => void; err: Err }) {
  const now = () => Date.now();
  const DAY = 86_400_000;
  const exposed = evmAddr();
  let hasPhrase = true;
  let backedUp = true;
  const settings = { chain: "elysium" as LeafChain, tradeFromVault: false, autoRegrow: true };
  const vaultOf = (chain: LeafChain, next: number, epoch: number): LeafVaultState => ({
    chain, address: evmAddr(), deployed: next > 0, epoch, root: hex(64), nextLeaf: next, leavesLeft: 4080 - next,
    reservedLeft: 16 - epoch, guardian: { set: chain === "elysium" }, chainUnknown: false,
    regrows: Array.from({ length: epoch }, (_, i) => ({ epoch: i + 1, root: hex(64 - i), leaf: 4080 + i, tx: hex(64), at: now() - (40 - i * 17) * DAY })),
  });
  const vaults: Record<LeafChain, LeafVaultState> = { elysium: vaultOf("elysium", 1337, 2), bsc: vaultOf("bsc", 212, 0) };
  const PURPOSE = ["buy", "sell", "buy", "move", "sell", "buy"];
  const spentOf = (v: LeafVaultState): LeafSpent[] => Array.from({ length: Math.min(v.nextLeaf, 60) }, (_, k) => {
    const leaf = v.nextLeaf - 60 + k < 0 ? k : v.nextLeaf - 60 + k;
    return { leaf, state: "confirmed", purpose: PURPOSE[leaf % PURPOSE.length], chain: v.chain, at: now() - (60 - k) * 47 * 60_000, tx: hex(64) };
  });
  const status = (chain?: LeafChain): LeafStatus => ({
    live: false, beta: true, audited: false, depositCapUsd: 500, regrowAt: 64, notice: NOTICE,
    hasPhrase, backedUp, ...settings, chain: chain ?? settings.chain, building: null,
    chains: (Object.keys(NAMES) as LeafChain[]).map((c) => ({ chain: c, name: NAMES[c], native: c === "bsc" ? "BNB" : "ELY", factory: null, status: "soon", live: false })),
    vaults: hasPhrase ? vaults : {},
  });
  const pick = (c: unknown): LeafChain => (c === "bsc" ? "bsc" : c === "elysium" || c === undefined ? (c ?? settings.chain) as LeafChain : (() => { throw err("E_BAD_REQUEST", "Unknown chain."); })());

  const mover = moverDemo(exposed, vaults, now);
  const H: Record<string, (p: any) => unknown> = {
    "leaf.status": ({ chain }) => status(chain ? pick(chain) : undefined),
    "leaf.grove": ({ chain }): LeafGrove => {
      const c = pick(chain);
      const v = hasPhrase ? vaults[c] : null;
      return { chain: c, name: NAMES[c], vault: v, spent: v ? spentOf(v) : [], leaves: 4096, reserved: 16, regrowAt: 64, live: false, notice: NOTICE };
    },
    "leaf.create": () => {
      if (hasPhrase) throw err("E_BUSY", "This Mac already has a Leaf Vault.");
      hasPhrase = true; backedUp = false;
      emit("leaf.tree", { building: false, progress: 1 });
      return { ...status(), created: true, root: vaults.elysium.root, made: ["elysium", "bsc"] };
    },
    "leaf.restore": () => { throw err("E_BUSY", "This Mac already has a Leaf Vault."); },
    "leaf.phrase.reveal": ({ confirm }) => {
      if (confirm !== "SHOW LEAF WORDS") throw err("E_BAD_REQUEST", "Type SHOW LEAF WORDS to see the words.");
      return { words: Array.from({ length: 24 }, (_, i) => ["fern", "moss", "cedar", "ivy", "birch", "willow"][i % 6]) };
    },
    "leaf.phrase.confirm": () => { backedUp = true; return { ok: true }; },
    "leaf.settings.set": ({ patch }) => {
      const p = patch ?? {};
      if (p.tradeFromVault) throw err("E_NOT_LIVE", NOTICE);
      if (p.chain !== undefined) settings.chain = pick(p.chain);
      if (typeof p.autoRegrow === "boolean") settings.autoRegrow = p.autoRegrow;
      return status();
    },
    "leaf.scan": ({ chain, address }) => ({ chain, address, kind: "eoa", exposure: "exposed", reason: "It has sent transactions, so its public key is on-chain.", nonce: 41, valueUsd: 318.4, holdings: [{ symbol: "BNB", amount: 0.41, usd: 268.1 }, { symbol: "FERN", amount: 120_000, usd: 50.3 }], checkedAt: now() }),
    "leaf.move.plan": ({ chain }): LeafMovePlan => {
      const c = pick(chain);
      return {
        chain: c, from: exposed, to: vaults[c].address, live: false, notice: NOTICE, exposure: "exposed", valueUsd: 318.4,
        holdings: [{ symbol: c === "bsc" ? "BNB" : "ELY", amount: 0.41, usd: 268.1 }, { symbol: "FERN", amount: 120_000, usd: 50.3 }],
        depositCapUsd: 500, overCap: false,
        steps: [
          "Scan: this wallet has sent transactions, so its public key is on-chain.",
          "The vault's address is known already; nothing is deployed until its first spend.",
          "One batch from your wallet sends every token, then the rest of the native coin, to the vault.",
          "From then on every spend is signed by one leaf of your tree.",
        ],
      };
    },
    "leaf.move.start": () => { throw err("E_NOT_LIVE", NOTICE); },
    "leaf.mover.scan": (): MoverScan => mover.scan,
    "leaf.mover.plan": (): MoverPlan => ({ ...mover.plan, at: now(), scannedAt: now() - 4000 }),
    "leaf.mover.approve": () => { throw err("E_NOT_LIVE", MOVER_NOT_LIVE); },
    "leaf.mover.run": () => { throw err("E_NOT_LIVE", MOVER_NOT_LIVE); },
    "leaf.mover.log": () => [],
    "leaf.regrow": () => { throw err("E_NOT_LIVE", NOTICE); },
  };
  return {
    H,
    scene(name: string): boolean {
      if (name === "leaf-empty") { hasPhrase = false; backedUp = false; return true; }
      return false;
    },
  };
}

const MOVER_NOT_LIVE = "Moving opens when the vault factory on this chain goes live (beta, unaudited, up to $500 per vault).";

/** Vault Mover in the demo: the EVM wallet has sent on BNB Chain, Elysium and Base; the Solana wallets hold SOL. */
function moverDemo(evm: string, vaults: Record<LeafChain, LeafVaultState>, now: () => number): { scan: MoverScan; plan: MoverPlan } {
  const sol1 = addr(44), sol2 = addr(44);
  const USDT = "0x55d398326f99059fF775485246999027B3197955";
  const row = (chain: string, name: string, native: string, units: number, price: number, nonce: number, tokens: { symbol: string; units: number }[] = []) => ({
    chain, name, native, kind: "evm" as const, wallet: evm, label: "EVM wallet", index: 0, exposed: nonce > 0, nonce, reason: `It has sent ${nonce} transactions on ${name}, so its public key is on-chain.`,
    nativeRaw: String(BigInt(Math.round(units * 1e9)) * 10n ** 9n), nativeUnits: units, nativePriceUsd: price, nativeUsd: Math.round(units * price * 100) / 100,
    tokens: tokens.map((t) => ({ symbol: t.symbol, address: USDT, decimals: 18, raw: String(BigInt(Math.round(t.units * 1e6)) * 10n ** 12n), units: t.units, usd: t.units })),
    valueUsd: Math.round((units * price + tokens.reduce((a, t) => a + t.units, 0)) * 100) / 100,
  });
  const bsc = row("bsc", "BNB Chain", "BNB", 0.6214, 552.6, 41, [{ symbol: "USDT", units: 210 }]);
  const ely = row("elysium", "Elysium", "HYPE", 3.104, 38.2, 12);
  const base = row("base", "Base", "ETH", 0.0121, 3010, 3);
  const sols = [{ w: sol1, l: "Vault", u: 2.412 }, { w: sol2, l: "Bundle 1", u: 0.3363 }].map((x) => ({
    chain: "sol", name: "Solana", native: "SOL", kind: "sol" as const, wallet: x.w, label: x.l, exposed: true, reason: "A Solana address is its public key, so it is always exposed.",
    nativeRaw: String(Math.round(x.u * 1e9)), nativeUnits: x.u, nativePriceUsd: 187.4, nativeUsd: Math.round(x.u * 187.4 * 100) / 100, tokens: [], valueUsd: Math.round(x.u * 187.4 * 100) / 100,
  }));
  const chains = [
    { chain: "elysium", name: "Elysium", native: "HYPE", vault: true, rows: [ely], empty: 0, exposedUsd: ely.valueUsd, errors: 0 },
    { chain: "bsc", name: "BNB Chain", native: "BNB", vault: true, rows: [bsc], empty: 0, exposedUsd: bsc.valueUsd, errors: 0 },
    { chain: "base", name: "Base", native: "ETH", vault: false, rows: [base], empty: 0, exposedUsd: base.valueUsd, errors: 0 },
    { chain: "sol", name: "Solana", native: "SOL", vault: false, rows: sols, empty: 0, exposedUsd: sols.reduce((a, r) => a + r.valueUsd, 0), errors: 0 },
  ];
  const exposedUsd = Math.round(chains.reduce((a, c) => a + c.exposedUsd, 0) * 100) / 100;
  const scan: MoverScan = { at: now(), cached: false, wallets: { evm: [evm], sol: 2 }, chains, totals: { exposedUsd, chainsWithFunds: 4 }, prices: { BNB: 552.6, HYPE: 38.2, ETH: 3010, SOL: 187.4 } };
  const step = (n: number, chain: LeafChain, asset: string, units: number, usd: number, token: string | null) => ({
    n, from: evm, index: 0, label: "EVM wallet", asset, token, decimals: 18, amountRaw: String(BigInt(Math.round(units * 1e9)) * 10n ** 9n), units, usd, gas: token ? "100000" : "21000", to: token ?? vaults[chain].address, value: token ? "0" : String(BigInt(Math.round(units * 1e9)) * 10n ** 9n), data: "0x",
  });
  const fee = (n: string, units: number, usd: number) => ({ wallet: evm, label: "EVM wallet", what: `${units} ${n}`, usd, reason: "Kept in the wallet for the network fees." });
  const elyB: MoverBatch = {
    id: "5b1e0c9a7d23f418", chain: "elysium", name: "Elysium", native: "HYPE", to: vaults.elysium.address, live: false, capUsd: 500, status: "ready",
    note: MOVER_NOT_LIVE, steps: [step(1, "elysium", "HYPE", 3.1039, 118.57, null)], stays: [fee("HYPE", 0.0001, 0)], movesUsd: 118.57, staysUsd: 0, gasPrice: "100000000", vaultHeldUsd: 0, roomUsd: 500,
  };
  const bscB: MoverBatch = {
    id: "c40f2a61e98b7d05", chain: "bsc", name: "BNB Chain", native: "BNB", to: vaults.bsc.address, live: false, capUsd: 500, status: "ready",
    note: MOVER_NOT_LIVE, steps: [step(1, "bsc", "USDT", 210, 210, USDT), step(2, "bsc", "BNB", 0.5248, 290, null)],
    stays: [{ wallet: evm, label: "EVM wallet", what: "0.0964 BNB", usd: 53.27, reason: "Over the $500 beta cap for this vault." }, fee("BNB", 0.000182, 0.1)], movesUsd: 500, staysUsd: 53.37, gasPrice: "1000000000", vaultHeldUsd: 0, roomUsd: 500,
  };
  const later = "Leaf Vaults are on Elysium and BNB Chain first. Leafy has no route from these chains to them yet, so nothing moves from here in this build.";
  const plan: MoverPlan = {
    at: now(), scannedAt: now(), capUsd: 500, batches: [elyB, bscB], totals: scan.totals,
    elsewhere: [
      { chain: "base", name: "Base", native: "ETH", exposedUsd: base.valueUsd, rows: [{ wallet: evm, label: "EVM wallet", exposed: true, valueUsd: base.valueUsd }], note: "No vault on this chain yet.", later, route: null },
      { chain: "sol", name: "Solana", native: "SOL", exposedUsd: chains[3].exposedUsd, rows: sols.map((r) => ({ wallet: r.wallet, label: r.label, exposed: true, valueUsd: r.valueUsd })), note: "No vault on this chain yet.", later, route: null },
    ],
  };
  return { scan, plan };
}
