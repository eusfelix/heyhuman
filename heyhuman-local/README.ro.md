<p align="center"><img src="assets/banner.svg" alt="HeyHuman Local — agentul tău AI, la un tap distanță pe Telegram sau Matrix" width="100%"></p>

<p align="center">
  <a href="README.md">English</a> · <b>Română</b> ·
  <a href="https://heyhuman.felixpopovici.ro">Versiunea găzduită</a> ·
  <a href="LICENSE">MIT</a>
</p>

**HeyHuman Local** este o punte mică, găzduită de tine, între agentul tău AI și **aplicația ta de chat**, prin [MCP](https://modelcontextprotocol.io).
Agentul îți poate scrie, trimite poze și fișiere și îți poate pune întrebări cu variante de răspuns — tu răspunzi de pe telefon, iar răspunsul ajunge direct la el.
Vorbește pe **Telegram**, pe **Matrix** (criptat end-to-end) sau pe amândouă în același timp. Un singur proprietar, **fără bază de date**, totul rulează pe calculatorul tău și ascultă implicit doar pe **localhost**.

<p align="center"><img src="assets/screenshots/gui-light-ro.png" alt="GUI-ul HeyHuman Local cu Telegram și Matrix conectate" width="720"></p>

```
 agentul tău AI (Claude, Cursor, …)
        │ MCP
        ▼
  HeyHuman Local  (rulează pe PC-ul tău)
     │          │
     ▼          ▼
  bot        bot Matrix (criptat
  Telegram   end-to-end)
     └─► 📱 tu ◄─┘
```

## Cuprins

[Start rapid](#start-rapid) · [Instalare](#instalare) · [Telegram](#configurează-telegram) · [Matrix](#configurează-matrix) · [Conectează clientul AI](#conectează-clientul-ai) ·
[Alegerea canalului](#alegerea-canalului-pe-care-te-găsește-agentul) · [Autostart](#pornire-automată-după-restart) · [GUI](#gui-ul) · [Alte calculatoare / VPN](#folosește-l-de-pe-alte-calculatoare-vpn) ·
[Configurare](#configurare) · [Actualizare](#actualizare) · [Depanare](#depanare) · [Limite](#limite-lista-sinceră) · [Confidențialitate](#confidențialitate-și-securitate) · [Build](#build-din-sursă)

## Start rapid

1. **Descarcă** binarul pentru sistemul tău ([mai jos](#instalare)) și pornește-l. Se deschide pagina de configurare la <http://127.0.0.1:3939>.
2. **Conectează un canal** pe pagina aceea — Telegram, Matrix sau amândouă. Fiecare durează cam două minute ([Telegram](#configurează-telegram), [Matrix](#configurează-matrix)).
3. **Copiază setările MCP** afișate în clientul tău AI ([cum](#conectează-clientul-ai)).
4. **Spune-i agentului:** *„trimite-mi un mesaj cu salut”*.

Nu mai instalezi nimic: fără Node.js, fără bază de date, fără cont la noi.

## Instalare

Descărcările sunt pe [ultimul release](https://github.com/eusfelix/heyhuman/releases/latest); `SHA256SUMS.txt` e atașat, iar scripturile de instalare îl verifică singure.

<details open><summary><b>macOS</b></summary>

O singură comandă în Terminal (descarcă, verifică suma de control, instalează și deschide GUI-ul):

```bash
curl -fsSL https://github.com/eusfelix/heyhuman/releases/latest/download/install.sh | sh
```

Sau aplicația: descarcă `HeyHuman-macos-arm64.zip` (Apple Silicon) sau `HeyHuman-macos-x64.zip` (Intel), dezarhivează și trage **HeyHuman.app** în Applications. Nu e semnată cu un cont Apple Developer plătit, deci macOS cere o aprobare o singură dată: pe macOS 15 și mai nou, *System Settings → Privacy & Security → Open Anyway*; pe versiuni mai vechi, clic dreapta pe aplicație → *Open*.
Aplicația pornește HeyHuman în fundal și deschide GUI-ul; dacă o deschizi din nou, doar redeschide GUI-ul. Ca s-o ștergi, șterge aplicația (setările rămân în `~/.heyhuman-local`).
</details>

<details open><summary><b>Windows</b> (PowerShell)</summary>

```powershell
irm https://github.com/eusfelix/heyhuman/releases/latest/download/install.ps1 | iex
```

Descărcat așa, fișierul nu e marcat de SmartScreen. Dacă descarci `heyhuman-local-windows-x64.exe` din browser, SmartScreen avertizează că aplicația nu e semnată: *More info → Run anyway*. La dublu-click se deschide o fereastră de consolă — las-o deschisă sau activează [Pornirea automată](#pornire-automată-după-restart), ca să ruleze în fundal.
</details>

<details open><summary><b>Linux</b> (x64 și arm64, de ex. Raspberry Pi)</summary>

```bash
curl -fsSL https://github.com/eusfelix/heyhuman/releases/latest/download/install.sh | sh
```

Sau descarcă `heyhuman-local-linux-x64.tar.gz` (`-arm64` pe ARM) și rulează `tar -xzf heyhuman-local-linux-x64.tar.gz && ./heyhuman-local` (arhiva păstrează bitul de execuție, pe care browserele îl pierd).
</details>

Ca să verifici manual o descărcare: `sha256sum -c --ignore-missing SHA256SUMS.txt` (Linux) sau `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` (macOS). Linkurile de mai sus merg după publicarea primului release cu aceste fișiere.

<details><summary><b>Docker</b></summary>

```bash
curl -O https://raw.githubusercontent.com/eusfelix/heyhuman/main/heyhuman-local/docker-compose.yml
docker compose up -d
docker compose logs heyhuman-local | head     # arată cheia de acces generată la prima pornire
```
Deschide <http://127.0.0.1:3939>, intră cu cheia aceea și conectează-ți canalul (canalele) acolo. Imagine: `ghcr.io/eusfelix/heyhuman-local`.
Tot ce trebuie să supraviețuiască actualizărilor (cheia de acces, sesiunea Matrix și cheile de criptare) stă în volumul `data` (`/data`).
</details>

<details><summary><b>Orice sistem cu Node ≥ 22</b></summary>

```bash
curl -LO https://github.com/eusfelix/heyhuman/releases/latest/download/heyhuman-local.mjs
node heyhuman-local.mjs
```
</details>

Pornește binarul fără argumente și se deschide **GUI-ul la <http://127.0.0.1:3939>**. La prima pornire se generează o **cheie de acces** pentru clientul AI, salvată în `~/.heyhuman-local/mcp-api-key` (mod 0600).

## Configurează Telegram

1. În Telegram deschide [@BotFather](https://t.me/BotFather), trimite `/newbot`, alege un nume și copiază **token-ul**.
2. Lipește token-ul în cardul **Bot Telegram** din GUI și apasă *Salvează și pornește*.
3. Deschide noul tău bot în Telegram și trimite `/start`. Asta te face **proprietarul** lui — nimeni altcineva nu-l poate folosi. (Ca să-l legi de contul tău din start, setează `OWNER_TELEGRAM_ID`.)

Fără GUI: `BOT_TOKEN=123456:ABC… ./heyhuman-local` (Windows: `$env:BOT_TOKEN="…"; .\heyhuman-local.exe`).

## Configurează Matrix

Matrix e opțional și merge de sine stătător — **nu** ai nevoie de Telegram. Ai nevoie de două conturi Matrix: **al tău** (cel pe care îl folosești deja în clientul tău Matrix — Element, [Buzzmigo](https://buzzmigo.ro), …) și **un cont dedicat botului**.

**1. Creează contul botului** (o singură dată, două minute)

1. Alege serverul Matrix pentru bot. Cel mai simplu e serverul pe care stă contul tău, sau un server propriu/al firmei. Merge orice homeserver cu autentificare prin parolă (Synapse, Dendrite, Conduit…).
2. În clientul tău Matrix (o fereastră privată e utilă) creează acolo un al doilea cont, cu un nume de utilizator de ex. `heyhuman-bot`, și o **parolă**. Folosește formularul cu utilizator/parolă — conturile create cu *Continue with Google/GitHub/…* (single sign-on) n-au parolă și nu pot fi folosite. Unele servere cer confirmarea unei adrese de email.
3. Notează numele complet al botului, de ex. `@heyhuman-bot:matrix.example.org`, și parola lui. Poți închide fereastra — de acum botul se autentifică singur.

**2. Conectează-l** — în GUI deschide cardul **Matrix** și completează:

- **Server Matrix** — homeserverul tău, de ex. `matrix.example.org`
- **Cont bot** — `heyhuman-bot` (sau `@heyhuman-bot:matrix.example.org`)
- **Parola botului** — parola de la pasul 1
- **Contul tău Matrix** — contul tău obișnuit, de ex. `@tu:matrix.example.org` — **singurul** cont cu care vorbește botul

Apasă **Conectează Matrix**. Botul creează un chat criptat cu tine.

**3. Spune salut** — deschide Element cu *contul tău*, acceptă invitația de la bot și scrie orice. Cardul Matrix devine *conectat*.

Fără GUI / Docker: setează `MATRIX_HOMESERVER`, `MATRIX_USER`, `MATRIX_OWNER` și — doar la prima pornire — `MATRIX_PASSWORD` (vezi [Configurare](#configurare)).

**Bine de știut**

- **Parola se folosește o singură dată.** Nu se scrie niciodată pe disc, nu mai e afișată de GUI, nu apare în loguri. Pe calculatorul tău rămân *sesiunea* și cheile de criptare, în `~/.heyhuman-local/matrix/` (Docker: `/data/matrix`, mod 0600). Ele supraviețuiesc restarturilor, actualizărilor, rollback-urilor și unei reinstalări fără `--purge`, deci botul păstrează același device și își poate citi mesajele mai vechi. Dacă serverul scoate vreodată botul din sesiune, GUI-ul cere din nou parola.
- **Botul se verifică singur.** La prima autentificare își creează identitatea de criptare și își semnează singur device-ul („cross-signing”), așa că Element nu mai afișează avertismentul *„neverificat de proprietar”*. Nu ai nimic de făcut. Dacă conectezi un cont care **are deja** o identitate cross-signing dintr-o autentificare anterioară în Element, HeyHuman nu o înlocuiește niciodată pe tăcute: cardul Matrix spune asta și oferă *Înlocuiește și verifică* (cere parola botului o dată; celelalte sesiuni ale contului pierd statusul de verificat — nu contează pentru un cont dedicat botului).
- **Criptarea e end-to-end** (Olm/Megolm) în chatul privat pe care botul îl creează cu tine. Operatorul serverului vede cine cu cine vorbește, nu ce.
- **Doar HTTPS** către homeserver (`http://` se acceptă doar pentru `localhost`); delegarea `.well-known` e urmată.
- **Comenzile încep cu `!`**, nu cu `/` (Element înghite `/`): `!start`, `!status`, `!replies on|off`, `!language en|ro`, `!help`.
- **Pe Matrix nu există butoane.** Când agentul îți pune o întrebare, variantele sunt numerotate (1️⃣ 2️⃣ …): reacționezi cu cifra, dai reply la mesaj sau scrii doar cifra.

## Conectează clientul AI

URL MCP: `http://127.0.0.1:3000/mcp` · header: `Authorization: Bearer <cheia de acces>` (GUI-ul le arată pe amândouă, cu *Copiază* și fragmente gata făcute).

```bash
# Claude Code
claude mcp add --transport http heyhuman \
  http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer CHEIA_TA"
```

```jsonc
// Cursor / VS Code / majoritatea clienților MCP
{
  "mcpServers": {
    "heyhuman": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer CHEIA_TA"
      }
    }
  }
}
```

```jsonc
// Claude Desktop (prin mcp-remote)
{
  "mcpServers": {
    "heyhuman": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:3000/mcp",
        "--header",
        "Authorization: Bearer CHEIA_TA"
      ]
    }
  }
}
```

Tool-uri: `send_message`, `send_photo`, `send_document`, `get_messages`, `wait_for_reply`, `ask_question`, `wait_for_answer`, `get_me`.
Buclă tipică: `send_message` → `wait_for_reply`; pentru decizii: `ask_question` → `wait_for_answer`.

**stdio în loc de HTTP:** setează `MCP_TRANSPORT=stdio`; clientul pornește binarul (`"command": "/calea/heyhuman-local"`, `"env": {"BOT_TOKEN": "…", "MCP_TRANSPORT": "stdio"}`). Fără port, fără cheie. Nu-l rula alături de o instanță HTTP cu același bot.

## Alegerea canalului pe care te găsește agentul

Cu un singur canal conectat, acolo ajunge totul. Cu **amândouă**, pur și simplu îi spui agentului, pe românește:

> *„Ține-mă la curent pe Matrix.”* · *„Anunță-mă pe Telegram când termini.”*

Pe dedesubt, fiecare tool de trimis/întrebat/așteptat are un parametru opțional `channel` (`telegram` sau `matrix`), iar `get_me` arată ce canale sunt conectate. Regulile care îl fac previzibil:

- **Un mesaj ajunge pe un singur canal — niciodată pe amândouă.** Fără dubluri.
- În GUI alegi doar canalul **implicit**, folosit când agentul nu spune altceva. Agentul poate alege totuși pe fiecare mesaj.
- Fiecare canal are comutatorul lui pornit/oprit și proprietarul lui. Dacă unul e oprit sau căzut, celălalt merge mai departe.
- Dacă agentul cere un canal oprit sau stricat, primește o **eroare clară**; mesajul nu e trimis pe tăcute în altă parte.
- Mesajele primite îi spun agentului de pe ce canal vin.

## Pornire automată după restart

```bash
# Telegram; sau apasă „Activează autostart” în GUI
./heyhuman-local install --token 123456:ABC…
# doar Matrix: conectează întâi Matrix în GUI, apoi rulează asta
./heyhuman-local install
./heyhuman-local status
```

- **Linux** — unitate systemd de **utilizator** + `loginctl enable-linger` (ca root: unitate de sistem) (pornește: la boot)
- **macOS** — LaunchAgent `dev.heyhuman.local` (`RunAtLoad` + `KeepAlive`) (pornește: la login)
- **Windows** — Scheduled Task `HeyHumanLocal` — ascuns, fără admin, repornește la eroare (pornește: la logon)

Copiază binarul în `~/.heyhuman-local/bin/`, ține setările în `~/.heyhuman-local/.env` (0600) și scrie logurile în `~/.heyhuman-local/logs/`.
`--owner <id telegram>` leagă botul Telegram de tine, `--port`, `--dry-run` arată exact ce s-ar scrie. Sesiunea și cheile Matrix sunt preluate așa cum sunt — nu se mai cere parola.

**Dezinstalare:** `./heyhuman-local uninstall` (oprește și șterge autostart-ul, păstrează configurația și cheile Matrix) · `uninstall --purge` (șterge și `~/.heyhuman-local`: token, cheie de acces, sesiune și chei Matrix).

## GUI-ul

<p align="center">
  <img src="assets/screenshots/gui-dark.png" alt="Mod întunecat" width="400">
  &nbsp;
  <img src="assets/screenshots/gui-mobile.png" alt="Layout mobil" width="170">
</p>

Conectezi Telegram și/sau Matrix · canal implicit și pornit/oprit per canal · status live · mesaj de test · autostart · adresa de ascultare · configurări MCP gata de copiat · EN/RO · luminos/întunecat · responsive.
GUI-ul ascultă **doar pe 127.0.0.1**, dacă nu decizi altfel (vezi [acces din rețea](#folosește-l-de-pe-alte-calculatoare-vpn)); respinge header-e `Host` străine
(DNS rebinding), cere un token CSRF per proces, are CSP strict și **nu arată și nu returnează niciodată token-ul botului sau parola Matrix**.
`GUI=off` îl oprește; `GUI_PORT` schimbă portul.

## Folosește-l de pe alte calculatoare (VPN)

Implicit nimic nu e accesibil din afara acestui calculator. Ca să-l ajungi de pe altul, schimbi unde ascultă serverul MCP —
**GUI → Acces din rețea**, sau `HOST` în `~/.heyhuman-local/.env`:

- **`127.0.0.1` (implicit)** — doar acest calculator
- **`10.8.0.1` (IP-ul tău de VPN)** — doar peer-ii din acel VPN
- **`0.0.0.0`** — toate rețelele la care e conectat calculatorul — folosește firewall/VPN

Cheia de acces rămâne obligatorie. Apoi îndrepți clientul spre `http://<adresa aceea>:3000/mcp`. GUI-ul de administrare rămâne local, dacă nu bifezi
*„Expune și această pagină de administrare”* (`GUI_HOST`); când e expus cere cheia de acces (cu limitare de încercări, cookie `HttpOnly` + `SameSite=Strict`) și răspunde doar la host-uri IP-literal
(nume DNS se adaugă prin `GUI_ALLOWED_HOSTS`). E HTTP simplu, deci ține-l în VPN (WireGuard, Tailscale, SoftEther…) sau pune TLS în față. **Nu-l publica pe internetul deschis.**
Conexiunile Telegram și Matrix în sine sunt doar de ieșire — nu cer niciun port deschis spre interior.

## Configurare

Variabile de mediu sau `.env` (`./.env`, apoi `~/.heyhuman-local/.env`). Ai nevoie de cel puțin un canal — `BOT_TOKEN` (Telegram) și/sau setările Matrix — și pe amândouă le poți seta din GUI.

- **`BOT_TOKEN`** — Token Telegram de la @BotFather (opțional dacă ai Matrix)
- **`OWNER_TELEGRAM_ID`** — Leagă botul Telegram de id-ul tău numeric (altfel câștigă primul `/start`)
- **`CHAT_ID`** — Chat Telegram fix pentru mesaje (de ex. un grup)
- **`MATRIX_HOMESERVER`** — Serverul Matrix (`matrix.example.org` sau `https://…`)
- **`MATRIX_USER`** — Contul botului (`heyhuman-bot` sau `@heyhuman-bot:matrix.example.org`)
- **`MATRIX_OWNER`** — *Contul tău* (`@tu:matrix.example.org`), singurul cu care vorbește botul
- **`MATRIX_PASSWORD`** — Parola botului — folosită o dată la prima autentificare, niciodată salvată; șterge-o după
- **`MATRIX_E2EE`** — `off` dezactivează criptarea end-to-end (implicit: `on`)
- **`MCP_API_KEY`** — Cheia Bearer pentru endpoint-ul MCP (implicit: generată automat)
- **`HOST` / `PORT`** — adresa și portul MCP (implicit: `127.0.0.1` / `3000`)
- **`GUI` / `GUI_HOST` / `GUI_PORT`** — GUI web local (oprit implicit în modul stdio) (implicit: `on` / `127.0.0.1` / `3939`)
- **`MCP_TRANSPORT`** — `http` sau `stdio` (implicit: `http`)
- **`UPDATE_CHECK`** — `off` oprește verificarea zilnică a versiunii noi (implicit: `on`)
- **`HEYHUMAN_HOME`** — folderul de date: cheie, `.env`, loguri, binar instalat, `matrix/` (implicit: `~/.heyhuman-local`)
- **`DEFAULT_LANGUAGE`, `LOG_LEVEL`** — limba botului (`en`/`ro`), nivel de log (implicit: `en`, `info`)

## Actualizare

```bash
# există o versiune mai nouă?
./heyhuman-local update --check
# descarcă, verifică, instalează, repornește (întreabă întâi; --yes sare peste întrebare)
./heyhuman-local update
```

Sau apasă **Actualizează acum** în GUI când apare banner-ul. Aplicația doar *anunță* versiunile noi (o verificare la 24 h în API-ul GitHub Releases; `UPDATE_CHECK=off` o oprește) — nu se instalează niciodată singură.

Ce face `update`: descarcă binarul pentru sistemul tău din ultimul [release](https://github.com/eusfelix/heyhuman/releases/latest) **doar prin HTTPS**, verifică **SHA-256** față de `SHA256SUMS.txt` din release, îl pornește o dată cu `--version` ca să se asigure că rulează, schimbă fișierul atomic (merge și pe Windows: `.exe`-ul care rulează e redenumit, nu suprascris), repornește serviciul (sau procesul pornit manual) și așteaptă ca `/health` să raporteze versiunea nouă. **Dacă versiunea nouă nu răspunde, revine automat** la cea veche și o repornește; fișierul anterior rămâne alături ca `heyhuman-local.old`. Progresul e în `~/.heyhuman-local/update-status.json`.

**Setările tale supraviețuiesc actualizărilor și rollback-urilor:** token-ul, cheia de acces, proprietarul, canalul implicit, limba și sesiunea Matrix cu cheile ei de criptare stau în folderul de date, pe care actualizările nu-l ating. Fișierele sunt versionate: o versiune mai veche, dacă găsește date scrise de una mai nouă, refuză să pornească Matrix în loc să șteargă ceva.

**Ce garantează și ce nu.** HTTPS plus checksum te protejează de descărcări corupte sau modificate și de un atacator din rețea. **Nu** te protejează dacă contul GitHub sau release-ul în sine e compromis: fișierul cu checksum-uri vine din același release, iar binarele nu sunt semnate cu o cheie independentă (cele de macOS sunt doar semnate ad-hoc, cele de Windows nu sunt semnate). Downgrade-urile sunt refuzate. Dacă acest model de amenințare contează pentru tine, verifică release-urile manual sau compilează din sursă.

**Docker:** `docker compose pull && docker compose up -d` (GUI-ul arată același îndemn). **Din sursă / npm:** `git pull && npm ci`.
Verificarea trimite un simplu GET către `api.github.com` (IP-ul tău și un user-agent `heyhuman-local/<versiune>`, nimic altceva).

## Depanare

- **GUI spune *port ocupat* / GUI nu se deschide** — rulează altă instanță: `./heyhuman-local status`; sau setează `GUI_PORT` / `PORT`
- **`401 unauthorized` de la client** — cheie greșită: GUI → *Cheie de acces → Arată*, sau `cat ~/.heyhuman-local/mcp-api-key`
- ****Telegram:** botul tace** — trimite întâi `/start` **botului tău** (setează `OWNER_TELEGRAM_ID` ca proprietarul să fie permanent)
- ****Telegram:** *Token respins (401)*** — token revocat sau greșit — `/token` în @BotFather, lipește-l din nou în GUI
- ****Telegram:** două copii se bat (`409 Conflict`)** — același token e citit de două ori: oprește cealaltă instanță (serviciu autostart + rulare manuală)
- ****Matrix:** *Wrong username or password*** — folosește contul botului (nu al tău) și formularul cu utilizator/parolă — nu autentificarea Google/GitHub
- ****Matrix:** *„password login not allowed”*** — serverul oferă doar single sign-on; creează contul botului pe un server cu autentificare prin parolă
- ****Matrix:** nu apare invitația în Element** — verifică să fie scris exact *Contul tău Matrix* (`@tu:matrix.example.org`) și să fii autentificat în Element cu acel cont; uită-te la *Invitații* (și în folderele low-priority/spam)
- ****Matrix:** *„unable to decrypt”* în Element** — normal pentru mesaje de dinainte să intri sau dintr-o sesiune veche; cele noi merg. Dacă persistă, scoate Matrix din GUI și conectează-l din nou
- ****Matrix:** cardul cere din nou parola** — serverul a încheiat sesiunea botului; introdu parola o dată — același device, aceleași chei
- ****Matrix:** *„Are nevoie de acordul tău”* la *Criptare*** — contul avea deja o identitate de criptare; apasă *Înlocuiește și verifică* (vezi mai sus)
- **macOS *„cannot be opened”*** — `xattr -d com.apple.quarantine heyhuman-local`
- **Serviciul Linux nu supraviețuiește la logout** — `loginctl enable-linger $USER` (îl face `install`; cere permisiune polkit)
- **Loguri** — `~/.heyhuman-local/logs/heyhuman-local.log` (Linux: și `journalctl --user -u heyhuman-local`)

## Limite (lista sinceră)

- **Fișierele trimise de tine agentului nu ajung la el.** Atât pe Telegram, cât și pe Matrix, agentul vede *că* ai trimis o poză sau un document (și textul care o însoțește), nu fișierul în sine. Textul, reply-urile, apăsările de butoane și reacțiile merg. Agentul îți poate trimite poze și fișiere.
- **Comenzile Matrix folosesc `!`** (`!status`), cele de Telegram folosesc `/`.
- **Matrix nu are butoane**, așa că întrebările sunt numerotate; răspunzi cu o reacție, un reply sau cifra.
- **Matrix e cu un singur proprietar:** botul vorbește doar cu contul setat ca proprietar și acceptă invitații doar de la el.
- **Verificarea interactivă cu emoji e opțională.** Botul își semnează deja singur device-ul, deci nu ai nevoie de ea. Dacă o vrei totuși: în Element deschide chatul cu botul, deschide profilul botului și alege *Verify*; cardul Matrix din GUI-ul HeyHuman arată cererea — apasă *Acceptă*, compară emoji-urile cu cele din Element și apasă *Se potrivesc*. O poate porni doar ownerul configurat; versiunea găzduită nu o oferă.
- **Mesajele nu se stochează.** Mesajele primite stau în RAM cel mult 10 minute; la restart dispar. E o caracteristică.
- **Starea platformelor:** binarele și instalatoarele de serviciu sunt construite per-SO în CI și testate zilnic pe Linux. Variantele Windows și macOS folosesc același cod, dar au fost testate mai puțin pe viu; Docker e construit în CI. Dacă ceva nu merge, deschide un issue cu fișierul de log.

## Confidențialitate și securitate

- **Fără bază de date, fără logarea mesajelor.** Mesajele primite stau în RAM ≤10 min și dispar la restart. Pe disc: configurația, cheia de acces, sesiunea/cheile Matrix și logurile operaționale.
- **Implicit doar localhost**, autentificare Bearer (comparare în timp constant) pe `/mcp`, un singur proprietar per canal, străinii sunt respinși.
- **Fără telemetrie.** Traficul de ieșire merge doar către `api.telegram.org` (long polling) și către homeserver-ul tău Matrix — nu e nevoie de port deschis sau webhook.
- Secretele se păstrează cu permisiuni `0600`; token-ul botului și parola Matrix nu sunt returnate niciodată de GUI sau de API. Parola Matrix nu se scrie deloc pe disc.

## Build din sursă

```bash
npm ci && npm test          # teste unitare (+ teste Matrix pe un homeserver real când MATRIX_TEST_* e setat)
npm run build               # dist/heyhuman-local.mjs (bundle dintr-un fișier, Node ≥ 22)
npm run build:sea           # binar independent pentru sistemul curent (Node SEA)
```
Release-urile se construiesc cu `.github/workflows/release.yml` la un tag `v*`: teste pe Windows/macOS/Linux, binare pentru 5 ținte, checksum-uri, release GitHub, imagine Docker multi-arch.

## Licență

[MIT](LICENSE) — gratuit pentru uz personal și comercial.
