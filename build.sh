#!/bin/sh
# Compiles src/ to web/game.wasm for the page, and server/ with the same src/ to the program build/server.
set -eu
cd "$(dirname "$0")"
PATH="$PATH:$HOME/.blood/bin"
mkdir -p build
blood build blood_fps --emit cdylib --target wasm32-unknown-unknown -o web/game.wasm
blood build server.main -o build/server
