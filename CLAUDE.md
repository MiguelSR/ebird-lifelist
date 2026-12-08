# CLAUDE.md

Personal project: show a user's eBird / Cornell Lab life list (the list Merlin's "Save My Bird" syncs)
on a static page hosted on GitHub Pages (owner: GitHub user MiguelSR, site miguelsr.js.org).

## Conventions

- Talk to the owner in Spanish. Code, comments, docs and commit messages in English. UI text in Spanish.
- Plain HTML/CSS/JS, no build step, no dependencies, no backend. Must work as static files on GitHub Pages.
- No paid services.
- Never commit an eBird API key (they are personal, non-commercial, must not be shared) or anyone's
  real eBird data. Real exports go in `test/local/` (git-ignored).

## Decisions (and why)

- **No OAuth**: eBird/Cornell offer no OAuth or delegated access. eBird API 2.0 needs a personal key
  (`x-ebirdapitoken`) and only exposes public aggregate data (recent obs, hotspots, taxonomy,
  checklists by id) — no user life list.
- **Never ask for the Cornell password or scrape server-side.** Ruled out.
- **Bookmarklet** run by the user on ebird.org while logged in: fetches
  `/lifelist?r=world&time=life&fmt=csv` (same origin, cookies; 302 to secure.birds.cornell.edu login
  when logged out) and hands the CSV to the app via `postMessage`. ebird.org sends no CSP and no COOP
  header, so bookmarklets run and `window.opener` survives.
  - Protocol: bookmarklet opens the app (`#from-ebird`) synchronously, app pings `ready` to
    `window.opener` every 500 ms (v2 below), bookmarklet replies with `targetOrigin` = app origin and
    checks `e.origin` + `e.source`. App accepts only `https://ebird.org` (plus localhost origins when itself on localhost)
    and only from `window.opener`.
  - `bookmarklet.js` holds the readable source; the page builds the `javascript:` URL from it with its
    own URL baked in (`location.origin + location.pathname`).
- **Bookmarklet v2 = generic session fetch proxy**: app posts `{type:'ebird-lifelist:ready'|'ebird-lifelist:request', batch, paths}`;
  bookmarklet fetches allow-listed paths (`/lifelist?`, `/targets?`) and replies `{type:'ebird-lifelist:response', batch, results}`,
  keeps listening 30 min. New features should only need app changes. App still accepts v1 `{type:'ebird-lifelist:csv'}`.
- **Recommendations** ("Próximas especies"): from ebird.org/targets (session, HTML): `#targets-results`,
  `h3#native-and-naturalized` → its `section` → `li` with `[data-species-code]` and `.ResultsStats-stats[title="53,56501% frequency"]`;
  "Basado en N listas completas". `byr/eyr` are ignored (always all years); `bmo=12&emo=1` wraps. Score =
  f_now × (1 + 0.3·clamp(log2(f_now/f_year),0,2)) scaled 0–100; f_now = this+next month, f_year = whole year.
  Photos/text: Wikipedia REST summary by scientific name (es, then en). Granada province = `ES-AN-GD`.
- **Not available without an API key** (owner decided: no key, session only): recent observations near a point
  (`/ws2.0/...` → 403 even logged in); `/region/...` pages sit behind an anti-bot challenge — do not bypass it.
- **eBird terms** (read 2026-12-01): non-commercial websites OK; keys personal, never shared; no publishing eBird
  data "in original format" on a website (derived data only, same terms, attribution); encrypting doesn't change that.
  Hence no raw snapshot on Pages.
- **Recent sightings grid (Spain)**: daily GitHub Actions job (`.github/workflows/recent.yml`, `scripts/fetch_grid.py`,
  stdlib only) uses the owner's key from repo secret `EBIRD_API_KEY` server-side. `/data/obs/ES/recent?back=30`
  (species list, ~430) then `/data/obs/ES/recent/{sp}?back=30` per species (one record per location, with lat/lng,
  `locationPrivate`). Binned into 0.1° cells; publishes only per-cell {locations, days since latest} + label of the
  most-reported public hotspot, as `recent/grid.json` on the force-pushed `data` branch. Never publish coordinates or
  private locations (terms + privacy). eBird returns 429 around 1 call/s; PAUSE starts at 1.5 s and grows 1.5× per 429 (max 10 s).
  App: per species, best cell by ease (cell + 8 neighbours) × exp(-km/travelRadius); alternatives ≥ 20 km apart.
  Score = 0.6 × grid + 0.4 × season (season = best province by this month's frequency × closeness to its bbox centre).
  Owner chose all of Spain and not tying recommendations to eBird regions. Never run the job locally with the real key.
- **Seasonal frequency** (owner: 2 years, every day): `scripts/fetch_seasonal.py` + `.github/workflows/seasonal.yml`,
  historic endpoint per province-day, ~35k calls, resumable 3.5 h chunks every 6 h (state in Actions cache,
  current+next month first), then daily increments. Output `recent/seasonal-MM.json`, one per month (days reported
  per province × species in that month and in the whole period, plus days covered). Both workflows share concurrency group `ebird-api`; publish via
  `scripts/publish_data.sh`, which merges into the `data` branch.
- **"Por sitio"** (pref `targetsBy: 'species'|'place'`): ranks grid cells by Σ over needed species of
  locs/(locs+2) × recency, × (1 − 0.5·km/radius); radius is a hard limit (owner asked); picks ≥ 15 km apart;
  click a card for the species breakdown.
- **Grouped life list** ("Agrupar por tipo", pref `grouped`): Merlin species groups from keyless
  `/v2/ref/sppgroup/merlin?groupNameLocale=es_ES` (taxon-order ranges), owner wanted intuitive groups, not genus.
- **Fallbacks**: upload the life list CSV, or `MyEBirdData.csv` (first record per species computed;
  approximate, no exotic status).
- **Spanish names**: `api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&locale=es` works without key and
  with CORS `*` (as of 2026-12-01). Fetched on demand (~2.7 MB), only the needed names cached in
  localStorage; falls back to English. If it ever requires a key, leave it in English — don't ship a key.
- **Browser extension** considered for later (Firefox free; Chrome store $5; Safari $99/yr — owner
  prefers to avoid paid options).

## Files

- `index.html`, `style.css`, `app.js` — the app (CSV parsing, rendering, storage, postMessage receiver).
- `scripts/fetch_grid.py`, `scripts/fetch_seasonal.py`, `scripts/publish_data.sh`, `scripts/DATA_README.md`,
  `.github/workflows/{recent,seasonal}.yml` — daily grid job and seasonal backfill/increments.
- `bookmarklet.js` — bookmarklet source + `EbirdBookmarklet.build(appUrl, ebirdOrigin?)`.
- `test/fake_ebird.py`, `test/fake-ebird.html`, `test/sample-lifelist.csv` — local fake ebird.org (life list +
  synthetic Targets page; never commit real eBird pages) to test the bookmarklet end to end (`.claude/launch.json` starts app on :8000 and fake eBird on :8001).
  The in-app browser pane doesn't open popups; test the bookmarklet in a real/headless Chrome.

## Life list CSV format

`Row #,Taxon Order,Category,Common Name,Scientific Name,Count,Location,S/P,Date,LocID,SubID,Exotic,Countable`
— one row per species (first record), newest first; `Date` like `25 Nov 2026` (English month);
`Count` may be empty; `Exotic` N/P/X; `S/P` like `ES-AN`; English common names.
