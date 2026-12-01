#!/usr/bin/env bash
# Publish out/recent/* to the single-commit `data` branch, keeping the files the
# other job published (grid.json vs seasonal.json). Both workflows share one
# concurrency group, so they never run this at the same time.
set -euo pipefail
repo="https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
work="$(mktemp -d)"
if git clone -q --depth 1 --branch data "$repo" "$work/old" 2>/dev/null; then
  mkdir -p "$work/new/recent"
  cp -R "$work/old/recent/." "$work/new/recent/" 2>/dev/null || true
else
  mkdir -p "$work/new/recent"
fi
# Files of the old per-province job (replaced by grid.json).
rm -f "$work/new/recent/all.json" "$work/new/recent/index.json" "$work/new/recent/"ES-*.json
cp -R out/recent/. "$work/new/recent/"
cp scripts/DATA_README.md "$work/new/README.md"
cd "$work/new"
git init -q -b data
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add -A
git commit -q -m "eBird-derived data $(date -u +%F)"
git push -q -f "$repo" data  # single commit, replaced every time (no history growth)
