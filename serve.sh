#!/bin/sh
# Builds the game and runs its server at http://localhost:8080 (or the port given).
# --host lets other machines in, on every address or on the one after it.
set -eu
cd "$(dirname "$0")"
./build.sh
exec build/server "$@"
