#!/usr/bin/env python3
"""Build a derived ~10 km grid of recent sightings in Spain from the eBird API.

1. `/data/obs/ES/recent?back=30` lists the species reported in Spain in the
   last 30 days (one record each).
2. For each species, `/data/obs/ES/recent/{species}?back=30` returns the most
   recent observation at every location where it was reported.
3. Locations are binned into 0.1° × 0.1° cells (~11 × 9 km in Spain) and only
   per-cell counts are published: number of locations with reports and days
   since the latest one. No coordinates, observers, counts or checklists are
   published, and personal (private) locations only add to the counts. Each
   cell is labelled with its most-reported *public* hotspot, if any.

Runs daily in GitHub Actions with the owner's key from the EBIRD_API_KEY secret
(sent only in the `x-ebirdapitoken` header; never printed or written).

Usage:
  EBIRD_API_KEY=... python3 scripts/fetch_grid.py --out out [--state state]
  (--api-base / --taxonomy-url point it to test/fake_ebird.py for local tests)

Output: out/recent/grid.json
  {updated, window, cell, regions: [{code, name, bounds}],
   cells: {"i,j": [hotspot name, locId]},          # labels, public hotspots only
   species: {code: [[i, j, locations, days since latest], ...]}, terms}
  where cell (i, j) covers lat [i/10, (i+1)/10) and lng [j/10, (j+1)/10).
"""
import argparse
import collections
import csv
import datetime as dt
import io
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.ebird.org/v2"
TAXONOMY_URL = "https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv"
COUNTRY = "ES"
WINDOW = 30          # days
CELL = 0.1           # degrees
PAUSE = float(os.environ.get("EBIRD_PAUSE", "1.5"))  # seconds between API calls; grows on HTTP 429
MAX_PAUSE = 10.0
BUDGET = 50 * 60     # seconds; after that, publish what we have
TERMS = ("Derived from eBird data (ebird.org), Cornell Lab of Ornithology. Subject to the eBird Data "
         "Access Terms of Use: https://www.birds.cornell.edu/home/ebird-data-access-terms-of-use/ "
         "- non-commercial use only.")


def fetch(req, what, timeout=60, attempts=5):
    """GET with retries: the eBird API is sometimes slow, rate-limits or answers 5xx.

    Every 429 (Too Many Requests) also makes the pause between calls 1.5× longer
    for the rest of the run, so we settle below eBird's limit instead of hitting it.
    """
    global PAUSE
    for attempt in range(attempts):
        time.sleep(PAUSE if attempt == 0 else 20 * attempt)
        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            retry = e.code in (429, 500, 502, 503, 504)
            reason = f"HTTP {e.code}"
            if e.code == 429 and PAUSE < MAX_PAUSE:
                PAUSE = min(MAX_PAUSE, PAUSE * 1.5)
                reason += f", pause now {PAUSE:.1f}s"
        except (urllib.error.URLError, OSError) as e:  # timeouts, resets
            retry, reason = True, f"{type(e).__name__} {getattr(e, 'reason', e)}"
        print(f"retry {what}: {reason} after {time.monotonic() - started:.0f}s", file=sys.stderr, flush=True)
        if not retry or attempt == attempts - 1:
            raise RuntimeError(f"{reason} for {what}")


class Client:
    def __init__(self, base, key):
        self.base, self.key, self.calls = base.rstrip("/"), key, 0

    def get(self, path):
        self.calls += 1
        req = urllib.request.Request(self.base + path, headers={"x-ebirdapitoken": self.key, "User-Agent": "ebird-lifelist"})
        return json.loads(fetch(req, path.split("?")[0]))


def load_taxonomy(url):
    """speciesCode -> species-level code (subspecies groups/forms roll up via REPORT_AS)."""
    data = fetch(urllib.request.Request(url, headers={"User-Agent": "ebird-lifelist"}), "taxonomy", timeout=180)
    out = {}
    for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig"))):
        cat, code = row["CATEGORY"], row["SPECIES_CODE"]
        if cat == "species":
            out[code] = code
        elif cat in ("issf", "form", "intergrade") and row.get("REPORT_AS"):
            out[code] = row["REPORT_AS"]
    return out


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="out")
    ap.add_argument("--state", default="state", help="cache for region names/bounds (rarely change)")
    ap.add_argument("--api-base", default=API)
    ap.add_argument("--taxonomy-url", default=TAXONOMY_URL)
    ap.add_argument("--today", help="YYYY-MM-DD, for tests")
    ap.add_argument("--budget", type=int, default=BUDGET)
    args = ap.parse_args()

    key = os.environ.get("EBIRD_API_KEY")
    if not key:
        sys.exit("EBIRD_API_KEY is not set")
    deadline = time.monotonic() + args.budget
    api = Client(args.api_base, key)
    to_species = load_taxonomy(args.taxonomy_url)
    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(dt.timezone.utc).date()

    # Province names and bounding boxes: only used by the app to centre a typed zone.
    regions = read_json(os.path.join(args.state, "regions.json"), {})
    for reg in api.get(f"/ref/region/list/subnational2/{COUNTRY}?fmt=json"):
        if reg["code"] not in regions:
            info = api.get(f"/ref/region/info/{reg['code']}")
            regions[reg["code"]] = {"name": reg.get("name") or info.get("result"), "bounds": info.get("bounds")}
    write_json(os.path.join(args.state, "regions.json"), regions)

    codes = sorted({to_species[o["speciesCode"]] for o in api.get(f"/data/obs/{COUNTRY}/recent?back={WINDOW}")
                    if o.get("speciesCode") in to_species})
    print(f"{len(codes)} species reported in {COUNTRY} in the last {WINDOW} days", flush=True)

    species = {}                                   # code -> {(i, j): [locations, min age]}
    hotspot_hits = collections.Counter()           # (cell, locId) -> records, public hotspots only
    hotspot_names = {}
    done = 0
    for code in codes:
        if time.monotonic() > deadline:
            print(f"time budget reached: {len(codes) - done} species skipped", flush=True)
            break
        try:
            obs = api.get(f"/data/obs/{COUNTRY}/recent/{code}?back={WINDOW}")
        except RuntimeError as e:
            print(f"warning: {code}: {e}", file=sys.stderr, flush=True)
            continue
        done += 1
        cells = species.setdefault(code, {})
        seen_locs = set()
        for o in obs:
            if "lat" not in o or "lng" not in o or o.get("locId") in seen_locs:
                continue
            seen_locs.add(o.get("locId"))
            cell = (math.floor(o["lat"] / CELL), math.floor(o["lng"] / CELL))
            try:
                age = (today - dt.date.fromisoformat(o["obsDt"][:10])).days
            except (KeyError, ValueError):
                continue
            entry = cells.setdefault(cell, [0, age])
            entry[0] += 1
            entry[1] = min(entry[1], age)
            if o.get("locationPrivate") is False and o.get("locId"):
                hotspot_hits[(cell, o["locId"])] += 1
                hotspot_names[o["locId"]] = o.get("locName") or ""

    labels = {}
    for (cell, loc), n in hotspot_hits.most_common():
        labels.setdefault(cell, [hotspot_names[loc], loc])

    write_json(os.path.join(args.out, "recent", "grid.json"), {
        "updated": today.isoformat(), "window": WINDOW, "cell": CELL,
        "regions": [{"code": c, "name": r["name"], "bounds": r["bounds"]} for c, r in sorted(regions.items())],
        "cells": {f"{i},{j}": v for (i, j), v in labels.items()},
        "species": {c: [[i, j, n, age] for (i, j), (n, age) in sorted(cells.items())] for c, cells in species.items()},
        "terms": TERMS,
    })
    entries = sum(len(c) for c in species.values())
    print(f"{done}/{len(codes)} species, {entries} species-cell entries, {len(labels)} labelled cells, "
          f"{api.calls} API calls, final pause {PAUSE:.1f}s", flush=True)
    if done < len(codes) // 2:
        sys.exit("too few species fetched")


if __name__ == "__main__":
    main()
