#!/bin/bash
# Împachetează binarul SEA de macOS într-un HeyHuman.app (semnătură ad-hoc) și îl arhivează în .zip.
# Folosire (pe macOS):  scripts/package-macos-app.sh dist/heyhuman-local-macos-arm64 arm64
# Rezultat:             dist/HeyHuman-macos-arm64.zip   (HH_OUT=<folder> schimbă folderul „dist”, pentru teste)
set -euo pipefail
BIN="${1:?cale către binarul SEA}"; ARCH="${2:?arm64|x64}"
cd "$(dirname "$0")/.."
D="${HH_OUT:-dist}"
OUT="$D/HeyHuman-macos-$ARCH.zip"
APP="$D/app-$ARCH/HeyHuman.app"
VERSION="$(node -p "require('./package.json').version")"

rm -rf "$D/app-$ARCH"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp scripts/macos-app/HeyHuman "$APP/Contents/MacOS/HeyHuman"
chmod 755 "$APP/Contents/MacOS/HeyHuman"
cp "$BIN" "$APP/Contents/Resources/heyhuman-local"
chmod 755 "$APP/Contents/Resources/heyhuman-local"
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

if [ "$(uname -s)" = "Darwin" ]; then
  codesign --force --deep --sign - "$APP"      # ad-hoc: fără cont Apple Developer (Gatekeeper tot cere aprobarea la prima pornire)
  codesign --verify --deep --strict "$APP"
  ditto -c -k --keepParent "$APP" "$OUT"       # păstrează bitul de execuție și atributele
else
  echo "Nu e macOS: sar peste codesign; creez .zip doar pentru verificări (nu-l publica)." >&2
  (cd "$D/app-$ARCH" && zip -qry "$(cd .. && pwd)/HeyHuman-macos-$ARCH.zip" HeyHuman.app)
fi
echo "$OUT"
