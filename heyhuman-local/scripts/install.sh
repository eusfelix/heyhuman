#!/bin/sh
# HeyHuman Local — instalare cu o comandă (macOS și Linux):
#   curl -fsSL https://github.com/eusfelix/heyhuman/releases/latest/download/install.sh | sh
#
# Descarcă binarul pentru sistemul tău din ULTIMUL release GitHub, verifică SHA-256 față de SHA256SUMS.txt
# din același release, îl pune în ~/.heyhuman-local/bin și îl pornește (se deschide GUI-ul în browser).
# Descărcat cu curl, fișierul nu primește marcajul „quarantine” → macOS nu îl blochează.
# Opțiuni: --no-start (doar instalează)   Env: HEYHUMAN_HOME, HEYHUMAN_REPO, HEYHUMAN_RELEASE_BASE (doar pentru teste)
set -eu

START=1
for a in "$@"; do case "$a" in --no-start) START=0 ;; -h|--help) sed -n '2,9p' "$0" 2>/dev/null; exit 0 ;; esac; done

REPO="${HEYHUMAN_REPO:-eusfelix/heyhuman}"
BASE="${HEYHUMAN_RELEASE_BASE:-https://github.com/$REPO/releases/latest/download}"
DATA="${HEYHUMAN_HOME:-$HOME/.heyhuman-local}"
BIN="$DATA/bin/heyhuman-local"
say() { printf '%s\n' "$*"; }
die() { printf 'Eroare: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in Linux) OS=linux ;; Darwin) OS=macos ;; *) die "sistem nesuportat: $(uname -s) (pe Windows folosește install.ps1)" ;; esac
case "$(uname -m)" in x86_64|amd64) ARCH=x64 ;; arm64|aarch64) ARCH=arm64 ;; *) die "arhitectură nesuportată: $(uname -m)" ;; esac
NAME="heyhuman-local-$OS-$ARCH"

# HTTPS obligatoriu; http doar dacă ai setat explicit HEYHUMAN_RELEASE_BASE (teste locale)
case "$BASE" in https://*) : ;; *) [ -n "${HEYHUMAN_RELEASE_BASE:-}" ] || die "adresa de descărcare trebuie să fie https" ;; esac
command -v curl >/dev/null 2>&1 || die "lipsește curl"
if command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"; elif command -v shasum >/dev/null 2>&1; then SHA="shasum -a 256"; else die "lipsește sha256sum/shasum"; fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT INT TERM
say "→ descarc $NAME …"
curl -fsSL --retry 2 "$BASE/SHA256SUMS.txt" -o "$TMP/SHA256SUMS.txt" || die "nu pot descărca SHA256SUMS.txt (există un release publicat?)"
curl -fSL --retry 2 "$BASE/$NAME" -o "$TMP/$NAME" || die "nu pot descărca $NAME"

want="$(awk -v n="$NAME" '{f=$2; sub(/^\*/,"",f); if (f==n) {print $1; exit}}' "$TMP/SHA256SUMS.txt")"
[ -n "$want" ] || die "$NAME nu apare în SHA256SUMS.txt"
got="$($SHA "$TMP/$NAME" | awk '{print $1}')"
[ "$want" = "$got" ] || die "SHA-256 nu corespunde (așteptat $want, primit $got) — nu instalez"
say "✔ SHA-256 verificat"

chmod 755 "$TMP/$NAME"
mkdir -p "$DATA/bin" "$DATA/logs"
# dacă rulează o versiune veche, o oprim ca să pornească cea nouă (mv e atomic)
if [ -f "$DATA/heyhuman-local.pid" ]; then
  old="$(cat "$DATA/heyhuman-local.pid" 2>/dev/null || true)"
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then kill -TERM "$old" 2>/dev/null || true; sleep 1; fi
fi
cp "$TMP/$NAME" "$BIN.new" && mv -f "$BIN.new" "$BIN"
[ "$OS" = macos ] && command -v xattr >/dev/null 2>&1 && xattr -cr "$BIN" 2>/dev/null || true
say "✔ instalat: $BIN ($("$BIN" --version 2>/dev/null || echo '?'))"

# comandă scurtă în PATH, dacă ~/.local/bin există
if [ -d "$HOME/.local/bin" ]; then ln -sf "$BIN" "$HOME/.local/bin/heyhuman-local" && say "✔ comandă: heyhuman-local"; fi

if [ "$START" = 1 ]; then
  say "→ pornesc HeyHuman (se deschide GUI-ul: http://127.0.0.1:3939/)"
  HEYHUMAN_OPEN=1 nohup "$BIN" --open >> "$DATA/logs/app.log" 2>&1 &
  say "  Pornire automată la restart: din GUI → Autostart."
else
  say "Pornește cu: $BIN --open"
fi
