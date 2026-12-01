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
  - Protocol: bookmarklet opens the app (`#from-ebird`) synchronously, app pings
    `{type:'ebird-lifelist:ready'}` to `window.opener` every 500 ms, bookmarklet replies
    `{type:'ebird-lifelist:csv', csv}` with `targetOrigin` = app origin and checks `e.origin` +
    `e.source`. App accepts only `https://ebird.org` (plus localhost origins when itself on localhost)
    and only from `window.opener`.
  - `bookmarklet.js` holds the readable source; the page builds the `javascript:` URL from it with its
    own URL baked in (`location.origin + location.pathname`).
- **Fallbacks**: upload the life list CSV, or `MyEBirdData.csv` (first record per species computed;
  approximate, no exotic status).
- **Spanish names**: `api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&locale=es` works without key and
  with CORS `*` (as of 2026-12-01). Fetched on demand (~2.7 MB), only the needed names cached in
  localStorage; falls back to English. If it ever requires a key, leave it in English — don't ship a key.
- **Browser extension** considered for later (Firefox free; Chrome store $5; Safari $99/yr — owner
  prefers to avoid paid options).

## Files

- `index.html`, `style.css`, `app.js` — the app (CSV parsing, rendering, storage, postMessage receiver).
- `bookmarklet.js` — bookmarklet source + `EbirdBookmarklet.build(appUrl, ebirdOrigin?)`.
- `test/fake_ebird.py`, `test/fake-ebird.html`, `test/sample-lifelist.csv` — local fake ebird.org to
  test the bookmarklet end to end (`.claude/launch.json` starts app on :8000 and fake eBird on :8001).
  The in-app browser pane doesn't open popups; test the bookmarklet in a real/headless Chrome.

## Life list CSV format

`Row #,Taxon Order,Category,Common Name,Scientific Name,Count,Location,S/P,Date,LocID,SubID,Exotic,Countable`
— one row per species (first record), newest first; `Date` like `25 Nov 2026` (English month);
`Count` may be empty; `Exotic` N/P/X; `S/P` like `ES-AN`; English common names.
