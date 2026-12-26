#!/bin/bash
# Împachetează binarul SEA de macOS într-un HeyHuman.app (semnătură ad-hoc) și îl arhivează în .zip.
# Executabilul principal al aplicației e chiar binarul SEA (nu un script): la dublu-click el se copiază în folderul de date
# și pornește de acolo (vezi src/app-launcher.js).
# Merge pe macOS (codesign) SAU pe Linux (rcodesign, https://github.com/indygreg/apple-platform-rs).
# Folosire:  scripts/package-macos-app.sh dist/heyhuman-local-macos-arm64 arm64
# Rezultat:  dist/HeyHuman-macos-arm64.zip   (pentru teste: HH_OUT=<folder> schimbă „dist”, HH_NO_SIGN=1 sare peste semnare)
set -euo pipefail
BIN="${1:?cale către binarul SEA}"; ARCH="${2:?arm64|x64}"
cd "$(dirname "$0")/.."
D="${HH_OUT:-dist}"
OUT="$D/HeyHuman-macos-$ARCH.zip"
APP="$D/app-$ARCH/HeyHuman.app"
VERSION="$(node -p "require('./package.json').version")"

rm -rf "$D/app-$ARCH"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/HeyHuman"
chmod 755 "$APP/Contents/MacOS/HeyHuman"
cp assets/HeyHuman.icns "$APP/Contents/Resources/HeyHuman.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>HeyHuman</string>
  <key>CFBundleDisplayName</key><string>HeyHuman</string>
  <key>CFBundleIdentifier</key><string>dev.heyhuman.local.app</string>
  <key>CFBundleExecutable</key><string>HeyHuman</string>
  <key>CFBundleIconFile</key><string>HeyHuman</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST

if [ -n "${HH_NO_SIGN:-}" ]; then
  echo "HH_NO_SIGN: sar peste semnare (doar teste)" >&2
  (cd "$D/app-$ARCH" && zip -qry "$(cd .. && pwd)/HeyHuman-macos-$ARCH.zip" HeyHuman.app)
elif [ "$(uname -s)" = "Darwin" ]; then
  codesign --force --deep --sign - "$APP"      # ad-hoc: fără cont Apple Developer (Gatekeeper tot cere aprobarea la prima pornire)
  codesign --verify --deep --strict "$APP"
  ditto -c -k --keepParent "$APP" "$OUT"       # păstrează bitul de execuție și atributele
else
  if command -v rcodesign >/dev/null 2>&1; then
    rcodesign sign "$APP"                      # ad-hoc, de pe Linux (fără cheie = semnătură ad-hoc)
  else
    echo "ATENȚIE: nici macOS, nici rcodesign — aplicația rămâne NESEMNATĂ (doar pentru verificări, nu o publica)." >&2
  fi
  (cd "$D/app-$ARCH" && zip -qry "$(cd .. && pwd)/HeyHuman-macos-$ARCH.zip" HeyHuman.app)   # zip păstrează bitul de execuție
fi
echo "$OUT"
