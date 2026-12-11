#!/bin/sh
# Rebuild bot-brawl-pitch.pdf from bot-brawl-pitch.html with headless Chrome.
set -eu
cd "$(dirname "$0")"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="$PWD/bot-brawl-pitch.pdf" "file://$PWD/bot-brawl-pitch.html"
