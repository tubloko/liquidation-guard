#!/usr/bin/env bash
# One-time setup of the public data repo from the app repo (run by the coordinator after the owner has created the
# EMPTY public repo; this script creates nothing on GitHub). It pushes:
#   main  <- ops/kroklabs-data/ (README + .github/workflows/snapshot.yml)
#   data  <- the app repo's current `data` branch WITH its full history (history/ files and every snapshot commit)
# Usage: ops/kroklabs-data/bootstrap.sh git@github.com:<owner>/kroklabs-data.git [app-remote, default origin]
set -euo pipefail
TARGET="${1:?target repo URL, e.g. git@github.com:<owner>/kroklabs-data.git}"
APP_REMOTE="${2:-origin}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Refuse a target that already has branches (never overwrite).
if [ -n "$(git ls-remote --heads "$TARGET")" ]; then
  echo "target already has branches; refusing to overwrite" >&2
  exit 1
fi

# main first (the first pushed branch becomes the default one): the template only, fresh history.
git -C "$WORK" init -q -b main
cp -R "$HERE/README.md" "$HERE/.github" "$WORK/"
git -C "$WORK" add README.md .github
git -C "$WORK" -c user.name="krok-labs-release" -c user.email="hello@kroklabs.com" commit -q -m "Snapshot workflow and README"
git -C "$WORK" push -q "$TARGET" main

# data: full history of the app repo's data branch.
git -C "$ROOT" fetch "$APP_REMOTE" data
git -C "$ROOT" push "$TARGET" "refs/remotes/$APP_REMOTE/data:refs/heads/data"
echo "pushed: data (with history) and main to $TARGET"
