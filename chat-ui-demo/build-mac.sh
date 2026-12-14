#!/bin/sh
set -eu
cd "$(dirname "$0")"
app="build/ChatDemo.app"
if [ -e "$app" ]; then
  echo "Move the existing $app before rebuilding." >&2
  exit 1
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/web"
swiftc -swift-version 5 -O macapp/main.swift -o "$app/Contents/MacOS/ChatDemo" -framework Cocoa -framework WebKit
cp macapp/Info.plist "$app/Contents/Info.plist"
cp index.html styles.css app.js "$app/Contents/Resources/web/"
cp -R assets "$app/Contents/Resources/web/assets"
codesign --force --sign - "$app"
