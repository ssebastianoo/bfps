#!/bin/sh
# Lets a banned player back in, by the name they were removed under. The match goes on.
set -eu
cd "$(dirname "$0")"
if [ -z "${1:-}" ]; then
  echo 'usage: ./unban.sh name' >&2
  exit 2
fi
rm -f build/unbanned
printf '%s' "$*" > build/unban.new
mv build/unban.new build/unban
# The server looks once a second.
for _ in 1 2 3 4 5; do
  sleep 1
  if [ -s build/unbanned ]; then
    cat build/unbanned
    rm -f build/unbanned
    exit 0
  fi
done
rm -f build/unban
echo 'no answer: is the server running?' >&2
exit 1
