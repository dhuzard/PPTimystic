#!/bin/sh
if ! command -v node >/dev/null 2>&1; then
  osascript -e 'display alert "PPTimystic needs Node.js 22.13+ on the desktop PATH. Ask your installer for help."'
  exit 1
fi
exec node "$(dirname "$0")/scripts/launch-studio.mjs"
