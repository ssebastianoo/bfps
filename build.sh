#!/bin/sh
# Compiles src/ to web/game.wasm for the page, server/ with the same src/ to build/server, and admin/ to build/admin.
set -eu
cd "$(dirname "$0")"
PATH="$PATH:$HOME/.blood/bin"
version() { sed -n 's/.*const VERSION.* = \([0-9]*\)$/\1/p' "$1"; }
if [ "$(version web/net.js)" != "$(version server/server.blood)" ]; then
  echo "VERSION differs between web/net.js and server/server.blood" >&2
  exit 1
fi
mkdir -p build
blood build blood_fps --emit cdylib --target wasm32-unknown-unknown -o web/game.wasm
blood build server.main -o build/server
blood build admin.main -o build/admin
