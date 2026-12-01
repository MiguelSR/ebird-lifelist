#!/usr/bin/env python3
"""One-off probe of eBird API endpoints for the grid design (run by hand in Actions).

Prints only aggregate numbers and field names — never coordinates, place names
or observers — because Actions logs of a public repo are public.
"""
import collections
import json
import os
import time
import urllib.request

API = "https://api.ebird.org/v2"
KEY = os.environ["EBIRD_API_KEY"]


def get(path):
    req = urllib.request.Request(API + path, headers={"x-ebirdapitoken": KEY, "User-Agent": "ebird-lifelist"})
    t = time.monotonic()
    with urllib.request.urlopen(req, timeout=120) as r:
        data = json.load(r)
    return data, time.monotonic() - t


def summarise(label, obs, secs):
    print(f"\n== {label}: {len(obs)} records in {secs:.1f}s")
    if not obs:
        return
    print("fields:", sorted({k for o in obs for k in o}))
    print("distinct locId:", len({o.get('locId') for o in obs}),
          "| distinct subId:", len({o.get('subId') for o in obs}),
          "| distinct speciesCode:", len({o.get('speciesCode') for o in obs}))
    print("locationPrivate:", dict(collections.Counter(o.get("locationPrivate") for o in obs)))
    per_loc = collections.Counter(o.get("locId") for o in obs)
    print("max records per locId:", max(per_loc.values()))
    days = sorted({(o.get("obsDt") or "")[:10] for o in obs})
    print("date range:", days[0], "->", days[-1], f"({len(days)} distinct days)")
    print("coords present:", sum(1 for o in obs if "lat" in o and "lng" in o), "of", len(obs))


def main():
    sp, secs = get("/data/obs/ES/recent?back=30")
    summarise("ES recent, all species (back=30)", sp, secs)
    for code in ["sposta1", "comcra", "boneag2"]:
        obs, secs = get(f"/data/obs/ES/recent/{code}?back=30")
        summarise(f"ES recent/{code} (back=30)", obs, secs)
    obs, secs = get("/data/obs/ES/recent/comcra?back=30&maxResults=10000")
    summarise("ES recent/comcra back=30 maxResults=10000", obs, secs)
    obs, secs = get("/data/obs/ES/recent/comcra?back=30&hotspot=true")
    summarise("ES recent/comcra back=30 hotspot=true", obs, secs)


if __name__ == "__main__":
    main()
