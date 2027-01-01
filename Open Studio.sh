#!/bin/sh
if ! command -v node >/dev/null 2>&1; then
  zenity --error --text='PPTimystic needs Node.js 22.13+ on the desktop PATH. Ask your installer for help.' || echo 'Node.js 22.13+ is required.' >&2
  exit 1
fi
exec node "$(dirname "$0")/scripts/launch-studio.mjs"
