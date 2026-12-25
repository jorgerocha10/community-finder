# Calgary community finder

A web app that ranks every residential community in Calgary on what matters to you. Move the sliders for home value, crime, schools, green space, CTrain access and commute distance, set a budget and the sectors you'd consider, and the map, the ranked list and the charts update as you go.

The first version of this project (2023, now in [`legacy/`](legacy/)) helped pick the neighbourhood for a house. This is a rewrite of the same idea with fresh data, a map of the real community boundaries and a ranking you can see working.

## What it does

- **Choropleth map** of all 204 residential communities with population, coloured by your score or by any single measure. CTrain stations and schools can be shown on top.
- **Ranked list** with a stacked bar per community showing where its score comes from (cost, safety, schools, green space, getting around, people).
- **Two ranking modes.** *Rank by what matters* scores each community from 0 to 100. *Find places like…* takes a community you already like and finds the ones closest to it on the same weights. That second mode is the old Euclidean "closest match" idea, rebuilt.
- **Presets** (young family, train commuter, urban walker, best value, quiet and green) as starting points, then every weight and its direction can be changed.
- **Filters** for home value, sector, established or developing areas and minimum population.
- **Community profile** with a strip chart per measure placing the community among all others, with the city median marked.
- **Score against home value** scatter, to spot communities that give a lot for the money, and a count of matches by sector.

## Run it

It's a static site with no build step. Serve the folder over http, because the page loads its data with `fetch`:

```bash
python -m http.server 8000
# then open http://localhost:8000
```

To publish it, turn on GitHub Pages for this repository (Settings, Pages, deploy from a branch, root folder).

## Refresh the data

The pipeline uses only the Python standard library and needs no API token.

```bash
python pipeline/build_data.py fetch   # download fresh extracts from data.calgary.ca into pipeline/raw/
python pipeline/build_data.py build   # turn pipeline/raw/ into data/*.json
python pipeline/build_data.py cps     # download the police crime workbook and sum it by community
python pipeline/build_data.py         # all of the above
```

The police publish crime by community as an Excel workbook on calgarypolice.ca, and its file name changes each quarter. When a newer one is posted, pass its address with `--cps-url`, or download it yourself and pass `--cps-file path/to/file.xlsx`. The script reads the workbook with the standard library, keeps the latest 12 months and the 12 before them, and writes a small summary to `pipeline/raw/cps_crime.json`. If that summary is missing, the build falls back to the Equity Index crime rates.

Each extract is one SoQL query that aggregates and simplifies on the server (median assessed value per community, simplified polygons and so on), so a full refresh is seven small requests. The build step joins everything to the community boundaries, works out each community's centre, assigns service-area values by point in polygon, and measures distances to schools, CTrain stations and City Hall.

Run the ranking tests with:

```bash
node --test
```

## How the score works

1. Every measure is turned into a percentile across all communities, flipped where lower is better, so 100 is always the best end.
2. Your weights (0 to 5) set how much each measure counts. The score is the weighted average percentile.
3. A community with no value for a measure gets the middle (50) for that measure, so it's neither rewarded nor punished.
4. In *Find places like…*, the score is 100 minus the weighted distance between the two communities' percentiles.

Percentiles keep one very large value (for example a $2.6M median in a few inner-city communities) from squashing everyone else, which was a weakness of the min-max scaling in the old version.

## Data

All data comes from the [City of Calgary open data portal](https://data.calgary.ca).

| Measure | Dataset | Notes |
| --- | --- | --- |
| Boundaries, sector, era | [Community District Boundaries](https://data.calgary.ca/d/surr-xmvs) (`surr-xmvs`) | Residential communities only |
| Home value, year built | [Current Year Property Assessments (Parcel)](https://data.calgary.ca/d/4bsw-nn7w) (`4bsw-nn7w`) | Median of single detached homes (R110), 2026 roll. Needs 10+ homes |
| Population, kids under 15 | [2021 Federal Census Population by Community](https://data.calgary.ca/d/f9wk-wej9) (`f9wk-wej9`) | Communities under 100 residents are left out |
| Property and violent crime | [Calgary Police Service Community Safety Data](https://www.calgarypolice.ca/transparency-and-accountability/community-safety-dashboard---monthly-snapshot.html) | Latest 12 months per 1,000 residents (2021 census population). Property is break and enters and thefts of and from vehicles; violent is non-domestic assaults, robberies and other non-domestic violence. The police round counts of 1 to 5 to 2. Communities with few residents but busy shops or institutions (Eagle Ridge, Pine Creek) get very high rates, which is why the score uses percentiles |
| Walk and transit scores, green space, graduation rate | [Calgary Equity Index](https://data.calgary.ca/d/xeek-u7v8) (`xeek-u7v8`) | Reported for 113 community service areas, so neighbouring communities share a value. Scores are 2021 |
| Schools nearby, nearest high school | [School Locations](https://data.calgary.ca/d/fd9t-tdn2) (`fd9t-tdn2`) | K-12 only, straight-line distance from the community centre |
| Nearest CTrain | [LRT Stations](https://data.calgary.ca/d/2axz-xm4q) (`2axz-xm4q`) | Current stations, straight-line distance |

### What changed since the 2023 version

- **Crime by community (`78gh-n26t`) is no longer public.** The portal now asks for a login. The Calgary Police Service publishes the same kind of community counts as a workbook on its own site, and the pipeline now reads that directly.
- **The old property assessment dataset (`6zp6-pxei`) is gone** from the catalogue. It's replaced by Current Year Property Assessments (`4bsw-nn7w`), and the median now uses single detached homes only so communities compare like for like.
- **The 2019 civic census was the last one**, so population comes from the 2021 federal census by community.
- **The ranking bug is fixed.** The old `commRanking.py` reversed the scaled crime and value columns (`.values[:, ::-1]`), so crime was compared against value and the other way round.
- **No API token or third-party packages** are needed any more. The old `creds.py` is kept in `legacy/` only for reference.

## Project layout

```
index.html              the app
assets/css/app.css      styles (light and dark)
assets/js/rank.js       percentiles, scoring and filters (no DOM, tested in Node)
assets/js/app.js        map (Leaflet), list, charts and controls
data/                   snapshot the app reads, built by the pipeline
pipeline/build_data.py  fetch and build
pipeline/raw/           raw extracts from the portal
tests/                  node --test
legacy/                 the 2023 Python scripts
```

Map tiles are © OpenStreetMap contributors © CARTO. Contains information licensed under the Open Government Licence – City of Calgary.
