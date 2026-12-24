#!/bin/sh
# Builds the game and runs its server at http://localhost:8080 (or the port given as $1).
set -eu
cd "$(dirname "$0")"
./build.sh
exec build/server "$@"
