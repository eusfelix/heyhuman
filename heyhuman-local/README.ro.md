<p align="center"><img src="assets/banner.svg" alt="HeyHuman Local — agentul tău AI, la un tap distanță pe Telegram" width="100%"></p>

<p align="center">
  <a href="README.md">English</a> · <b>Română</b> ·
  <a href="https://heyhuman.felixpopovici.ro">Varianta găzduită</a> ·
  <a href="LICENSE">MIT</a>
</p>

**HeyHuman Local** e o punte mică, auto-găzduită, între agentul tău AI și **propriul tău bot Telegram**, prin [MCP](https://modelcontextprotocol.io).
Agentul îți poate scrie, trimite poze și fișiere sau îți poate pune întrebări cu butoane — răspunzi de pe telefon și răspunsul ajunge direct înapoi.
Un bot, un owner, **fără bază de date**; rulează pe calculatorul tău și ascultă implicit doar pe **localhost**.

<p align="center"><img src="assets/screenshots/gui-light.png" alt="GUI-ul HeyHuman Local" width="720"></p>

## Instalare

Ai nevoie de un singur lucru: un **token de bot** de la [@BotFather](https://t.me/BotFather) (`/newbot`, copiezi token-ul).
Apoi alegi sistemul. Fișierele sunt în [ultimul release](https://github.com/eusfelix/heyhuman/releases/latest) — fără Node.js.

<details open><summary><b>Windows</b> (PowerShell)</summary>

```powershell
Invoke-WebRequest https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local-windows-x64.exe -OutFile heyhuman-local.exe
.\heyhuman-local.exe
```
SmartScreen poate avertiza pentru aplicații nesemnate: *More info → Run anyway*.
</details>

<details><summary><b>macOS</b> (Terminal — Apple Silicon; pe Intel folosește <code>macos-x64</code>)</summary>

```bash
curl -L -o heyhuman-local https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local-macos-arm64
chmod +x heyhuman-local && xattr -d com.apple.quarantine heyhuman-local 2>/dev/null
./heyhuman-local
```
</details>

<details><summary><b>Linux</b> (x64; pe ARM, ex. Raspberry Pi, folosește <code>linux-arm64</code>)</summary>

```bash
curl -L -o heyhuman-local https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local-linux-x64
chmod +x heyhuman-local
./heyhuman-local
```
</details>

<details><summary><b>Docker</b></summary>

```bash
curl -O https://raw.githubusercontent.com/eusfelix/heyhuman/main/heyhuman-local/docker-compose.yml
docker compose up -d
docker compose logs heyhuman-local | head     # la prima pornire afișează cheia de acces generată
```
Deschide <http://127.0.0.1:3939>, intră cu cheia aceea, lipește token-ul. Imagine: `ghcr.io/eusfelix/heyhuman-local`.
</details>

<details><summary><b>Orice OS cu Node ≥ 22</b></summary>

```bash
curl -LO https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local.mjs
node heyhuman-local.mjs
```
</details>

Fiecare fișier are un `.sha256`; `SHA256SUMS.txt` e atașat release-ului.

### Prima pornire

Rulează binarul fără argumente: deschide **GUI-ul la <http://127.0.0.1:3939>**. Lipești token-ul, apeși *Salvează și pornește*,
apoi trimiți `/start` botului tău în Telegram (așa devii owner). Gata.

Preferi terminalul? `BOT_TOKEN=123456:ABC… ./heyhuman-local` merge la fel (Windows: `$env:BOT_TOKEN="…"; .\heyhuman-local.exe`).
La prima pornire se generează o **cheie de acces**, salvată în `~/.heyhuman-local/mcp-api-key` (mod 0600).

### Pornire automată după restart

```bash
./heyhuman-local install --token 123456:ABC…      # sau butonul „Activează autostart” din GUI
./heyhuman-local status
```

| OS | Ce configurează | Pornește |
|---|---|---|
| Linux | unit systemd **de utilizator** + `loginctl enable-linger` (ca root: unit de sistem) | la boot |
| macOS | LaunchAgent `dev.heyhuman.local` (`RunAtLoad` + `KeepAlive`) | la login |
| Windows | Scheduled Task `HeyHumanLocal` — ascuns, fără admin, repornire la eșec | la logon |

Copiază binarul în `~/.heyhuman-local/bin/`, ține token-ul în `~/.heyhuman-local/.env` (0600) și scrie loguri în `~/.heyhuman-local/logs/`.
`--owner <id telegram>` blochează botul pe tine, `--port`, `--dry-run` arată exact ce s-ar scrie.

**Dezinstalare:** `./heyhuman-local uninstall` (oprește și scoate autostartul, păstrează config-ul) · `uninstall --purge` (șterge și `~/.heyhuman-local`, token și cheie).

## GUI-ul

<p align="center">
  <img src="assets/screenshots/gui-dark.png" alt="Mod întunecat" width="400">
  &nbsp;
  <img src="assets/screenshots/gui-mobile.png" alt="Layout mobil" width="170">
</p>

Setare token · stare live · mesaj de test · autostart · adresă de bind · configurații MCP gata de copiat · RO/EN · luminos/întunecat · responsive.
GUI-ul ascultă **doar pe 127.0.0.1**, dacă nu decizi altfel (vezi [acces din rețea](#acces-de-pe-alte-calculatoare-vpn)); respinge `Host` străin
(DNS rebinding), cere token CSRF per-proces, are CSP strictă și **nu afișează și nu returnează niciodată token-ul botului**.
`GUI=off` îl oprește; `GUI_PORT` schimbă portul.

## Matrix (opțional, criptat end-to-end)

Telegram, Matrix sau ambele — alegi tu. În GUI deschizi cardul **Matrix** și completezi patru lucruri:

1. **Server Matrix** (precompletat `matrix.org`),
2. **Cont bot** — creează întâi un cont gratuit dedicat botului (de ex. pe <https://app.element.io>; trebuie să aibă parolă, conturile care merg doar cu „Intră cu Google/GitHub” nu funcționează),
3. **Parola botului**,
4. **Contul tău Matrix** (`@tu:matrix.org`) — singurul cont care poate folosi botul.

Apeși *Conectează Matrix*: botul te invită într-un chat criptat. Accepți invitația în Element și îi scrii „salut”. Gata.

- **Parola se folosește o singură dată.** Nu se scrie pe disc, nu e returnată de GUI, nu apare în loguri. Pe calculatorul tău rămân doar sesiunea și cheile de criptare (`~/.heyhuman-local/matrix/`, mod 0600). Supraviețuiesc la restart, update, rollback și reinstalare fără `--purge` (Docker: volumul `/data`), deci botul păstrează același device și își citește în continuare mesajele criptate vechi. Dacă serverul deconectează vreodată botul, GUI-ul cere din nou parola.
- **Doar HTTPS** către homeserver (`http://` doar pentru `localhost`); delegarea `.well-known` e urmată.
- **Telegram și Matrix împreună.** Fiecare canal are ownerul lui și un întrerupător; dacă unul pică, celălalt merge mai departe. În GUI alegi canalul *implicit*, dar **agentul alege la fiecare mesaj** — doar spune-i („ține-mă la curent pe Matrix”, „anunță-mă pe Telegram”). Fiecare tool are parametrul opțional `channel`, `get_me` arată canalele active, iar un canal oprit sau căzut dă o eroare clară, nu se mută pe tăcute. Mesajele merg pe un singur canal, niciodată pe amândouă; cele primite spun de pe ce canal vin.
- **Matrix nu are butoane**, deci `ask_question` arată opțiuni numerotate (1️⃣ 2️⃣ …): reacționezi cu cifra, răspunzi sau scrii cifra.
- Comenzile Matrix încep cu `!` (Element înghite `/`): `!start`, `!status`, `!replies on|off`, `!language en|ro`, `!help`.
- Headless/Docker: `MATRIX_HOMESERVER`, `MATRIX_USER`, `MATRIX_PASSWORD` (doar la prima pornire), `MATRIX_OWNER` — vezi [Configurare](#configurare).
- Limite: device-ul botului apare *neverificat* în Element (fără cross-signing încă — mesajele merg normal); media trimisă botului e reținută ca tip, nu descărcată.

## Conectează clientul AI

URL MCP: `http://127.0.0.1:3000/mcp` · header: `Authorization: Bearer <cheia de acces>` (GUI-ul le arată pe amândouă, cu *Copiază*).

```bash
# Claude Code
claude mcp add --transport http heyhuman http://127.0.0.1:3000/mcp --header "Authorization: Bearer CHEIA_TA"
```

```jsonc
// Cursor / VS Code / majoritatea clienților MCP
{ "mcpServers": { "heyhuman": { "url": "http://127.0.0.1:3000/mcp", "headers": { "Authorization": "Bearer CHEIA_TA" } } } }
```

```jsonc
// Claude Desktop (prin mcp-remote)
{ "mcpServers": { "heyhuman": { "command": "npx", "args": ["-y", "mcp-remote", "http://127.0.0.1:3000/mcp", "--header", "Authorization: Bearer CHEIA_TA"] } } }
```

Apoi cere-i agentului: *„trimite-mi un mesaj pe Telegram cu salut”*. Tool-uri: `send_message`, `send_photo`, `send_document`, `get_messages`,
`wait_for_reply`, `ask_question` (butoane inline), `wait_for_answer`, `get_me`.

**stdio în loc de HTTP:** `MCP_TRANSPORT=stdio`; clientul pornește binarul (`"command": "/calea/către/heyhuman-local"`, `"env": {"BOT_TOKEN": "…", "MCP_TRANSPORT": "stdio"}`). Fără port, fără cheie. Nu-l rula lângă o instanță HTTP cu același token.

## Acces de pe alte calculatoare (VPN)

Implicit nu e accesibil nimic din afara acestei mașini. Ca să-l folosești de pe alt calculator, schimbi adresa pe care ascultă serverul MCP —
**GUI → Acces din rețea**, sau `HOST` în `~/.heyhuman-local/.env`:

| `HOST` | Cine se poate conecta |
|---|---|
| `127.0.0.1` (implicit) | doar acest calculator |
| `10.8.0.1` (IP-ul tău de VPN) | doar peer-ii din acel VPN |
| `0.0.0.0` | orice rețea în care e mașina — folosește firewall/VPN |

Cheia de acces rămâne obligatorie. Clientul se conectează la `http://<adresa aleasă>:3000/mcp`. Pagina de administrare rămâne locală dacă nu bifezi
*„Expune și această pagină de administrare”* (`GUI_HOST`); când e expusă, cere cheia de acces (rate-limit, cookie `HttpOnly` + `SameSite=Strict`) și răspunde doar la host-uri IP literal
(nume DNS se adaugă cu `GUI_ALLOWED_HOSTS`). E HTTP simplu, deci ține-l în VPN (WireGuard, Tailscale, SoftEther…) sau pune TLS în față. **Nu-l publica pe internetul deschis.**

## Configurare

Variabile de mediu sau `.env` (`./.env`, apoi `~/.heyhuman-local/.env`). Ai nevoie de cel puțin un canal — `BOT_TOKEN` (Telegram) și/sau setările Matrix — iar ambele se pot seta din GUI.

| Variabilă | Implicit | Rol |
|---|---|---|
| `BOT_TOKEN` | — | Token de la @BotFather (opțional dacă ai Matrix) |
| `MATRIX_HOMESERVER` / `MATRIX_USER` / `MATRIX_OWNER` | — | Serverul Matrix, contul botului și contul *tău* (`@tu:server`) |
| `MATRIX_PASSWORD` | — | Parola botului, folosită o singură dată la primul login, nu se salvează |
| `MATRIX_E2EE` | `on` | `off` dezactivează criptarea end-to-end |
| `MCP_API_KEY` | generată automat | Cheia Bearer pentru endpoint-ul MCP |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | adresa și portul serverului MCP |
| `GUI` / `GUI_HOST` / `GUI_PORT` | `on` / `127.0.0.1` / `3939` | GUI web local (oprit implicit în modul stdio) |
| `OWNER_TELEGRAM_ID` | — | Blochează botul pe ID-ul tău Telegram (altfel primul `/start` câștigă) |
| `CHAT_ID` | — | Chat destinație fix (ex. un grup) |
| `MCP_TRANSPORT` | `http` | `http` sau `stdio` |
| `UPDATE_CHECK` | `on` | `off` oprește verificarea zilnică de versiuni noi |
| `HEYHUMAN_HOME` | `~/.heyhuman-local` | director de date: cheie, `.env`, loguri, binar instalat |
| `DEFAULT_LANGUAGE`, `LOG_LEVEL` | `en`, `info` | limba botului (`en`/`ro`), nivel de log |

## Actualizare

```bash
./heyhuman-local update --check      # există un release mai nou?
./heyhuman-local update              # descarcă, verifică, instalează, repornește (întreabă întâi; --yes sare peste întrebare)
```

Sau apeși **Actualizează acum** în GUI când apare banner-ul. Aplicația doar *anunță* versiunile noi (o verificare la 24 h pe API-ul GitHub Releases; `UPDATE_CHECK=off` o oprește) — nu se instalează niciodată singură.

Ce face `update`: descarcă binarul pentru sistemul tău din ultimul [release](https://github.com/eusfelix/heyhuman/releases/latest) **doar prin HTTPS**, verifică **SHA-256** față de `SHA256SUMS.txt` al release-ului, îl pornește o dată cu `--version` ca să se asigure că rulează, înlocuiește fișierul atomic (merge și pe Windows: `.exe`-ul în uz e redenumit, nu suprascris), repornește serviciul (sau procesul pornit manual) și așteaptă ca `/health` să raporteze noua versiune. **Dacă noua versiune nu răspunde, revine automat** și repornește varianta veche; fișierul anterior rămâne lângă el ca `heyhuman-local.old`. Progresul e în `~/.heyhuman-local/update-status.json`.

**Ce garantează și ce nu.** HTTPS plus suma de control te protejează de descărcări corupte sau modificate și de un atacator din rețea. **Nu** te protejează dacă contul GitHub sau release-ul însuși e compromis: fișierul de sume vine din același release, iar binarele nu sunt semnate cu o cheie independentă (cele de macOS au doar semnătură ad-hoc, cele de Windows sunt nesemnate). Downgrade-urile sunt refuzate. Dacă modelul ăsta de amenințare contează pentru tine, verifică release-urile manual sau compilează din surse.

**Docker:** `docker compose pull && docker compose up -d` (GUI-ul arată același indiciu). **Din surse / npm:** `git pull && npm ci`.
Verificarea face un GET simplu către `api.github.com` (IP-ul tău și un user-agent `heyhuman-local/<versiune>`, nimic altceva).

## Depanare

| Simptom | Soluție |
|---|---|
| GUI: *port ocupat* / nu se deschide | rulează altă instanță: `./heyhuman-local status`; sau schimbă `GUI_PORT` / `PORT` |
| Botul tace | trimite întâi `/start` **botului tău** (ownerul se ține în memorie; `OWNER_TELEGRAM_ID` îl fixează) |
| *Token respins (401)* | token revocat sau greșit — `/token` în @BotFather, lipește din nou în GUI |
| `401 unauthorized` de la client | cheie greșită: GUI → *Cheie de acces → Arată*, sau `cat ~/.heyhuman-local/mcp-api-key` |
| Două instanțe se bat (`409 Conflict`) | același token e citit de două ori: oprește cealaltă instanță (serviciu + pornire manuală) |
| macOS *„nu poate fi deschis”* | `xattr -d com.apple.quarantine heyhuman-local` |
| Serviciul Linux moare la logout | `loginctl enable-linger $USER` (îl face `install`; cere permisiune polkit) |
| Loguri | `~/.heyhuman-local/logs/heyhuman-local.log` (Linux: și `journalctl --user -u heyhuman-local`) |

## Confidențialitate & securitate

- **Fără bază de date, fără log de conținut.** Mesajele primite stau în RAM ≤10 min și dispar la restart. Pe disc: config-ul, cheia de acces și loguri operaționale.
- **Localhost implicit**, auth Bearer (comparare în timp constant) pe `/mcp`, un singur owner, străinii sunt respinși.
- **Fără telemetrie.** Traficul outbound merge doar către `api.telegram.org` (long polling) — nu ai nevoie de port inbound sau webhook.
- Token-ul botului e salvat cu permisiuni `0600` și nu e returnat niciodată de GUI sau API.

## Build din surse

```bash
npm ci && npm test          # 111 teste
npm run build               # dist/heyhuman-local.mjs (bundle single-file, Node ≥ 22)
npm run build:sea           # binar standalone pentru OS-ul curent (Node SEA)
```
Release-urile le face `.github/workflows/release.yml` la un tag `v*`: teste pe Windows/macOS/Linux, binare pentru 5 ținte, checksum-uri, release GitHub, imagine Docker multi-arch.

**Stare pe platforme:** instalatoarele de serviciu și binarele se construiesc pe fiecare OS în CI; testarea zilnică s-a făcut pe Linux (testele unitare trec și pe Windows). Dacă ceva nu merge pe Windows sau macOS, deschide un issue cu fișierul de log.

## Licență

[MIT](LICENSE) — gratuit pentru uz personal și comercial.
