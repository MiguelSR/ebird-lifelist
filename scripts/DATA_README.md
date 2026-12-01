# Recent sightings data (derived)

Generated daily by `.github/workflows/recent.yml` on the `main` branch; this branch is replaced on
every run.

`recent/grid.json`: Spain split into 0.1° × 0.1° cells (~11 × 9 km). For each eBird species code
reported in Spain in the last `window` days (before `updated`), the cells where it was reported, with
the number of distinct locations and the days since the latest report. Cells are labelled with their
most-reported public eBird hotspot. No coordinates, observers, counts or checklists are included, and
personal locations only contribute to the counts. `regions` lists the provinces with their bounding
boxes.

`recent/seasonal.json`: for each province, eBird species code and calendar month, on how many of the
covered days of the last 2 years the species was reported in the province (`covered` gives the days
covered per province and month). No observation details are included.

Derived from eBird data (https://ebird.org), Cornell Lab of Ornithology. Subject to the
[eBird Data Access Terms of Use](https://www.birds.cornell.edu/home/ebird-data-access-terms-of-use/):
non-commercial use only; these terms apply to any further use of this data.
