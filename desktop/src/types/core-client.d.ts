declare module "@everleaf/core/client" {
  export interface EverleafClient {
    hello: unknown;
    call(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<unknown>;
    subscribe(topics: string[], cb?: (evt: unknown) => void): Promise<unknown>;
    on(name: "open" | "close" | "event", fn: (arg?: unknown) => void): () => void;
    readonly connected: boolean;
    close(): void;
  }
  export function connect(opts?: { sockPath?: string; token?: string; client?: string; reconnect?: boolean; onEvent?: (evt: any) => void }): Promise<EverleafClient>;
}
declare module "@everleaf/core/paths" {
  export const HOME: string;
  export const PATHS: { home: string; sock: string; token: string; db: string; memory: string; tapes: string; logs: string; skills: string; models: string; workspace: string };
}
declare module "@everleaf/core/funded/watch" {
  import type { FundedLeaderRow, FundedTier, FundedWatch } from "../../../shared/contract.ts";
  export function watchOf(row: FundedLeaderRow, tier: FundedTier | null, now?: number): FundedWatch;
}
