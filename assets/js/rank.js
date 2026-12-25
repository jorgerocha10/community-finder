// Pure ranking logic: no DOM, so it runs in the browser and in Node tests.

export const METRICS = [
  { key: "value", label: "Home value", better: "low", w: 3, fmt: "money",
    note: "Median 2026 assessed value of single detached homes" },
  { key: "pcrime", label: "Property crime", better: "low", w: 2, fmt: "rate",
    note: "Per 100,000 residents, 2020, by city service area (Calgary Equity Index)" },
  { key: "vcrime", label: "Violent crime", better: "low", w: 2, fmt: "rate",
    note: "Per 100,000 residents, 2020, by city service area" },
  { key: "schools", label: "Elementary schools", better: "high", w: 2, fmt: "int",
    note: "Elementary schools within 1.5 km of the community centre" },
  { key: "highKm", label: "Nearest high school", better: "low", w: 1, fmt: "km",
    note: "Straight-line distance from the community centre" },
  { key: "grad", label: "Graduation rate", better: "high", w: 1, fmt: "pct",
    note: "High school graduation rate, 2020, by city service area" },
  { key: "green", label: "Green space", better: "high", w: 2, fmt: "pct",
    note: "Share of land that is parks and open space, by city service area" },
  { key: "lrtKm", label: "Nearest CTrain", better: "low", w: 1, fmt: "km",
    note: "Straight-line distance to the closest LRT station" },
  { key: "downtownKm", label: "Distance downtown", better: "low", w: 1, fmt: "km",
    note: "Straight-line distance to City Hall" },
  { key: "walk", label: "Walk score", better: "high", w: 1, fmt: "score",
    note: "0 to 100, 2021, by city service area" },
  { key: "transit", label: "Transit score", better: "high", w: 0, fmt: "score",
    note: "0 to 100, 2021, by city service area" },
  { key: "kids", label: "Kids under 15", better: "high", w: 1, fmt: "pct",
    note: "Share of residents aged 0 to 14, 2021 census" },
  { key: "built", label: "Newer homes", better: "high", w: 0, fmt: "year",
    note: "Median year single detached homes were built" },
  { key: "pop", label: "Population", better: "high", w: 0, fmt: "int",
    note: "Residents, 2021 census" },
];

export const PRESETS = {
  balanced: { label: "Balanced", phrase: "on balance", w: Object.fromEntries(METRICS.map(m => [m.key, m.w])) },
  family: { label: "Young family", phrase: "for a young family", w: { value: 3, pcrime: 2, vcrime: 3, schools: 4, highKm: 2, grad: 3, green: 3, kids: 3 } },
  train: { label: "Train commuter", phrase: "for a train commuter", w: { value: 2, lrtKm: 5, downtownKm: 3, transit: 3, vcrime: 2 } },
  urban: { label: "Urban walker", phrase: "for an urban walker", w: { walk: 5, transit: 3, downtownKm: 4, lrtKm: 2, vcrime: 1 } },
  value: { label: "Best value", phrase: "for value", w: { value: 5, built: 2, pcrime: 1, vcrime: 1, schools: 1 } },
  quiet: { label: "Quiet and green", phrase: "for quiet and green", w: { pcrime: 4, vcrime: 4, green: 5, value: 1 } },
};

export function presetWeights(name) {
  const p = PRESETS[name] || PRESETS.balanced;
  return Object.fromEntries(METRICS.map(m => [m.key, p.w[m.key] ?? 0]));
}

// Percentile (0..100) of every community on every metric, oriented so that
// 100 is always "better" for the chosen direction. Missing values stay null.
export function percentiles(rows, dirs) {
  const out = rows.map(() => ({}));
  for (const m of METRICS) {
    const dir = dirs?.[m.key] ?? m.better;
    const vals = rows.map((r, i) => [r[m.key], i]).filter(([v]) => v != null && !Number.isNaN(v));
    vals.sort((a, b) => a[0] - b[0]);
    const n = vals.length;
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && vals[j + 1][0] === vals[i][0]) j++;
      const p = n > 1 ? ((i + j) / 2) / (n - 1) * 100 : 50; // ties share their average rank
      for (let k = i; k <= j; k++) out[vals[k][1]][m.key] = dir === "low" ? 100 - p : p;
      i = j + 1;
    }
    rows.forEach((_, r) => { if (!(m.key in out[r])) out[r][m.key] = null; });
  }
  return out;
}

export function passes(r, f) {
  if (f.budget && r.value != null && r.value > f.budget) return false;
  if (f.budget && r.value == null && f.needHomes) return false;
  if (f.sectors?.length && !f.sectors.includes(r.sector)) return false;
  if (f.srg && f.srg !== "Any" && r.srg !== f.srg) return false;
  if (f.minPop && r.pop < f.minPop) return false;
  return true;
}

// Weighted mode: score is the weighted mean percentile. Missing values count as 50.
// Similar mode: score is 100 minus the weighted distance to an anchor community
// in percentile space (the old app's Euclidean "closest match", rebuilt).
export function rank(rows, pct, weights, filters, anchor = null) {
  const used = METRICS.filter(m => (weights[m.key] || 0) > 0);
  const total = used.reduce((s, m) => s + weights[m.key], 0) || 1;
  const a = anchor != null ? rows.findIndex(r => r.code === anchor) : -1;

  const scored = rows.map((r, i) => {
    const parts = {};
    let score;
    if (a >= 0) {
      let d2 = 0;
      for (const m of used) {
        const d = ((pct[i][m.key] ?? 50) - (pct[a][m.key] ?? 50)) / 100;
        d2 += weights[m.key] * d * d;
        parts[m.key] = weights[m.key] * (1 - Math.abs(d)) * 100 / total;
      }
      score = 100 * (1 - Math.sqrt(d2 / total));
    } else {
      score = 0;
      for (const m of used) {
        parts[m.key] = weights[m.key] * (pct[i][m.key] ?? 50) / total;
        score += parts[m.key];
      }
    }
    return { row: r, i, score, parts, ok: passes(r, filters) && i !== a };
  });

  const kept = scored.filter(s => s.ok).sort((x, y) => y.score - x.score);
  kept.forEach((s, k) => { s.rank = k + 1; });
  return { all: scored, kept, used, anchor: a >= 0 ? rows[a] : null };
}
