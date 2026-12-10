#!/usr/bin/env bash
# Starts photomaps in this terminal (Ctrl+C stops it).
cd "$(dirname "$0")"
export PATH="$PWD/runtime/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
# Homebrew's node@24 and the like are not on PATH by themselves.
for dir in $(ls -d /opt/homebrew/opt/node@*/bin /usr/local/opt/node@*/bin 2>/dev/null | sort -t@ -k2 -n -r); do
	PATH="$PATH:$dir"
done
exec node server.js
