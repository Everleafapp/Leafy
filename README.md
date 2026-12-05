<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/leafy/leafy-lockup-on-dark-h256.png">
    <img src="brand/leafy/leafy-lockup-on-light-h256.png" alt="Leafy" width="320">
  </picture>
</p>

<p align="center">
  <b>Leafy</b>, the Everleaf agent for Mac, Windows and Linux<br>
  Keys stay on your machine.
</p>

<p align="center">
  <a href="https://everleaf-app.xyz">everleaf-app.xyz</a> ·
  <a href="https://github.com/Everleafapp/Docs">Docs</a> ·
  <a href="https://github.com/Everleafapp/Leafy/releases">Downloads</a> ·
  <a href="docs/GETTING-STARTED.md">Getting started</a> ·
  <a href="docs/SECURITY.md">Security</a>
</p>

![Leafy buying and selling a coin in the Feed](docs/media/hero.gif)

Leafy is an AI trading agent that runs on your own computer. It watches coins
as they trade on fifteen chains, trades paper money by rules you set, remembers
every trade with its reasons, and shows you its work in a small desktop of its
own. You can talk to it by chat, voice, Telegram or from your phone.

This repository is the full source of the app: the agent, the desktop and the
contract between them. It is here so anyone can read exactly what runs on
their machine, and run it from source instead of trusting a download.

> **Paper money first.** Leafy trades paper money until you arm live trading
> with a typed phrase at your computer. On Elysium, the default chain, and on
> BNB Chain it is paper only. On Solana the paper results so far are losses,
> and live trading has never been run with real money. Read
> [the paper results](docs/TRADING.md#paper-results) first. Nothing here is
> financial advice.

## Download

Ready-made installers are on the [Releases page](https://github.com/Everleafapp/Leafy/releases).
No Node.js needed.

| Your computer | File |
| --- | --- |
| Mac, Apple silicon | `Leafy-<version>-mac-arm64.dmg` (or `.zip`) |
| Mac, Intel | `Leafy-<version>-mac-x64.dmg` (or `.zip`) |
| Windows 10/11, x64 | `Leafy-<version>-win-x64.exe` (installer) or `-win-x64.zip` |
| Linux, x64 | `Leafy-<version>-linux-x86_64.AppImage` or `-linux-amd64.deb` |

The installers are **not signed** with a developer certificate yet:

- **Mac:** open the .dmg and drag **Leafy** into **Applications**. The first
  time, right-click Leafy and choose **Open** (it is not notarized by Apple).
- **Windows:** SmartScreen asks once: **More info → Run anyway**.
- **Linux:** `chmod +x` the AppImage and run it, or `sudo apt install ./Leafy-…deb`.

Each release lists the SHA-256 checksum of every file, so you can check what
you downloaded.

## Run from source

You need [Node.js 24](https://nodejs.org) or newer and git. Works on macOS,
Windows and Linux.

```bash
git clone https://github.com/Everleafapp/Leafy
cd Leafy
npm install
npm start
```

`npm start` builds the desktop, opens Leafy and starts the agent in the
background. Then open the **Keys** app and add an Anthropic or OpenRouter key
so the agent can talk. Everything else is optional;
[Getting started](docs/GETTING-STARTED.md) walks through the first hour.

Other commands:

```bash
npm run demo                # look around first: scripted data, no keys, no agent, nothing real
npm run daemon              # the agent only, no window (headless; stop it with Ctrl+C)
npm run agent -- status     # is the agent running, since when, which keys are set
npm run agent -- security   # the Security app's checks, in the terminal
npm run agent -- stop       # stop the background agent
npm test                    # the agent's test suite
npm run dist -w desktop     # build the installers yourself, into desktop/release/<version>/
```

The agent keeps running after you close the window, so the trader, the
Telegram bot and the phone link stay up. `npm run agent -- stop` shuts it down.

## Your keys stay on your machine

- Keys go into the system's secure store and nowhere else: the macOS
  Keychain, Windows DPAPI, or the Linux keyring (`secret-tool`; without one,
  a file sealed with a passphrase Leafy asks for at start). Never into files,
  the database, logs or prompts, and no call returns a key once it is stored.
- The agent opens no network ports. It only makes outgoing connections.
- Live trading, real launches and real vault transfers each need their own
  typed phrase at the computer. The agent cannot type them, and neither can
  Telegram, voice or a phone.
- The phone link is end-to-end encrypted: the relay passes messages on without
  being able to read them.
- The agent's shell runs in a sandbox with no network and no access to your
  keys, SSH folder, browser profiles or Leafy's own data.

Data lives in `~/Library/Application Support/Everleaf` (Mac), `%APPDATA%\Everleaf`
(Windows) or `~/.local/share/everleaf` (Linux). Set `EVERLEAF_HOME` to use
another folder. [The security model](docs/SECURITY.md) lists every rule and
where it is enforced.

## What you get

| | |
| --- | --- |
| **Feed** | Trending coins, launchpad lanes, coin pages and search on fifteen chains, Elysium first. |
| **A rule-based trader** | On Solana (pump.fun) or BNB Chain (Four.meme, Flap), reading the chain itself. Fourteen strategies, a hard stop and fee checks. Paper first. |
| **Sim Lab** | Record the live feed to a tape and race every strategy on it. |
| **Memory and Brain** | Every closed trade filed with its reasons, drawn as a map you can walk. |
| **An agent you can talk to** | Chat, voice with a wake word, and Telegram. Risky actions wait for your approval. |
| **Leaf Vault** | Wallets from one recovery phrase, kept in the secure store. |
| **Phone remote** | Reach your agent from a phone through [everleaf-app.xyz/agent](https://everleaf-app.xyz/agent). |

The [app tour](docs/APPS.md) covers every app.

## Not done yet

- **Vault Mover is a beta and not live.** It plans moving exposed wallets
  into the Leaf Vault, one approved batch per chain, but it refuses to send
  until the vault is live on that chain.
- No trading engine on Elysium yet, and BNB Chain is paper only.
- No strategy has shown a repeatable edge. Paper results on Solana are losses.
- Live trading, real launches and vault transfers have only been tested
  against stand-ins.
- The Windows and Linux builds are made on a Mac and have not been run on a
  real Windows or Linux machine yet. Listening (voice input) is macOS only.
- The installers are unsigned and there are no automatic updates.

## What is in this repository

| Path | What |
| --- | --- |
| `core/` | The agent: model, memory, intel, trader, vault, launches, chat, Telegram, voice, phone link. Plain JavaScript, no build step. |
| `desktop/` | The desktop: Electron, React and TypeScript. |
| `shared/contract.ts` | Every call and event between the two, with types. |
| `docs/` | [Getting started](docs/GETTING-STARTED.md), [app tour](docs/APPS.md), [trading](docs/TRADING.md), [security](docs/SECURITY.md), [phone link](docs/REMOTE.md), [architecture](docs/CONTRACT.md). |
| `brand/` | Leafy and Everleaf marks, app icons, chain and venue logos. |
| `contracts/` | Placeholder interfaces for the EVM vault. Not deployed. |

## More

- Website, web terminal and phone remote: [everleaf-app.xyz](https://everleaf-app.xyz)
- Docs: [github.com/Everleafapp/Docs](https://github.com/Everleafapp/Docs)

## License

All rights reserved; source available to read and run. No license to
redistribute or modify is granted yet.
