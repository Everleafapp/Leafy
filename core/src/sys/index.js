/**
 * sys — status, config, keys and the security self-check.
 */
import { statSync } from "node:fs";
import os from "node:os";
import { KEY_NAMES } from "../keychain.js";
import { requireMac } from "../policy.js";
import { afterConfig } from "../hooks.js";
import { openPorts } from "./ports.js";
import { isPipe } from "../paths.js";
import { osName } from "../platform.js";

const mode = (p) => { try { return (statSync(p).mode & 0o777).toString(8).padStart(3, "0"); } catch { return null; } };

/**
 * One owner-only file check. Windows has no Unix modes (chmod does nothing there; the data folder
 * is the user's through its ACL), so there the row is shown as not applicable, never as a failure.
 */
export function modeCheck(id, label, file, want, { platform = process.platform, read = mode } = {}) {
  if (platform === "win32" || isPipe(file)) return { id, label, ok: true, soft: true, detail: "n/a on Windows" };
  const m = read(file);
  return { id, label, ok: m === want, detail: m };
}

export async function register(ctx) {
  const { rpc, config, keys, paths, bus, RpcError, log } = ctx;

  config.define("app", { mode: "paper", name: "Leafy", onboarded: false });
  await afterConfig(config);
  config.define("models", { chat: "claude-opus-5-5", fast: "claude-fable-5-2", effort: "high" });

  rpc.handle("sys.status", async () => ({
    version: ctx.version, pid: process.pid, uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
    modules: ctx.modules || [], clients: rpc.clients(), mode: config.get("app").mode,
    keys: await keys.keyStatus(), secretStore: await secretStoreInfo(), host: { platform: process.platform, os: osName(), arch: process.arch, node: process.version, cpus: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30) },
    rssMb: Math.round(process.memoryUsage.rss() / 2 ** 20), now: Date.now(),
  }));

  /** Which secret store this machine uses (never a value). keys.secretStore is missing in some tests' fakes. */
  async function secretStoreInfo() {
    try { return keys.secretStore ? await keys.secretStore() : null; } catch { return null; }
  }
  /** "the Keychain" on a Mac, the platform's own store elsewhere. */
  const storeName = (s) => (s?.store && s.store !== "memory" ? s.store : process.platform === "darwin" ? "the Keychain" : "the secure store");
  const where = (s) => storeName(s).replace(/^the /, "");

  rpc.handle("sys.security", async () => {
    const pr = await openPorts();
    const ports = pr.ports;
    const ss = await secretStoreInfo();
    const checks = [
      pr.checked
        ? { id: "ports", label: "No listening ports", ok: ports.length === 0, detail: ports.length ? ports.join(", ") : "0 open" }
        : { id: "ports", label: "No listening ports", ok: true, soft: true, detail: "not checked: " + (pr.why || "no tool to list sockets") },
      modeCheck("socket", isPipe(paths.sock) ? "Pipe for this user only" : "Socket owner-only", paths.sock, "600"),
      modeCheck("home", "Data folder owner-only", paths.home, "700"),
      modeCheck("token", "Session token owner-only", paths.token, "600"),
      modeCheck("db", "Database owner-only", paths.db, "600"),
      ss && ss.ok === false
        ? { id: "keys", label: `Secrets in ${where(ss)} only`, ok: false, detail: ss.reason || "the secret store cannot be used" }
        : { id: "keys", label: `Secrets in ${where(ss)} only`, ok: true, detail: "no secrets in files or database" + (ss?.backend === "file" ? " (only AES-256-GCM sealed files)" : "") },
      { id: "live", label: "Live trading disarmed", ok: config.get("app").mode !== "live", detail: config.get("app").mode, soft: true },
    ];
    // Soft rows are the owner's own switches: shown as a caution when on, never as a failure.
    const sv = ctx.services || {};
    const mods = ctx.modules || [];
    if (mods.includes("cook")) {
      const armed = config.get("cook")?.armed === true;
      checks.push({ id: "live_launch", label: "Real launches disarmed", ok: !armed, detail: armed ? "armed on this computer" : "dry runs only", soft: true });
    }
    if (mods.includes("vault")) {
      const armed = sv.vault?.armed?.() === true;
      checks.push({ id: "live_vault", label: "Real vault transfers disarmed", ok: !armed, detail: armed ? "armed on this computer" : "dry runs only", soft: true });
      checks.push({ id: "seed", label: `Recovery phrase in ${where(ss)} only`, ok: true, detail: "created once, never replaced, shown on this computer only" });
    }
    if (mods.includes("remote")) {
      const r = config.get("remote") || {};
      const otp = sv.totp?.enrolled?.() === true;
      checks.push({ id: "remote", label: "Phone link is outbound only", ok: true, detail: r.enabled ? "on: this computer dials out to your relay, messages are sealed end to end" : "off" });
      if (r.enabled) checks.push({ id: "remote_otp", label: "Authenticator for phone money actions", ok: otp || !(r.perms?.vault || r.perms?.cook || r.perms?.liveTrade), detail: otp ? "set up" : "not set up; vault and bundle actions from a phone are refused until it is", soft: true });
    }
    return { ok: checks.every((c) => c.ok || c.soft), checks, ports };
  });

  rpc.handle("sys.methods", () => rpc.methods());
  rpc.handle("sys.config.get", ({ ns }) => (ns ? config.get(String(ns)) : Object.fromEntries(config.namespaces().map((n) => [n, config.get(n)]))));
  rpc.handle("sys.config.set", ({ ns, patch }, meta) => {
    if (!ns) throw new RpcError("E_BAD_REQUEST", "ns required");
    // The trading wallet address decides where real orders and vault money go: the owner sets it at the Mac, nobody else.
    if (ns === "engine" && patch && "liveWallet" in patch) requireMac(meta, "Changing the trading wallet address");
    if (ns === "app" && patch && "mode" in patch) throw new RpcError("E_FORBIDDEN", "use trade.arm to change mode");
    if (ns === "telegram" && patch && "owner" in patch) throw new RpcError("E_FORBIDDEN", "use telegram.owner to change who the bot answers");
    // Launching, the vault and the phone link have their own calls with their own rules.
    if (ns === "cook" || ns === "vault" || ns === "remote") throw new RpcError("E_FORBIDDEN", `use the ${ns}.* calls to change these settings`);
    return config.set(String(ns), patch);
  });
  /** Every module's described settings with their current values (desktop Settings renders these). */
  rpc.handle("sys.settings.schema", () => config.schema());
  rpc.handle("sys.config.reset", ({ ns }, meta) => {
    if (ns === "cook" || ns === "vault" || ns === "remote") throw new RpcError("E_FORBIDDEN", `use the ${ns}.* calls to change these settings`);
    if (ns === "engine") requireMac(meta, "Resetting the trading settings (they hold the trading wallet address)");
    return config.reset(String(ns));
  });

  rpc.handle("sys.keys.status", () => keys.keyStatus());
  rpc.handle("sys.keys.names", () => KEY_NAMES);
  const known = (name) => { if (!KEY_NAMES.includes(name)) throw new RpcError("E_BAD_REQUEST", "unknown key name"); };
  rpc.handle("sys.keys.set", async ({ name, value }) => {
    known(name);
    try { await keys.setKey(name, value); } catch (e) {
      const ss = await secretStoreInfo();
      throw new RpcError("E_BAD_REQUEST", /invalid key value/.test(e.message) ? "that does not look like a key (empty, too long, or has a line break)"
        : /locked|passphrase/i.test(e.message) ? e.message : `${storeName(ss)} refused the key`);
    }
    bus.emit("sys.keys", await keys.keyStatus()); return { ok: true };
  });
  rpc.handle("sys.keys.delete", async ({ name }) => { known(name); await keys.deleteKey(name); bus.emit("sys.keys", await keys.keyStatus()); return { ok: true }; });

  /** Where secrets are kept on this machine and whether that store is usable now. Never a value. */
  rpc.handle("sys.secrets.status", () => secretStoreInfo());
  /**
   * Unlock the passphrase secret store (Linux without a keyring). Only from this computer: the
   * desktop app or the terminal, never a phone, a chat or the agent.
   */
  rpc.handle("sys.secrets.unlock", async ({ passphrase } = {}, meta) => {
    requireMac(meta, "Unlocking the secret store");
    if (typeof passphrase !== "string" || !passphrase || passphrase.length > 1024) throw new RpcError("E_BAD_REQUEST", "passphrase required");
    if (!keys.unlockSecrets) throw new RpcError("E_NOT_READY", "this build cannot unlock a secret store");
    try { await keys.unlockSecrets(passphrase); } catch (e) { throw new RpcError("E_FORBIDDEN", e.message); }
    bus.emit("sys.keys", await keys.keyStatus());
    return { ok: true, ...(await secretStoreInfo()) };
  });

  rpc.handle("sys.ping", () => ({ pong: Date.now() }));

  /**
   * Stop the daemon gracefully (the desktop app calls this on a full Quit). Only the owner at the Mac:
   * never the phone, a chat, voice or the agent itself. Replies first, then runs the daemon's own
   * stop path: ctx.shutdown when the daemon provides one, else its SIGTERM handler (daemon.js `bye`).
   */
  rpc.handle("sys.shutdown", (_p, meta) => {
    requireMac(meta, "Stopping the agent");
    log?.("sys.shutdown: stopping at the request of the " + meta.client);
    setTimeout(() => { if (typeof ctx.shutdown === "function") ctx.shutdown(); else process.emit("SIGTERM", "SIGTERM"); }, 150);
    return { ok: true, stopping: true };
  });
}

