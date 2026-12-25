#!/usr/bin/env python3
"""Build the data files the Community Finder web app reads.

Two stages, standard library only (no API token needed):

    python pipeline/build_data.py fetch      # pull fresh extracts from data.calgary.ca into pipeline/raw/
    python pipeline/build_data.py build      # turn pipeline/raw/ into data/*.json for the app
    python pipeline/build_data.py            # both

Every extract is a SoQL query against the City of Calgary open data portal
(Socrata). The queries aggregate and simplify on the server, so the whole
refresh is a handful of small requests.
"""
from __future__ import annotations

import json
import math
import re
import statistics
import sys
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "pipeline" / "raw"
OUT = ROOT / "data"
PORTAL = "https://data.calgary.ca/resource/"

# City Hall, used as "downtown" for commute distance.
DOWNTOWN = (-114.0581, 51.0453)

EQUITY_INDICATORS = {
    "PROPERTY CRIME RATE": "pcrime",
    "VIOLENT CRIME RATE": "vcrime",
    "WALK SCORE": "walk",
    "TRANSIT SCORE": "transit",
    "GREEN SPACE AREA": "green",
    "HIGH SCHOOL GRADUATION RATE": "grad",
}

# name -> (dataset id, SoQL params). Aliases keep the payloads small.
EXTRACTS = {
    # Community district boundaries, residential only, simplified on the server.
    "communities": ("surr-xmvs", {
        "$select": "comm_code as c,name as n,sector as s,srg as r,comm_structure as t,"
                   "simplify_preserve_topology(snap_to_grid(multipolygon,0.0005),0.0006) as g",
        "$where": "class='Residential'",
        "$order": "comm_code",
    }),
    # Current year property assessments (parcel). R110 = single detached residential.
    "assessments": ("4bsw-nn7w", {
        "$select": "comm_code as c,count(*) as n,median(assessed_value) as v,"
                   "median(year_of_construction) as y",
        "$where": "assessment_class='RE' and sub_property_use='R110' and assessed_value>0",
        "$group": "comm_code",
        "$order": "comm_code",
    }),
    # 2021 federal census population by community.
    "census": ("f9wk-wej9", {
        "$select": "community_code as c,total_pop_household as p,pop_age_0_to_14_percent as k",
        "$where": "total_pop_household>0",
        "$order": "community_code",
    }),
    # Calgary Equity Index: indicators by Community Service Area (CSA).
    "equity": ("xeek-u7v8", {
        "$select": "csa as c,indicator as i,round(value,3) as v",
        "$where": "indicator in(" + ",".join(f"'{k}'" for k in EQUITY_INDICATORS) + ")",
        "$order": "indicator,csa",
    }),
    # CSA polygons (every indicator row carries the same shape, so take one).
    "csa": ("xeek-u7v8", {
        "$select": "csa as c,simplify_preserve_topology(snap_to_grid(multipolygon,0.003),0.003) as g",
        "$where": "indicator='WALK SCORE'",
        "$order": "csa",
    }),
    # School locations (K-12 only).
    "schools": ("fd9t-tdn2", {
        "$select": "elem as e,junior_h as j,senior_h as s,snap_to_grid(point,0.0005) as p",
        "$where": "postsecond='N'",
        "$order": "elem,junior_h,senior_h",
    }),
    # CTrain stations.
    "lrt": ("2axz-xm4q", {
        "$select": "stationnam as n,status as s,route as r,snap_to_grid(the_geom,0.0005) as p",
        "$order": "stationnam",
    }),
}


# Calgary Police Service community crime and disorder workbook (monthly counts
# by community and category). Published on calgarypolice.ca, not the open data
# portal; the file name changes each quarter, so pass --cps-url or --cps-file
# when a newer one is posted.
CPS_URL = ("https://www.calgarypolice.ca/content/dam/police/documents/statistics/"
           "Community-Safety-Data-2020-Q3-2026.xlsx")
CPS_SHEET = "Community Crime"

# CPS categories -> the two measures the app ranks on.
def crime_group(category: str) -> str | None:
    c = category.lower()
    if any(k in c for k in ("assault", "violence", "robbery")):
        return "violent"
    if any(k in c for k in ("break", "theft", "vehicle")):
        return "property"
    return None


def read_xlsx_rows(path: Path, sheet: str):
    """Yield the rows of one worksheet as lists of strings, standard library only."""
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    with zipfile.ZipFile(path) as z:
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rid = next(e.get(f"{{{ns['r']}}}id") for e in wb.iterfind("m:sheets/m:sheet", ns) if e.get("name") == sheet)
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target = next(e.get("Target") for e in rels if e.get("Id") == rid).lstrip("/")
        target = target if target.startswith("xl/") else "xl/" + target
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).iterfind("m:si", ns):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t")))
        with z.open(target) as f:
            for _, el in ET.iterparse(f):
                if el.tag != f"{{{ns['m']}}}row":
                    continue
                cells = {}
                for c in el.iterfind("m:c", ns):
                    col = "".join(ch for ch in c.get("r", "") if ch.isalpha())
                    v = c.find("m:v", ns)
                    if c.get("t") == "s" and v is not None:
                        val = shared[int(v.text)]
                    elif c.get("t") == "inlineStr":
                        val = "".join(t.text or "" for t in c.iter(f"{{{ns['m']}}}t"))
                    else:
                        val = v.text if v is not None else ""
                    cells[col] = val
                el.clear()
                if cells:
                    width = max(col_index(k) for k in cells) + 1
                    yield [cells.get(col_letter(i), "") for i in range(width)]


def col_index(col: str) -> int:
    n = 0
    for ch in col:
        n = n * 26 + ord(ch) - 64
    return n - 1


def col_letter(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def summarize_cps(path: Path) -> dict:
    """Sum the workbook to one row per community and category for the latest
    12 months and the 12 months before, so the raw extract stays small."""
    rows = read_xlsx_rows(path, CPS_SHEET)
    head = [h.strip().lower() for h in next(rows)]
    ix = {k: head.index(k) for k in ("category", "community", "year", "month", "total crime")}
    monthly = defaultdict(float)
    months = set()
    for r in rows:
        try:
            ym = int(float(r[ix["year"]])) * 12 + int(float(r[ix["month"]])) - 1
            n = float(r[ix["total crime"]] or 0)
        except (ValueError, IndexError):
            continue
        months.add(ym)
        monthly[(r[ix["community"]].strip().upper(), r[ix["category"]].strip(), ym)] += n
    last = max(months)
    out = defaultdict(lambda: [0.0, 0.0])
    for (comm, cat, ym), n in monthly.items():
        if last - 12 < ym <= last:
            out[(comm, cat)][0] += n
        elif last - 24 < ym <= last - 12:
            out[(comm, cat)][1] += n
    label = lambda ym: f"{ym // 12}-{ym % 12 + 1:02d}"
    return {
        "source": CPS_URL,
        "period": [label(last - 11), label(last)],
        "prior": [label(last - 23), label(last - 12)],
        "rows": [{"c": c, "k": k, "n": round(a), "p": round(b)} for (c, k), (a, b) in sorted(out.items())],
    }


# --------------------------------------------------------------------------- fetch

def soda(dataset: str, params: dict, page: int = 1000) -> list[dict]:
    rows, offset = [], 0
    while True:
        q = dict(params, **{"$limit": str(page), "$offset": str(offset)})
        url = PORTAL + dataset + ".json?" + urllib.parse.urlencode(q)
        req = urllib.request.Request(url, headers={"Accept": "application/json",
                                                   "User-Agent": "community-finder-pipeline"})
        with urllib.request.urlopen(req, timeout=60) as r:
            batch = json.load(r)
        rows += batch
        if len(batch) < page:
            return rows
        offset += page


def fetch_cps(url: str = CPS_URL, file: str | None = None) -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    path = Path(file) if file else RAW / "cps.xlsx"
    if not file:
        req = urllib.request.Request(url, headers={"User-Agent": "community-finder-pipeline"})
        with urllib.request.urlopen(req, timeout=120) as r:
            path.write_bytes(r.read())
    summary = summarize_cps(path)
    summary["source"] = url if not file else f"{url} (read from a local copy)"
    if not file:
        path.unlink()
    (RAW / "cps_crime.json").write_text(json.dumps(summary, separators=(",", ":")))
    print(f"fetched cps          {len(summary['rows']):5d} rows, {summary['period'][0]} to {summary['period'][1]}")


def fetch() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    for name, (dataset, params) in EXTRACTS.items():
        rows = soda(dataset, params)
        (RAW / f"{name}.json").write_text(json.dumps(rows, separators=(",", ":")))
        print(f"fetched {name:12s} {dataset}  {len(rows):5d} rows")


# --------------------------------------------------------------------------- geometry

def ring_area_centroid(ring):
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        cross = x1 * y2 - x2 * y1
        a += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    if abs(a) < 1e-12:
        xs, ys = zip(*ring)
        return 0.0, (sum(xs) / len(xs), sum(ys) / len(ys))
    return a / 2, (cx / (3 * a), cy / (3 * a))


def point_in_ring(pt, ring):
    x, y = pt
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def point_in_multipolygon(pt, mp):
    for poly in mp:
        if point_in_ring(pt, poly[0]) and not any(point_in_ring(pt, h) for h in poly[1:]):
            return True
    return False


def interior_point(mp):
    """Centroid of the largest polygon, nudged inside when the shape is concave."""
    poly = max(mp, key=lambda p: abs(ring_area_centroid(p[0])[0]))
    _, c = ring_area_centroid(poly[0])
    if point_in_multipolygon(c, [poly]):
        return c
    xs, ys = zip(*poly[0])
    best, best_d = None, float("inf")
    for i in range(1, 30):
        for j in range(1, 30):
            p = (min(xs) + (max(xs) - min(xs)) * i / 30, min(ys) + (max(ys) - min(ys)) * j / 30)
            if point_in_multipolygon(p, [poly]):
                d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2
                if d < best_d:
                    best, best_d = p, d
    return best or c


def km(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def norm(name: str) -> str:
    """Community names differ slightly between the City and the police (punctuation, slashes)."""
    return re.sub(r"[^A-Z0-9]", "", name.upper().replace("&", "AND"))


def nice_name(raw: str) -> str:
    name = raw.title().replace("'S", "'s")
    return re.sub(r"\bMc([a-z])", lambda m: "Mc" + m.group(1).upper(), name)


def round_geom(mp, nd=4):
    return [[[[round(x, nd), round(y, nd)] for x, y in ring] for ring in poly] for poly in mp]


# --------------------------------------------------------------------------- build

def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def load(name):
    return json.loads((RAW / f"{name}.json").read_text())


def build() -> None:
    comms = load("communities")
    assess = {r["c"]: r for r in load("assessments") if "c" in r}
    census = {r["c"]: r for r in load("census") if "c" in r}

    equity: dict[str, dict[str, float]] = {}
    for r in load("equity"):
        equity.setdefault(str(int(float(r["c"]))), {})[EQUITY_INDICATORS[r["i"]]] = num(r["v"])
    csa = []
    for r in load("csa"):
        g = r["g"]["coordinates"] if r["g"]["type"] == "MultiPolygon" else [r["g"]["coordinates"]]
        csa.append((str(int(float(r["c"]))), g, interior_point(g)))

    schools = [(s["p"]["coordinates"], s["e"] == "Y", s["j"] == "Y", s["s"] == "Y")
               for s in load("schools") if s.get("p")]
    lrt = {}
    for s in load("lrt"):
        if s.get("p") and s.get("s", "Current") == "Current":
            lrt.setdefault(s["n"], s["p"]["coordinates"])

    # Police crime by community, when the CPS extract is present.
    cps = json.loads((RAW / "cps_crime.json").read_text()) if (RAW / "cps_crime.json").exists() else None
    police: dict[str, dict] = {}
    if cps:
        for r in cps["rows"]:
            g = crime_group(r["k"])
            if g:
                d = police.setdefault(norm(r["c"]), {"violent": 0, "property": 0, "violentPrev": 0, "propertyPrev": 0})
                d[g] += r["n"]
                d[g + "Prev"] += r["p"]
    matched = set()

    features = []
    for c in comms:
        code = c["c"]
        geom = c["g"]["coordinates"] if c["g"]["type"] == "MultiPolygon" else [c["g"]["coordinates"]]
        ctr = interior_point(geom)
        pop = num(census.get(code, {}).get("p"))
        if not pop or pop < 100:
            continue  # same spirit as the old RESIDENT_COUNT >= 50 filter

        # Equity Index values live on CSAs; take the CSA that holds the community centre.
        home = next((cid for cid, g, _ in csa if point_in_multipolygon(ctr, g)), None)
        if home is None:
            home = min(csa, key=lambda t: km(ctr, t[2]))[0]
        eq = equity.get(home, {})

        a = assess.get(code, {})
        n_det = num(a.get("n")) or 0
        elem = [p for p, e, _, _ in schools if e]
        high = [p for p, _, _, s in schools if s]
        pc = police.get(norm(c["n"]))
        if pc:
            matched.add(norm(c["n"]))
        props = {
            "code": code,
            "name": nice_name(c["n"]),
            "sector": c.get("s", "").title(),
            "structure": c.get("t", "").capitalize(),
            "srg": c.get("r", "").title(),
            "csa": int(home),
            "center": [round(ctr[0], 5), round(ctr[1], 5)],
            "pop": int(pop),
            "kids": num(census.get(code, {}).get("k")),
            "homes": int(n_det),
            "value": num(a.get("v")) if n_det >= 10 else None,
            "built": num(a.get("y")) if n_det >= 10 else None,
            "pcrime": round(pc["property"] / pop * 1000, 1) if pc else (None if cps else eq.get("pcrime")),
            "vcrime": round(pc["violent"] / pop * 1000, 1) if pc else (None if cps else eq.get("vcrime")),
            "crimeN": pc["property"] + pc["violent"] if pc else None,
            "crimeChange": (round(((pc["property"] + pc["violent"]) / (pc["propertyPrev"] + pc["violentPrev"]) - 1) * 100)
                            if pc and pc["propertyPrev"] + pc["violentPrev"] >= 20 else None),
            "walk": eq.get("walk"),
            "transit": eq.get("transit"),
            "green": round(eq["green"] * 100, 1) if eq.get("green") is not None else None,
            "grad": round(eq["grad"] * 100, 1) if eq.get("grad") is not None else None,
            "schools": sum(1 for p in elem if km(ctr, p) <= 1.5),
            "highKm": round(min(km(ctr, p) for p in high), 2),
            "lrtKm": round(min(km(ctr, p) for p in lrt.values()), 2),
            "lrtName": min(lrt, key=lambda n: km(ctr, lrt[n])),
            "downtownKm": round(km(ctr, DOWNTOWN), 2),
        }
        features.append({"type": "Feature", "id": code, "properties": props,
                         "geometry": {"type": "MultiPolygon", "coordinates": round_geom(geom)}})

    OUT.mkdir(exist_ok=True)
    (OUT / "communities.json").write_text(json.dumps(
        {"type": "FeatureCollection", "features": features}, separators=(",", ":")))
    (OUT / "points.json").write_text(json.dumps({
        "lrt": [[n, round(p[0], 4), round(p[1], 4)] for n, p in sorted(lrt.items())],
        "schools": [[round(p[0], 4), round(p[1], 4), int(e) + 2 * int(j) + 4 * int(s)]
                    for p, e, j, s in schools if e or j or s],
    }, separators=(",", ":")))

    vals = [f["properties"]["value"] for f in features if f["properties"]["value"]]
    if cps:
        missing = sorted(f["properties"]["name"] for f in features if f["properties"]["crimeN"] is None)
        print(f"police crime matched {len(features) - len(missing)} of {len(features)} communities; no match: {', '.join(missing) or 'none'}")
    meta = {
        "built": date.today().isoformat(),
        "crime": ({"source": "cps", "period": cps["period"], "prior": cps["prior"],
                   "categories": sorted({r["k"]: crime_group(r["k"]) for r in cps["rows"]}.items())}
                  if cps else {"source": "equity"}),
        "communities": len(features),
        "cityMedianValue": statistics.median(vals),
        "sources": [
            {"id": "surr-xmvs", "name": "Community District Boundaries", "use": "polygons, sector, era"},
            {"id": "4bsw-nn7w", "name": "Current Year Property Assessments (Parcel)",
             "use": "median assessed value and year built, single detached (R110)"},
            {"id": "f9wk-wej9", "name": "2021 Federal Census Population by Community",
             "use": "population, share aged 0-14"},
            {"id": "xeek-u7v8", "name": "Calgary Equity Index",
             "use": "crime rates (2020), walk and transit scores (2021), green space, graduation rate"},
            *([{"id": "cps", "name": "Calgary Police Service Community Safety Data", "url": cps["source"].split(" ")[0],
                 "use": f"crime by community, {cps['period'][0]} to {cps['period'][1]}"}] if cps else []),
            {"id": "fd9t-tdn2", "name": "School Locations", "use": "elementary and high schools nearby"},
            {"id": "2axz-xm4q", "name": "LRT Stations", "use": "distance to the nearest CTrain station"},
        ],
    }
    (OUT / "meta.json").write_text(json.dumps(meta, indent=2))
    print(f"built {len(features)} communities -> {OUT}")


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", nargs="?", default="all", choices=["all", "fetch", "cps", "build"])
    ap.add_argument("--cps-url", default=CPS_URL, help="newer police workbook URL, when one is posted")
    ap.add_argument("--cps-file", help="read the police workbook from a file you downloaded")
    a = ap.parse_args()
    if a.step in ("fetch", "all"):
        fetch()
    if a.step in ("fetch", "cps", "all"):
        fetch_cps(a.cps_url, a.cps_file)
    if a.step in ("build", "all"):
        build()
