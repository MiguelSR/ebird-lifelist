#!/usr/bin/env python3
"""Monthly frequency of each species per Spanish province, from the eBird API.

For every province and every day of the last YEARS years it asks eBird which
species were reported (`/data/obs/{province}/historic/{y}/{m}/{d}`, one record
per species and day) and publishes, per province, species and calendar month,
on how many of the covered days the species was reported. That is a seasonal
"how likely is it around here in December" signal; the daily grid
(fetch_grid.py) says where it is being seen right now.

The first fill-in is ~35,000 calls, so it is resumable: per-day species lists
live in the Actions cache (`--state`), each run works until its time budget and
the next run continues. Days of the current and next month are fetched first.
Afterwards each run only adds the new days (and re-checks the last 3 for late
submissions).

Runs in GitHub Actions with the owner's key from the EBIRD_API_KEY secret (sent
only in the `x-ebirdapitoken` header; never printed or written).

Usage:
  EBIRD_API_KEY=... python3 scripts/fetch_seasonal.py --state state --out out [--budget SECONDS]

Output: out/recent/seasonal-01.json … seasonal-12.json, one per calendar month (the app
only downloads the current one):
  {updated, years, month, regions: [code, ...],
   covered: [[days covered in that month, days covered in the whole period], ...per region],
   species: {code: [[region index, days reported in that month, days reported in the period], ...]}, terms}
"""
import argparse
import datetime as dt
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_grid as common  # noqa: E402  (shared HTTP client with adaptive pause, taxonomy)

YEARS = 2
REFRESH = 3
BUDGET = 4 * 3600


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", default="state")
    ap.add_argument("--out", default="out")
    ap.add_argument("--api-base", default=common.API)
    ap.add_argument("--taxonomy-url", default=common.TAXONOMY_URL)
    ap.add_argument("--today", help="YYYY-MM-DD, for tests")
    ap.add_argument("--budget", type=int, default=BUDGET)
    ap.add_argument("--years", type=int, default=YEARS)
    args = ap.parse_args()

    key = os.environ.get("EBIRD_API_KEY")
    if not key:
        sys.exit("EBIRD_API_KEY is not set")
    deadline = time.monotonic() + args.budget
    api = common.Client(args.api_base, key)
    to_species = common.load_taxonomy(args.taxonomy_url)
    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(dt.timezone.utc).date()

    codes = [r["code"] for r in api.get(f"/ref/region/list/subnational2/{common.COUNTRY}?fmt=json")]

    days = [today - dt.timedelta(days=i) for i in range(1, 365 * args.years + 1)]
    window = set(days)
    refresh = set(days[:REFRESH])
    soon = {today.month, today.month % 12 + 1}
    # Current and next month first (most useful now), then newest to oldest.
    order = sorted(days, key=lambda d: (d.month not in soon, -d.toordinal()))

    state_dir = os.path.join(args.state, "seasonal")
    state = {}
    for code in codes:
        st = read_json(os.path.join(state_dir, f"{code}.json"), {}).get("days", {})
        state[code] = {d: v for d, v in st.items() if dt.date.fromisoformat(d) in window}

    fetched = failures = 0
    stopped = False
    for day in order:
        iso = day.isoformat()
        for code in codes:
            if iso in state[code] and day not in refresh:
                continue
            if time.monotonic() > deadline:
                stopped = True
                break
            try:
                obs = api.get(f"/data/obs/{code}/historic/{day.year}/{day.month}/{day.day}?detail=simple&rank=mrec")
            except RuntimeError as e:
                failures += 1
                print(f"warning: {code} {iso}: {e}", file=sys.stderr, flush=True)
                continue
            state[code][iso] = sorted({to_species[o["speciesCode"]] for o in obs if o.get("speciesCode") in to_species})
            fetched += 1
            if fetched % 500 == 0:
                print(f"progress: {fetched} province-days fetched, now at {iso}", flush=True)
        if stopped:
            break

    os.makedirs(state_dir, exist_ok=True)
    for code in codes:
        common.write_json(os.path.join(state_dir, f"{code}.json"), {"days": state[code]})

    cov_month = [[0] * 12 for _ in codes]
    counts = {}  # (species, region index) -> [days per month 1..12]
    for idx, code in enumerate(codes):
        for iso, spp in state[code].items():
            m = int(iso[5:7]) - 1
            cov_month[idx][m] += 1
            for sp in spp:
                counts.setdefault((sp, idx), [0] * 12)[m] += 1
    for m in range(12):
        species = {}
        for (sp, idx), per_month in counts.items():
            if per_month[m]:
                species.setdefault(sp, []).append([idx, per_month[m], sum(per_month)])
        common.write_json(os.path.join(args.out, "recent", f"seasonal-{m + 1:02d}.json"), {
            "updated": today.isoformat(), "years": args.years, "month": m + 1, "regions": codes,
            "covered": [[cov_month[i][m], sum(cov_month[i])] for i in range(len(codes))],
            "species": {sp: sorted(v) for sp, v in species.items()},
            "terms": common.TERMS,
        })
    total = len(codes) * len(days)
    have = sum(len(v) for v in state.values())
    print(f"{fetched} province-days fetched this run, {failures} failed; coverage {have}/{total} "
          f"({100 * have / total:.1f}%); {api.calls} API calls, final pause {common.PAUSE:.1f}s", flush=True)


if __name__ == "__main__":
    main()
