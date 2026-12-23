#!/bin/sh
# Compiles src/*.blood to web/game.wasm.
set -eu
cd "$(dirname "$0")"
PATH="$PATH:$HOME/.blood/bin"
exec blood build blood_fps --emit cdylib --target wasm32-unknown-unknown -o web/game.wasm
