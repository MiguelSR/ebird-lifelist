#!/usr/bin/env python3
"""Build derived "recently seen" files per region from the eBird API.

For every subnational2 region (province/county) of the configured countries,
it asks eBird which species were reported on each of the last WINDOW days
(`/data/obs/{region}/historic/{y}/{m}/{d}`, one record per species and day) and
publishes only a derived summary: for each species, on how many of those days
it was reported in the region. No observation details (places, counts,
observers, checklists) are published.

Runs in GitHub Actions with the owner's key in the EBIRD_API_KEY secret. The
key is only sent in the `x-ebirdapitoken` header to the eBird API and never
printed or written anywhere.

Usage:
  EBIRD_API_KEY=... python3 scripts/fetch_recent.py --state state --out out [--countries ES]
  (--api-base / --taxonomy-url point it to test/fake_ebird.py for local tests)

State (per-day species lists, kept in the Actions cache, not published):
  state/<region>.json = {"days": {"2026-11-30": ["sposta1", ...], ...}}
Output (published on the `data` branch):
  out/recent/index.json, out/recent/<region>.json, and out/recent/all.json
  ({regions: [{code, name, bounds, daysCovered}], species: {code: [[region index, days], ...]}})
"""
import argparse
import csv
import datetime as dt
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.ebird.org/v2"
TAXONOMY_URL = "https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv"
WINDOW = 30          # days summarised
REFRESH = 3          # most recent days re-fetched every run (late submissions)
PAUSE = 0.25         # seconds between API calls, to be gentle with eBird
BUDGET = 45 * 60     # seconds; after that, publish what we have (next run continues)
TERMS = ("Derived from eBird data (ebird.org), Cornell Lab of Ornithology. Subject to the eBird Data "
         "Access Terms of Use: https://www.birds.cornell.edu/home/ebird-data-access-terms-of-use/ "
         "- non-commercial use only.")


def fetch(req, what, timeout=60, attempts=5):
    """GET with retries: the eBird API is sometimes slow or answers 502/503."""
    for attempt in range(attempts):
        time.sleep(PAUSE if attempt == 0 else 15 * attempt)
        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            retry = e.code in (429, 500, 502, 503, 504)
            reason = f"HTTP {e.code}"
        except (urllib.error.URLError, OSError) as e:  # timeouts, resets
            retry, reason = True, f"{type(e).__name__} {getattr(e, 'reason', e)}"
        print(f"retry {what}: {reason} after {time.monotonic() - started:.0f}s", file=sys.stderr, flush=True)
        if not retry or attempt == attempts - 1:
            raise RuntimeError(f"{reason} for {what}")


class Client:
    def __init__(self, base, key):
        self.base, self.key, self.calls = base.rstrip("/"), key, 0

    def get(self, path, params=None):
        url = self.base + path
        if params:
            url += "?" + "&".join(f"{k}={v}" for k, v in params.items())
        self.calls += 1
        req = urllib.request.Request(url, headers={"x-ebirdapitoken": self.key, "User-Agent": "ebird-lifelist"})
        return json.loads(fetch(req, path))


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
    ap.add_argument("--countries", default=os.environ.get("RECENT_COUNTRIES", "ES"))
    ap.add_argument("--state", default="state")
    ap.add_argument("--out", default="out")
    ap.add_argument("--api-base", default=API)
    ap.add_argument("--taxonomy-url", default=TAXONOMY_URL)
    ap.add_argument("--today", help="YYYY-MM-DD, for tests")
    ap.add_argument("--budget", type=int, default=BUDGET, help="seconds before stopping new fetches")
    args = ap.parse_args()

    deadline = time.monotonic() + args.budget
    key = os.environ.get("EBIRD_API_KEY")
    if not key:
        sys.exit("EBIRD_API_KEY is not set")
    api = Client(args.api_base, key)
    to_species = load_taxonomy(args.taxonomy_url)
    print(f"taxonomy: {len(to_species)} codes", flush=True)

    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(dt.timezone.utc).date()
    # Today is still being filled in, so the window is the WINDOW days before today.
    window = [today - dt.timedelta(days=i) for i in range(1, WINDOW + 1)]
    refresh = set(window[:REFRESH])

    regions = read_json(os.path.join(args.state, "regions.json"), {})
    index, failures, skipped = [], 0, 0
    combined = {}  # species code -> [[region index, days seen], ...]
    for country in [c.strip() for c in args.countries.split(",") if c.strip()]:
        for reg in api.get(f"/ref/region/list/subnational2/{country}", {"fmt": "json"}):
            code = reg["code"]
            if code not in regions:  # names and bounds rarely change: cache them
                info = api.get(f"/ref/region/info/{code}")
                regions[code] = {"name": reg.get("name") or info.get("result") or code, "bounds": info.get("bounds")}
            meta = regions[code]

            state_path = os.path.join(args.state, f"{code}.json")
            days = read_json(state_path, {}).get("days", {})
            days = {d: v for d, v in days.items() if dt.date.fromisoformat(d) in window}
            for day in window:
                iso = day.isoformat()
                if iso in days and day not in refresh:
                    continue
                if time.monotonic() > deadline:
                    skipped += 1
                    continue
                try:
                    obs = api.get(f"/data/obs/{code}/historic/{day.year}/{day.month}/{day.day}",
                                  {"detail": "simple", "rank": "mrec"})
                except RuntimeError as e:
                    failures += 1
                    print(f"warning: {code} {iso}: {e}", file=sys.stderr)
                    continue
                days[iso] = sorted({to_species[o["speciesCode"]] for o in obs if o.get("speciesCode") in to_species})
            write_json(state_path, {"days": days})

            counts = {}
            for spp in days.values():
                for s in spp:
                    counts[s] = counts.get(s, 0) + 1
            write_json(os.path.join(args.out, "recent", f"{code}.json"), {
                "code": code, "name": meta["name"], "updated": today.isoformat(), "window": WINDOW,
                "daysCovered": len(days), "species": counts, "terms": TERMS,
            })
            for s_code, n in counts.items():
                combined.setdefault(s_code, []).append([len(index), n])
            index.append({"code": code, "name": meta["name"], "bounds": meta["bounds"], "daysCovered": len(days)})
            print(f"{code} {meta['name']}: {len(counts)} species in {len(days)} days", flush=True)

    write_json(os.path.join(args.state, "regions.json"), regions)
    write_json(os.path.join(args.out, "recent", "index.json"), {
        "updated": today.isoformat(), "window": WINDOW, "regions": index, "terms": TERMS,
    })
    # Everything in one file, so the app can rank species across all provinces.
    write_json(os.path.join(args.out, "recent", "all.json"), {
        "updated": today.isoformat(), "window": WINDOW, "regions": index, "species": combined, "terms": TERMS,
    })
    print(f"{len(index)} regions, {api.calls} API calls, {failures} failed days, "
          f"{skipped} days left for the next run (time budget)")
    if failures > len(index) * WINDOW // 2:
        sys.exit("too many failures")


if __name__ == "__main__":
    main()
