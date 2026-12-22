#!/bin/sh
# Turns before.html and after.html into the PNGs used by the README. Needs Google Chrome (or set CHROME).
cd "$(dirname "$0")" || exit 1
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
shot() {
  height=$("$CHROME" --headless=new --disable-gpu --window-size=1600,100 --dump-dom "file://$PWD/$1.html" 2>/dev/null | sed -n 's/.*data-height="\([0-9]*\)".*/\1/p' | head -1)
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --window-size=1600,"$height" --screenshot="$PWD/$1.png" "file://$PWD/$1.html" 2>/dev/null
}
shot before
shot after
