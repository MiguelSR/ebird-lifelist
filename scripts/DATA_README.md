# Recent sightings data (derived)

Generated daily by `.github/workflows/recent.yml` on the `main` branch; this branch is replaced on
every run.

`recent/<region>.json`: for each eBird species code, on how many of the last `window` days (before
`updated`) the species was reported in that province, according to the eBird API. `recent/index.json`
lists the regions with their bounding boxes. No observation details are included.

Derived from eBird data (https://ebird.org), Cornell Lab of Ornithology. Subject to the
[eBird Data Access Terms of Use](https://www.birds.cornell.edu/home/ebird-data-access-terms-of-use/):
non-commercial use only; these terms apply to any further use of this data.
