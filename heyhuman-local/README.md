<p align="center"><img src="assets/banner.svg" alt="HeyHuman Local — your AI agent, one tap away on Telegram or Matrix" width="100%"></p>

<p align="center">
  <b>English</b> · <a href="README.ro.md">Română</a> ·
  <a href="https://heyhuman.felixpopovici.ro">Hosted version</a> ·
  <a href="LICENSE">MIT</a>
</p>

**HeyHuman Local** is a small self-hosted bridge between your AI agent and **your own chat app**, over [MCP](https://modelcontextprotocol.io).
Your agent can message you, send photos and files, and ask questions with choices — you answer from your phone, and the answer goes straight back.
It speaks **Telegram**, **Matrix** (end-to-end encrypted), or both at the same time. One owner, **no database**, everything runs on your machine and listens on **localhost** by default.

<p align="center"><img src="assets/screenshots/gui-light.png" alt="The HeyHuman Local GUI with Telegram and Matrix connected" width="720"></p>

```
 your AI agent (Claude, Cursor, …)
        │ MCP
        ▼
  HeyHuman Local  (runs on your PC)
     │          │
     ▼          ▼
  Telegram   Matrix (end-to-end
  bot        encrypted) bot
     └─► 📱 you ◄─┘
```

## Contents

[Quick start](#quick-start) · [Install](#install) · [Telegram](#set-up-telegram) · [Matrix](#set-up-matrix) · [Connect your AI client](#connect-your-ai-client) ·
[Choosing the channel](#choosing-where-the-agent-reaches-you) · [Autostart](#start-automatically-after-a-restart) · [GUI](#the-gui) · [Other computers / VPN](#use-it-from-other-computers-vpn) ·
[Configuration](#configuration) · [Updating](#updating) · [Troubleshooting](#troubleshooting) · [Limits](#limits-the-honest-list) · [Privacy](#privacy--security) · [Build](#build-from-source)

## Quick start

1. **Download** the binary for your system ([below](#install)) and run it. It opens the setup page at <http://127.0.0.1:3939>.
2. **Connect a channel** on that page — Telegram, Matrix, or both. Each one takes about two minutes ([Telegram](#set-up-telegram), [Matrix](#set-up-matrix)).
3. **Copy the MCP settings** the page shows into your AI client ([how](#connect-your-ai-client)).
4. **Ask your agent:** *"send me a message saying hi"*.

Nothing else to install: no Node.js, no database, no account with us.

## Install

Downloads are on the [latest release](https://github.com/eusfelix/heyhuman/releases/latest); `SHA256SUMS.txt` is attached and the install scripts check it for you.

<details open><summary><b>macOS</b></summary>

One command in Terminal (downloads, verifies the checksum, installs and opens the GUI):

```bash
curl -fsSL https://github.com/eusfelix/heyhuman/releases/latest/download/install.sh | sh
```

Or use the app: download `HeyHuman-macos-arm64.zip` (Apple Silicon) or `HeyHuman-macos-x64.zip` (Intel), unzip it and drag **HeyHuman.app** to Applications. It is not signed with a paid Apple Developer account, so macOS asks for approval once: on macOS 15 and later go to *System Settings → Privacy & Security → Open Anyway*; on older versions right-click the app → *Open*.
The app starts HeyHuman in the background and opens the GUI; opening it again just re-opens the GUI. To remove it, delete the app (your settings stay in `~/.heyhuman-local`).
</details>

<details open><summary><b>Windows</b> (PowerShell)</summary>

```powershell
irm https://github.com/eusfelix/heyhuman/releases/latest/download/install.ps1 | iex
```

Downloaded this way, the file is not flagged by SmartScreen. If you download `heyhuman-local-windows-x64.exe` in the browser instead, SmartScreen warns about an unsigned app: *More info → Run anyway*. A double-click opens a console window — leave it open, or turn on [Autostart](#start-automatically-after-a-restart) so it runs in the background.
</details>

<details open><summary><b>Linux</b> (x64 and arm64, e.g. Raspberry Pi)</summary>

```bash
curl -fsSL https://github.com/eusfelix/heyhuman/releases/latest/download/install.sh | sh
```

Or download `heyhuman-local-linux-x64.tar.gz` (`-arm64` on ARM) and run `tar -xzf heyhuman-local-linux-x64.tar.gz && ./heyhuman-local` (the archive keeps the executable bit that browsers drop).
</details>

To check a download by hand: `sha256sum -c --ignore-missing SHA256SUMS.txt` (Linux) or `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` (macOS). The links above work once the first release containing these files is published.

<details><summary><b>Docker</b></summary>

```bash
curl -O https://raw.githubusercontent.com/eusfelix/heyhuman/main/heyhuman-local/docker-compose.yml
docker compose up -d
docker compose logs heyhuman-local | head     # shows the generated access key on first start
```
Open <http://127.0.0.1:3939>, sign in with that key and connect your channel(s) there. Image: `ghcr.io/eusfelix/heyhuman-local`.
Everything that must survive updates (access key, Matrix session and encryption keys) lives in the `data` volume (`/data`).
</details>

<details><summary><b>Any OS with Node ≥ 22</b></summary>

```bash
curl -LO https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local.mjs
node heyhuman-local.mjs
```
</details>

Run the binary with no arguments and it opens the **GUI at <http://127.0.0.1:3939>**. An **access key** for your AI client is generated on first start and saved to `~/.heyhuman-local/mcp-api-key` (mode 0600).

## Set up Telegram

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`, pick a name, and copy the **token**.
2. Paste the token into the **Telegram bot** card of the GUI and press *Save & start*.
3. Open your new bot in Telegram and send `/start`. That makes you its **owner** — nobody else can use it. (To lock it to your account up front, set `OWNER_TELEGRAM_ID`.)

Headless: `BOT_TOKEN=123456:ABC… ./heyhuman-local` (Windows: `$env:BOT_TOKEN="…"; .\heyhuman-local.exe`).

## Set up Matrix

Matrix is optional and works on its own — you do **not** need Telegram. You need two Matrix accounts: **your own** (the one you already use in your Matrix client — Element, [Buzzmigo](https://buzzmigo.ro), …) and a **dedicated account for the bot**.

**1. Create the bot's account** (once, two minutes)

1. Pick the Matrix server for the bot. The easiest is the server your own account lives on, or your own/company server. Any homeserver with password login works (Synapse, Dendrite, Conduit…).
2. In your Matrix client (a private window is handy), create a second account there with a username such as `heyhuman-bot` and a **password**. Use the username/password form — accounts created with *Continue with Google/GitHub/…* (single sign-on) have no password and can't be used. Some servers ask you to confirm an email address.
3. Write down the bot's full name, e.g. `@heyhuman-bot:matrix.example.org`, and its password. You can close that window — the bot logs in by itself from now on.

**2. Connect it** — in the GUI, open the **Matrix** card and fill in:

- **Matrix server** — your homeserver, e.g. `matrix.example.org`
- **Bot account** — `heyhuman-bot` (or `@heyhuman-bot:matrix.example.org`)
- **Bot password** — the password from step 1
- **Your own Matrix account** — your normal account, e.g. `@you:matrix.example.org` — the **only** account the bot will talk to

Press **Connect Matrix**. The bot creates an encrypted chat with you.

**3. Say hi** — open Element with *your* account, accept the chat invite from the bot, and write anything. The Matrix card turns to *connected*.

Headless / Docker: set `MATRIX_HOMESERVER`, `MATRIX_USER`, `MATRIX_OWNER` and — for the first start only — `MATRIX_PASSWORD` (see [Configuration](#configuration)).

**What you should know**

- **The password is used once.** It is never written to disk, never shown again by the GUI, never logged. What stays on your computer is the *session* and the encryption keys, in `~/.heyhuman-local/matrix/` (Docker: `/data/matrix`, mode 0600). They survive restarts, updates, rollbacks and a reinstall without `--purge`, so the bot keeps the same device and can still read its older messages. If the server ever signs the bot out, the GUI asks for the password again.
- **The bot verifies itself.** On first login it creates its encryption identity and signs its own device ("cross-signing"), so Element does not show the *"not verified by its owner"* warning. Nothing to do on your side. If you connect an account that **already** has a cross-signing identity from an earlier Element login, HeyHuman never replaces it silently: the Matrix card says so and offers *Replace and verify* (needs the bot password once; the account's other sessions lose their verified status — fine for a dedicated bot account).
- **Encryption is end-to-end** (Olm/Megolm) in the private chat the bot creates with you. The server operator sees who talks to whom, not what.
- **HTTPS only** for the homeserver (`http://` is accepted only for `localhost`); `.well-known` delegation is followed.
- **Commands start with `!`**, not `/` (Element swallows `/`): `!start`, `!status`, `!replies on|off`, `!language en|ro`, `!help`.
- **No buttons on Matrix.** When the agent asks you a question, the options are numbered (1️⃣ 2️⃣ …): react with the number, reply to the message, or just type the number.

## Connect your AI client

MCP URL: `http://127.0.0.1:3000/mcp` · header: `Authorization: Bearer <access key>` (the GUI shows both, with *Copy* and ready-made snippets).

```bash
# Claude Code
claude mcp add --transport http heyhuman \
  http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

```jsonc
// Cursor / VS Code / most MCP clients
{
  "mcpServers": {
    "heyhuman": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_ACCESS_KEY"
      }
    }
  }
}
```

```jsonc
// Claude Desktop (via mcp-remote)
{
  "mcpServers": {
    "heyhuman": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:3000/mcp",
        "--header",
        "Authorization: Bearer YOUR_ACCESS_KEY"
      ]
    }
  }
}
```

Tools: `send_message`, `send_photo`, `send_document`, `get_messages`, `wait_for_reply`, `ask_question`, `wait_for_answer`, `get_me`.
Typical loop: `send_message` → `wait_for_reply`; for decisions: `ask_question` → `wait_for_answer`.

**stdio instead of HTTP:** set `MCP_TRANSPORT=stdio`; your client spawns the binary (`"command": "/path/to/heyhuman-local"`, `"env": {"BOT_TOKEN": "…", "MCP_TRANSPORT": "stdio"}`). No port, no key. Don't run it next to an HTTP instance with the same bot.

## Choosing where the agent reaches you

With one channel connected, that's where everything goes. With **both**, you simply tell your agent — in plain words:

> *"Keep me posted on Matrix."* · *"Ping me on Telegram when it's done."*

Under the hood every send/ask/wait tool has an optional `channel` parameter (`telegram` or `matrix`), and `get_me` lists which channels are connected. Rules that keep it predictable:

- **One message goes to one channel — never both.** No duplicates.
- In the GUI you only pick the **default** channel, used when the agent doesn't say. The agent can still choose per message.
- Each channel has its own on/off switch and its own owner. If one is off or down, the other keeps working.
- Asking for a channel that is off or broken gives a **clear error**; the message is not silently sent somewhere else.
- Incoming messages tell the agent which channel they came from.

## Start automatically after a restart

```bash
# Telegram; or press "Enable autostart" in the GUI
./heyhuman-local install --token 123456:ABC…
# Matrix-only: first connect Matrix in the GUI, then run this
./heyhuman-local install
./heyhuman-local status
```

- **Linux** — systemd **user** unit + `loginctl enable-linger` (as root: a system unit) (starts: at boot)
- **macOS** — LaunchAgent `dev.heyhuman.local` (`RunAtLoad` + `KeepAlive`) (starts: at login)
- **Windows** — Scheduled Task `HeyHumanLocal` — hidden, no admin needed, restarts on failure (starts: at logon)

It copies the binary to `~/.heyhuman-local/bin/`, keeps your settings in `~/.heyhuman-local/.env` (0600) and logs to `~/.heyhuman-local/logs/`.
`--owner <telegram id>` locks the Telegram bot to you, `--port`, `--dry-run` shows exactly what would be written. The Matrix session and keys are picked up as they are — no password is asked again.

**Uninstall:** `./heyhuman-local uninstall` (stops and removes autostart, keeps your config and Matrix keys) · `uninstall --purge` (also deletes `~/.heyhuman-local`: token, access key, Matrix session and keys).

## The GUI

<p align="center">
  <img src="assets/screenshots/gui-dark.png" alt="Dark mode" width="400">
  &nbsp;
  <img src="assets/screenshots/gui-mobile.png" alt="Mobile layout" width="170">
</p>

Connect Telegram and/or Matrix · default channel and per-channel on/off · live status · test message · autostart · network bind · ready-to-copy MCP configs · EN/RO · light/dark · responsive.
The GUI listens on **127.0.0.1 only** unless you decide otherwise (see [network access](#use-it-from-other-computers-vpn)); it rejects foreign `Host` headers
(DNS rebinding), needs a per-process CSRF token, has a strict CSP and **never shows or returns your bot token or Matrix password**.
`GUI=off` disables it; `GUI_PORT` changes the port.

## Use it from other computers (VPN)

By default nothing is reachable from outside this machine. To reach it from another computer, change where the MCP server listens —
**GUI → Network access**, or `HOST` in `~/.heyhuman-local/.env`:

- **`127.0.0.1` (default)** — this computer only
- **`10.8.0.1` (your VPN IP)** — only peers on that VPN
- **`0.0.0.0`** — every network this machine is on — use a firewall/VPN

The access key stays mandatory. Then point the client at `http://<that address>:3000/mcp`. The admin GUI stays local unless you tick
*“Also expose this admin page”* (`GUI_HOST`); when exposed it asks for the access key (rate-limited, `HttpOnly` + `SameSite=Strict` cookie) and only answers to IP-literal hosts
(add DNS names via `GUI_ALLOWED_HOSTS`). It is plain HTTP, so keep it inside a VPN (WireGuard, Tailscale, SoftEther…) or put TLS in front. **Don't publish it on the open internet.**
The Telegram and Matrix connections themselves are outbound only — no inbound port is needed for them.

## Configuration

Environment variables or `.env` (`./.env`, then `~/.heyhuman-local/.env`). You need at least one channel — `BOT_TOKEN` (Telegram) and/or the Matrix settings — and both can be set in the GUI instead.

- **`BOT_TOKEN`** — Telegram token from @BotFather (optional if Matrix is set up)
- **`OWNER_TELEGRAM_ID`** — Lock the Telegram bot to your numeric id (otherwise the first `/start` wins)
- **`CHAT_ID`** — Fixed Telegram destination chat (e.g. a group)
- **`MATRIX_HOMESERVER`** — Matrix server (`matrix.example.org` or `https://…`)
- **`MATRIX_USER`** — The bot's account (`heyhuman-bot` or `@heyhuman-bot:matrix.example.org`)
- **`MATRIX_OWNER`** — *Your* account (`@you:matrix.example.org`), the only one the bot talks to
- **`MATRIX_PASSWORD`** — The bot's password — used once at the first login, never stored; remove it afterwards
- **`MATRIX_E2EE`** — `off` disables end-to-end encryption (default: `on`)
- **`MCP_API_KEY`** — Bearer key for the MCP endpoint (default: auto-generated)
- **`HOST` / `PORT`** — MCP bind address and port (default: `127.0.0.1` / `3000`)
- **`GUI` / `GUI_HOST` / `GUI_PORT`** — local web GUI (off by default in stdio mode) (default: `on` / `127.0.0.1` / `3939`)
- **`MCP_TRANSPORT`** — `http` or `stdio` (default: `http`)
- **`UPDATE_CHECK`** — `off` disables the daily new-version check (default: `on`)
- **`HEYHUMAN_HOME`** — data dir: key, `.env`, logs, installed binary, `matrix/` (default: `~/.heyhuman-local`)
- **`DEFAULT_LANGUAGE`, `LOG_LEVEL`** — bot language (`en`/`ro`), log level (default: `en`, `info`)

## Updating

```bash
# is there a newer release?
./heyhuman-local update --check
# download, verify, install, restart (asks first; --yes to skip the question)
./heyhuman-local update
```

Or press **Update now** in the GUI when the banner appears. The app only *announces* new versions (a check every 24 h against the GitHub Releases API; `UPDATE_CHECK=off` disables it) — it never installs by itself.

What `update` does: downloads the binary for your OS from the latest [release](https://github.com/eusfelix/heyhuman/releases/latest) **over HTTPS only**, checks its **SHA-256** against the release's `SHA256SUMS.txt`, starts it once with `--version` to make sure it runs, swaps the file atomically (works on Windows too: the running `.exe` is renamed, not overwritten), restarts the service (or the process you started manually) and waits for `/health` to report the new version. **If the new version does not answer, it rolls back automatically** and restarts the old one; the previous file stays next to it as `heyhuman-local.old`. Progress is in `~/.heyhuman-local/update-status.json`.

**Your settings survive updates and rollbacks:** token, access key, owner, default channel, language and the Matrix session with its encryption keys are in the data folder, which updates never touch. The files are versioned: an older version that meets data written by a newer one refuses to start Matrix instead of deleting anything.

**What this does and does not guarantee.** HTTPS plus the checksum protect you from corrupted or tampered downloads and from a network attacker. They do **not** protect you if the GitHub account or the release itself is compromised: the checksum file comes from the same release, and the binaries are not signed with an independent key (macOS binaries are only ad-hoc signed, Windows ones are unsigned). Downgrades are refused. If that threat model matters to you, verify releases manually or build from source.

**Docker:** `docker compose pull && docker compose up -d` (the GUI shows the same hint). **From source / npm:** `git pull && npm ci`.
The check sends a plain GET to `api.github.com` (your IP and a `heyhuman-local/<version>` user-agent, nothing else).

## Troubleshooting

- **GUI says *port busy* / GUI doesn't open** — another instance runs: `./heyhuman-local status`; or set `GUI_PORT` / `PORT`
- **`401 unauthorized` from the client** — wrong key: GUI → *Access key → Show*, or `cat ~/.heyhuman-local/mcp-api-key`
- ****Telegram:** bot stays silent** — send `/start` to **your** bot first (set `OWNER_TELEGRAM_ID` to make the owner permanent)
- ****Telegram:** *Token rejected (401)*** — token revoked or typo — `/token` in @BotFather, paste again in the GUI
- ****Telegram:** two copies fight (`409 Conflict`)** — the same token is polled twice: stop the other instance (autostart service + manual run)
- ****Matrix:** *Wrong username or password*** — use the bot's own account (not yours), and the username/password form — not Google/GitHub sign-in
- ****Matrix:** *"password login not allowed"*** — that server only offers single sign-on; create the bot account on a server with password login
- ****Matrix:** no invite in Element** — check that *Your own Matrix account* is spelled exactly (`@you:matrix.example.org`) and that you are signed into Element with that account; look under *Invites* (and in low-priority/spam folders)
- ****Matrix:** *"unable to decrypt"* in Element** — normal for messages from before you joined or from an old session; new messages work. If it persists, remove Matrix in the GUI and connect again
- ****Matrix:** card asks for the password again** — the server ended the bot's session; enter the password once — same device, same keys
- ****Matrix:** *"Needs your OK"* next to *Encryption*** — the account already had an encryption identity; press *Replace and verify* (see above)
- **macOS *“cannot be opened”*** — `xattr -d com.apple.quarantine heyhuman-local`
- **Linux service doesn't survive logout** — `loginctl enable-linger $USER` (done by `install`; needs polkit permission)
- **Logs** — `~/.heyhuman-local/logs/heyhuman-local.log` (Linux: also `journalctl --user -u heyhuman-local`)

## Limits (the honest list)

- **Files you send to the agent don't reach it.** On both Telegram and Matrix the agent sees *that* you sent a photo or document (and its caption), not the file itself. Text, replies, button taps and reactions all work. The agent can send you photos and files.
- **Matrix commands use `!`** (`!status`), Telegram ones use `/`.
- **Matrix has no buttons**, so questions are numbered; you answer with a reaction, a reply or the number.
- **Matrix is single-owner:** the bot only talks to the one account you set as owner, and only accepts invites from it.
- **Interactive emoji verification is optional.** The bot already signs its own device, so you do not need it. If you want it anyway: in Element open the chat with the bot, open the bot's profile and choose *Verify*; the Matrix card in the HeyHuman GUI then shows the request — press *Accept*, compare the emojis with the ones in Element, and press *They match*. Only the configured owner can start it; the hosted version does not offer it.
- **Messages aren't stored.** Incoming messages live in RAM for up to 10 minutes; restart the program and they're gone. That is a feature.
- **Platform status:** the binaries and service installers are built per-OS in CI and tested on Linux day to day. Windows and macOS builds follow the same code but have had less hands-on testing; Docker is built in CI. If something misbehaves, please open an issue with the log file.

## Privacy & security

- **No database, no message logging.** Incoming messages live in RAM for ≤10 min and vanish on restart. On disk: your config, the access key, the Matrix session/keys and operational logs.
- **Localhost by default**, Bearer auth (constant-time compare) on `/mcp`, single owner per channel, strangers are rejected.
- **No telemetry.** Outbound traffic goes only to `api.telegram.org` (long polling) and to your Matrix homeserver — no inbound port or webhook needed.
- Secrets are stored with `0600` permissions; the bot token and Matrix password are never returned by the GUI or the API. The Matrix password is never written to disk at all.

## Build from source

```bash
npm ci && npm test          # unit tests (+ real-homeserver Matrix tests when MATRIX_TEST_* is set)
npm run build               # dist/heyhuman-local.mjs (single-file bundle, Node ≥ 22)
npm run build:sea           # standalone binary for the current OS (Node SEA)
```
Releases are built by `.github/workflows/release.yml` on a `v*` tag: tests on Windows/macOS/Linux, binaries for 5 targets, checksums, GitHub release, multi-arch Docker image.

## License

[MIT](LICENSE) — free for personal and commercial use.
