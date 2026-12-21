import { METRICS, PRESETS, presetWeights, percentiles, rank } from "./rank.js";

{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const BY = Object.fromEntries(METRICS.map(m => [m.key, m]));
const GROUP = { value: "cost", built: "cost", pcrime: "safe", vcrime: "safe", schools: "school", highKm: "school",
  grad: "school", kids: "people", pop: "people", green: "green", lrtKm: "move", downtownKm: "move", walk: "move", transit: "move" };
const GROUPS = [["cost", "Cost"], ["safe", "Safety"], ["school", "Schools"], ["green", "Green"], ["move", "Getting around"], ["people", "People"]];
const SECTORS = ["Centre", "North", "Northeast", "East", "Southeast", "South", "West", "Northwest"];

const fmt = {
  money: v => v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000)}k`,
  rate: v => v < 100 ? v.toFixed(1) : Math.round(v).toLocaleString("en-CA"),
  int: v => Math.round(v).toLocaleString("en-CA"),
  km: v => `${v.toFixed(1)} km`,
  pct: v => `${Math.round(v)}%`,
  score: v => `${Math.round(v)}`,
  year: v => `${Math.round(v)}`,
};
const show = (m, v) => v == null ? "n/a" : fmt[m.fmt](v);

// ------------------------------------------------------------------ state
const DEFAULT = () => ({ preset: "balanced", w: presetWeights("balanced"), dir: {}, budget: 0, sectors: [],
  srg: "Any", minPop: 0, mode: "rank", anchor: null, colorBy: "score", sel: null, lrt: true, schools: false });
let S = DEFAULT();
const KEY = "community-finder-v1";
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {}
}
function restore(saved) {
  if (!saved || typeof saved !== "object") return;
  S = { ...DEFAULT(), ...saved, w: { ...presetWeights("balanced"), ...(saved.w || {}) } };
}

let rows = [], feats = [], pct = [], result = null, meta = {}, points = { lrt: [], schools: [] };
let map, layer, lrtLayer, schoolLayer, cityMedian = {};

// ------------------------------------------------------------------ colour
const css = n => getComputedStyle(document.body).getPropertyValue(n).trim();
function hex(h) { h = h.replace("#", ""); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); }
function ramp(t) {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches && document.documentElement.dataset.theme !== "light"
    || document.documentElement.dataset.theme === "dark";
  const stops = dark ? ["#2c2420", "#1f6f75", "#7fe0e6"] : ["#fbd2c6", "#3a9aa2", "#063f45"];
  const k = Math.max(0, Math.min(1, t)) * 2, i = Math.min(1, Math.floor(k)), f = k - i;
  const a = hex(stops[i]), b = hex(stops[i + 1]);
  return `rgb(${a.map((x, j) => Math.round(x + (b[j] - x) * f)).join(",")})`;
}

// ------------------------------------------------------------------ compute
function compute() {
  const filters = { budget: S.budget || 0, sectors: S.sectors, srg: S.srg, minPop: +S.minPop };
  pct = percentiles(rows, Object.fromEntries(METRICS.map(m => [m.key, S.dir[m.key] || m.better])));
  result = rank(rows, pct, S.w, filters, S.mode === "like" ? S.anchor : null);
  if (!S.sel || !rows.some(r => r.code === S.sel)) S.sel = result.kept[0]?.row.code ?? null;
}

// ------------------------------------------------------------------ header
function header() {
  const k = result.kept, top = k[0];
  const preset = S.mode === "like" && result.anchor ? null : PRESETS[S.preset];
  let h1, sub;
  if (!top) { h1 = "No community fits these filters"; sub = "Raise the budget or add a sector to see matches."; }
  else if (result.anchor) { h1 = `${top.row.name} is the closest match to ${result.anchor.name}`; sub = `Measured on ${result.used.length} things you weighted, among ${k.length} communities that fit your filters.`; }
  else { h1 = `${top.row.name} comes out on top${preset ? ` ${preset.phrase}` : " for your mix"}`; sub = `Then ${k.slice(1, 3).map(s => s.row.name).join(" and ")}. Scored on ${result.used.length} things you weighted, among ${k.length} communities that fit your filters.`; }
  $("finding").textContent = h1;
  $("sub").textContent = sub;
  const top10 = k.slice(0, 10).map(s => s.row.value).filter(v => v != null).sort((a, b) => a - b);
  const med = top10.length ? top10[Math.floor(top10.length / 2)] : null;
  const sel = result.all.find(s => s.row.code === S.sel);
  $("figs").innerHTML = [
    [`${k.length}`, `of ${rows.length} communities fit`],
    [med ? fmt.money(med) : "n/a", `median home value of your top 10 (city ${fmt.money(meta.cityMedianValue)})`],
    sel ? [sel.rank ? `#${sel.rank}` : "out", `${esc(sel.row.name)}${sel.rank ? "" : " is outside your filters"}`, "hot"] : null,
  ].filter(Boolean).map(([b, s, c]) => `<div class="fig ${c || ""}"><b>${esc(b)}</b><span>${s}</span></div>`).join("");
}

// ------------------------------------------------------------------ controls
function controls() {
  $("modeRank").setAttribute("aria-selected", S.mode === "rank");
  $("modeLike").setAttribute("aria-selected", S.mode === "like");
  $("likeBox").hidden = S.mode !== "like";
  const custom = !PRESETS[S.preset];
  $("presets").innerHTML = Object.entries(PRESETS).map(([k, p]) =>
    `<button data-p="${k}" aria-pressed="${S.preset === k}">${esc(p.label)}</button>`).join("") +
    (custom ? `<button aria-pressed="true" disabled>Your mix</button>` : "");
  for (const m of METRICS) {
    const d = S.dir[m.key] || m.better, w = S.w[m.key] || 0;
    const row = $(`w-${m.key}`).closest(".w"), btn = row.querySelector("button");
    row.classList.toggle("off", !w);
    row.querySelector("small").textContent = w ? `weight ${w}` : "ignored";
    if (+$(`w-${m.key}`).value !== w) $(`w-${m.key}`).value = w;
    btn.textContent = d === "low" ? "↓" : "↑";
    btn.title = d === "low" ? "Lower is better" : "Higher is better";
    btn.setAttribute("aria-label", `${m.label}: ${btn.title.toLowerCase()}`);
  }
  $("budget").value = S.budget || 2600000;
  $("budgetOut").textContent = S.budget ? fmt.money(S.budget) : "No limit";
  $("srg").value = S.srg;
  $("minPop").value = String(S.minPop);
  $("sectors").innerHTML = SECTORS.map(s => `<button data-s="${s}" aria-pressed="${S.sectors.includes(s)}">${s}</button>`).join("");
  $("anchor").value = result.anchor?.name ?? "";
  $("colorBy").value = S.colorBy;
  $("showLrt").checked = S.lrt;
  $("showSchools").checked = S.schools;
}

// ------------------------------------------------------------------ list
function stackBar(s) {
  const by = {};
  for (const [k, v] of Object.entries(s.parts)) by[GROUP[k]] = (by[GROUP[k]] || 0) + v;
  return `<div class="stack">${GROUPS.filter(([g]) => by[g]).map(([g, l]) =>
    `<i style="width:${by[g].toFixed(2)}%;background:var(--g-${g})" title="${l}"></i>`).join("")}</div>`;
}
function list() {
  const live = new Set(result.used.map(m => GROUP[m.key]));
  $("keys").innerHTML = GROUPS.filter(([g]) => live.has(g)).map(([g, l]) => `<span><i style="background:var(--g-${g})"></i>${l}</span>`).join("");
  $("listTitle").textContent = result.anchor ? `Most like ${result.anchor.name}` : "Top communities";
  const top = result.kept.slice(0, 40);
  const sel = result.kept.find(s => s.row.code === S.sel);
  if (sel && !top.includes(sel)) top.push(sel);
  $("list").innerHTML = top.map(s => `<li data-c="${esc(s.row.code)}" class="${s.row.code === S.sel ? "on" : ""}" tabindex="0">
    <span class="r">${s.rank}</span>
    <span class="n">${esc(s.row.name)}<small>${esc(s.row.sector)} · ${show(BY.value, s.row.value)} · ${meta.crime?.source === "cps" ? `${show(BY.pcrime, s.row.pcrime)} property crimes per 1,000` : `${show(BY.pcrime, s.row.pcrime)} property crimes per 100k`}</small></span>
    <span class="s">${Math.round(s.score)}</span>${stackBar(s)}</li>`).join("");
}

// ------------------------------------------------------------------ map
function colourOf(s) {
  if (!s.ok && s.row.code !== result.anchor?.code) return css("--empty");
  if (S.colorBy === "score") {
    const k = result.kept, hi = k[0]?.score ?? 100, lo = k[k.length - 1]?.score ?? 0;
    return ramp(hi > lo ? (s.score - lo) / (hi - lo) : 1);
  }
  const p = pct[s.i][S.colorBy];
  return p == null ? css("--empty") : ramp(p / 100);
}
function styleFor(f) {
  const s = result.all[f.properties._i];
  const on = f.properties.code === S.sel, anchor = f.properties.code === result.anchor?.code;
  return { fillColor: colourOf(s), fillOpacity: s.ok || anchor ? 0.88 : 0.55, color: on || anchor ? css("--claret") : css("--bg"),
    weight: on || anchor ? 3 : 0.8, opacity: 1 };
}
function initMap() {
  map = L.map("map", { zoomSnap: 0.25, scrollWheelZoom: true, attributionControl: true }).setView([51.03, -114.07], 10.5);
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  L.tileLayer(`https://{s}.basemaps.cartocdn.com/${dark ? "dark" : "light"}_all/{z}/{x}/{y}{r}.png`, {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: "abcd", maxZoom: 18, opacity: 0.7,
  }).addTo(map);
  layer = L.geoJSON({ type: "FeatureCollection", features: feats }, {
    style: styleFor,
    onEachFeature: (f, l) => {
      l.bindTooltip(() => {
        const s = result.all[f.properties._i];
        const v = S.colorBy === "score" ? "" : `<br>${esc(BY[S.colorBy].label)}: ${show(BY[S.colorBy], s.row[S.colorBy])}`;
        return `<b>${esc(s.row.name)}</b><br>${s.ok ? `#${s.rank} · score ${Math.round(s.score)}` : "outside your filters"}${v}`;
      }, { sticky: true });
      l.on("click", () => select(f.properties.code, false));
    },
  }).addTo(map);
  map.fitBounds(layer.getBounds(), { padding: [8, 8] });
  lrtLayer = L.layerGroup(points.lrt.map(([n, x, y]) => L.circleMarker([y, x], { radius: 4, color: css("--ink"), weight: 1.5, fillColor: css("--bg"), fillOpacity: 1 })
    .bindTooltip(esc(n))));
  schoolLayer = L.layerGroup(points.schools.map(([x, y, f]) => L.circleMarker([y, x], { radius: 2.5, stroke: false, fillColor: css("--claret"), fillOpacity: 0.8 })
    .bindTooltip([f & 1 && "Elementary", f & 2 && "Junior high", f & 4 && "High school"].filter(Boolean).join(", "))));
}
function paintMap() {
  layer.setStyle(styleFor);
  layer.eachLayer(l => { if (l.feature.properties.code === S.sel) l.bringToFront(); });
  S.lrt ? lrtLayer.addTo(map) : lrtLayer.remove();
  S.schools ? schoolLayer.addTo(map) : schoolLayer.remove();
  const label = S.colorBy === "score" ? (result.anchor ? "Less alike" : "Lower score") : `Worse ${BY[S.colorBy].label.toLowerCase()}`;
  const high = S.colorBy === "score" ? (result.anchor ? "More alike" : "Higher score") : "Better";
  $("ramp").innerHTML = `<span>${esc(label)}</span><i style="background:linear-gradient(90deg,${ramp(0)},${ramp(.5)},${ramp(1)})"></i><span>${high}</span>`;
}

// ------------------------------------------------------------------ detail strips
function strips() {
  const s = result.all.find(x => x.row.code === S.sel);
  if (!s) { $("dName").textContent = "Pick a community"; $("strips").innerHTML = ""; $("dFigs").innerHTML = ""; return; }
  const r = s.row;
  $("dName").textContent = r.name;
  const trend = r.crimeChange == null ? "" : ` · crime ${r.crimeChange > 0 ? "up" : r.crimeChange < 0 ? "down" : "flat"}${r.crimeChange ? " " + Math.abs(r.crimeChange) + "%" : ""} on the year before`;
  $("dMeta").textContent = `${r.sector} · ${r.srg} · built mostly ${r.structure.toLowerCase()} · ${fmt.int(r.pop)} residents · nearest CTrain ${r.lrtName}${trend}`;
  $("dFigs").innerHTML = [
    [s.rank ? `#${s.rank}` : "out", s.rank ? `of ${result.kept.length} for you` : "outside your filters"],
    [`${Math.round(s.score)}`, result.anchor ? `likeness to ${esc(result.anchor.name)}` : "score out of 100"],
    [show(BY.value, r.value), `median detached home, ${r.homes ? fmt.int(r.homes) + " homes" : "few detached homes"}`],
  ].map(([b, t], i) => `<div class="fig ${i ? "" : "hot"}"><b>${esc(b)}</b><span>${t}</span></div>`).join("");

  const order = [...METRICS].sort((a, b) => (S.w[b.key] || 0) - (S.w[a.key] || 0));
  $("strips").innerHTML = order.map(m => {
    const p = pct[s.i][m.key];
    const word = p == null ? "" : p >= 75 ? "better than most" : p >= 50 ? "better than half" : p >= 25 ? "below the middle" : "among the weakest";
    return `<div class="strip ${S.w[m.key] ? "" : "off"}"><div class="t" title="${esc(m.note)}">${esc(m.label)}<b>${show(m, r[m.key])}</b><small>${word}</small></div>
      <svg data-m="${m.key}" role="img" aria-label="${esc(m.label)} for ${esc(r.name)} compared with every community"></svg></div>`;
  }).join("");
  drawStrips();
}
function drawStrips() {
  const s = result.all.find(x => x.row.code === S.sel);
  if (!s) return;
  for (const svg of document.querySelectorAll("#strips svg")) {
    const k = svg.dataset.m, m = BY[k], W = svg.clientWidth || 300, H = 34, pad = 8;
    const dir = S.dir[k] || m.better;
    const vals = rows.map(r => r[k]).filter(v => v != null);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const x = v => { const t = hi > lo ? (v - lo) / (hi - lo) : .5; return pad + (dir === "low" ? 1 - t : t) * (W - 2 * pad); };
    const dots = result.all.filter(o => o.row[k] != null && o !== s).map(o =>
      `<circle cx="${x(o.row[k]).toFixed(1)}" cy="${(H / 2 + ((o.i * 7919) % 11) - 5).toFixed(1)}" r="2.6" fill="${o.ok ? "var(--teal)" : "var(--rule)"}" opacity="${o.ok ? .55 : .9}"/>`).join("");
    const med = cityMedian[k];
    const me = s.row[k] != null ? `<circle cx="${x(s.row[k]).toFixed(1)}" cy="${H / 2}" r="7" fill="var(--claret)" stroke="var(--panel)" stroke-width="2"/>` : "";
    svg.innerHTML = `${med != null ? `<line x1="${x(med)}" x2="${x(med)}" y1="2" y2="${H - 2}" stroke="var(--ink)" stroke-width="1.5"/>` : ""}${dots}${me}`;
  }
}

// ------------------------------------------------------------------ scatter + sector bars
function scatter() {
  const svg = $("scatter"), W = svg.clientWidth || 600, H = 380, L0 = 56, B = 34, T = 10, R = 12;
  const pts = result.all.filter(s => s.row.value != null && s.row.code !== result.anchor?.code);
  if (!pts.length) { svg.innerHTML = ""; return; }
  const vx = pts.map(s => s.row.value), lx = Math.log(Math.min(...vx)), hx = Math.log(Math.max(...vx));
  const ys = pts.map(s => s.score), ly = Math.floor(Math.min(...ys) / 10) * 10, hy = Math.ceil(Math.max(...ys) / 10) * 10;
  const X = v => L0 + (Math.log(v) - lx) / (hx - lx) * (W - L0 - R);
  const Y = v => T + (1 - (v - ly) / (hy - ly || 1)) * (H - T - B);
  const ticksX = [500e3, 750e3, 1e6, 1.5e6, 2e6, 2.5e6].filter(v => Math.log(v) >= lx && Math.log(v) <= hx);
  const ticksY = []; for (let v = ly; v <= hy; v += 10) ticksY.push(v);
  const grid = ticksY.map(v => `<line x1="${L0}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--rule)"/><text x="${L0 - 8}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join("")
    + ticksX.map(v => `<text x="${X(v)}" y="${H - 12}" text-anchor="middle">${fmt.money(v)}</text>`).join("")
    + `<text x="${L0}" y="${H}" text-anchor="start">Median detached home value (log scale)</text>`;
  const dots = pts.sort((a, b) => (a.ok - b.ok) || (b.rank ?? 999) - (a.rank ?? 999)).map(s => {
    const on = s.row.code === S.sel, top = s.ok && s.rank <= 10;
    return `<circle data-c="${esc(s.row.code)}" cx="${X(s.row.value).toFixed(1)}" cy="${Y(s.score).toFixed(1)}" r="${on ? 7 : top ? 5 : 3.5}"
      fill="${on ? "var(--claret)" : s.ok ? "var(--teal)" : "var(--rule)"}" opacity="${s.ok || on ? .9 : .8}" stroke="${on ? "var(--panel)" : "none"}" stroke-width="2" style="cursor:pointer"><title>${esc(s.row.name)}: ${fmt.money(s.row.value)}, score ${Math.round(s.score)}</title></circle>`;
  }).join("");
  const labelled = result.kept.slice(0, 3).concat(result.all.filter(s => s.row.code === S.sel && s.row.value != null));
  const seen = new Set();
  const labels = labelled.filter(s => !seen.has(s.row.code) && seen.add(s.row.code)).map(s => {
    const x = X(s.row.value), left = x > W - 160;
    return `<text class="lab" x="${x + (left ? -10 : 10)}" y="${Y(s.score) - 8}" text-anchor="${left ? "end" : "start"}">${esc(s.row.name)}</text>`;
  }).join("");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = grid + dots + labels;
}
function sectorBars() {
  const by = {};
  for (const s of result.kept) { const b = by[s.row.sector] ||= { n: 0, best: null }; b.n++; if (!b.best) b.best = s; }
  const max = Math.max(1, ...Object.values(by).map(b => b.n));
  $("sectorBars").innerHTML = SECTORS.filter(s => by[s]).sort((a, b) => by[b].n - by[a].n).map(s =>
    `<div class="bar"><span>${s}</span><div class="track"><i style="width:${by[s].n / max * 100}%"></i></div><span>${by[s].n} · best #${by[s].best.rank}</span></div>`).join("")
    || `<p class="hint">Nothing fits yet.</p>`;
}

// ------------------------------------------------------------------ render + events
function render() {
  compute(); header(); controls(); list(); paintMap(); strips(); scatter(); sectorBars(); save();
  window.claude?.hot?.snapshot?.(() => S);
}
function select(code, fly) {
  S.sel = code;
  if (fly) layer.eachLayer(l => { if (l.feature.properties.code === code) map.flyToBounds(l.getBounds(), { maxZoom: 13, duration: .6 }); });
  render();
}
function byName(v) { const t = v.trim().toLowerCase(); return rows.find(r => r.name.toLowerCase() === t) || rows.find(r => r.name.toLowerCase().startsWith(t)); }

function wire() {
  $("weights").innerHTML = METRICS.map(m => `<div class="w"><label for="w-${m.key}" title="${esc(m.note)}">${esc(m.label)}<small></small></label>
    <input type="range" id="w-${m.key}" data-w="${m.key}" min="0" max="5" step="1" value="0">
    <button data-d="${m.key}"></button></div>`).join("");
  $("colorBy").innerHTML = `<option value="score">Your score</option>` + METRICS.map(m => `<option value="${m.key}">${esc(m.label)}</option>`).join("");
  $("names").innerHTML = rows.map(r => r.name).sort().map(n => `<option value="${esc(n)}">`).join("");
  $("modeRank").onclick = () => { S.mode = "rank"; render(); };
  $("modeLike").onclick = () => { S.mode = "like"; if (!S.anchor) S.anchor = S.sel; render(); };
  $("anchor").onchange = e => { const r = byName(e.target.value); if (r) { S.anchor = r.code; S.sel = null; render(); } };
  $("find").onchange = e => { const r = byName(e.target.value); if (r) { e.target.value = ""; select(r.code, true); } };
  $("presets").onclick = e => { const p = e.target.closest("[data-p]")?.dataset.p; if (p) { S.preset = p; S.w = presetWeights(p); S.dir = {}; render(); } };
  $("weights").oninput = e => { const k = e.target.dataset.w; if (k) { S.w[k] = +e.target.value; S.preset = "custom"; render(); } };
  $("weights").onclick = e => { const k = e.target.closest("[data-d]")?.dataset.d; if (k) { S.dir[k] = (S.dir[k] || BY[k].better) === "low" ? "high" : "low"; S.preset = "custom"; render(); } };
  $("budget").oninput = e => { const v = +e.target.value; S.budget = v >= 2600000 ? 0 : v; render(); };
  $("srg").onchange = e => { S.srg = e.target.value; render(); };
  $("minPop").onchange = e => { S.minPop = +e.target.value; render(); };
  $("sectors").onclick = e => { const s = e.target.closest("[data-s]")?.dataset.s; if (s) { S.sectors = S.sectors.includes(s) ? S.sectors.filter(x => x !== s) : [...S.sectors, s]; render(); } };
  $("colorBy").onchange = e => { S.colorBy = e.target.value; render(); };
  $("showLrt").onchange = e => { S.lrt = e.target.checked; render(); };
  $("showSchools").onchange = e => { S.schools = e.target.checked; render(); };
  $("reset").onclick = () => { S = DEFAULT(); render(); map.fitBounds(layer.getBounds()); };
  const pick = e => { const c = e.target.closest("[data-c]")?.dataset.c; if (c) select(c, true); };
  $("list").onclick = pick;
  $("list").onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } };
  $("scatter").onclick = pick;
  const ro = new ResizeObserver(() => { drawStrips(); scatter(); });
  ro.observe($("strips")); ro.observe($("scatter"));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

async function start(hotData) {
  try {
    const [fc, m, p] = await Promise.all([getJSON("data/communities.json"), getJSON("data/meta.json"), getJSON("data/points.json")]);
    feats = fc.features; meta = m; points = p;
    feats.forEach((f, i) => { f.properties._i = i; });
    rows = feats.map(f => f.properties);
  } catch (err) {
    $("finding").textContent = "The community data didn't load";
    $("sub").textContent = "Serve this folder over http (for example: python -m http.server) and reload.";
    console.error(err);
    return;
  }
  if (meta.crime?.source === "cps") {
    const [a, b] = meta.crime.period, mon = s => new Date(+s.slice(0, 4), +s.slice(5) - 1, 1).toLocaleString("en-CA", { month: "short", year: "numeric" });
    BY.pcrime.note = `Break-ins and thefts per 1,000 residents, ${mon(a)} to ${mon(b)}, Calgary Police`;
    BY.vcrime.note = `Assaults, robberies and other violence per 1,000 residents, ${mon(a)} to ${mon(b)}, Calgary Police`;
    $("dataNote").textContent = `All figures come from the City of Calgary open data portal, except crime, which comes from the Calgary Police Service's community crime data for ${mon(a)} to ${mon(b)}. The police round counts of 1 to 5 to 2. Walk, transit, green space and graduation figures come from the Calgary Equity Index, which reports them for 113 service areas, so neighbouring communities share those values.`;
  }
  for (const m of METRICS) {
    const v = rows.map(r => r[m.key]).filter(x => x != null).sort((a, b) => a - b);
    cityMedian[m.key] = v.length ? v[Math.floor(v.length / 2)] : null;
  }
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY)); } catch {}
  restore(hotData && Object.keys(hotData).length ? hotData : saved);
  $("sources").innerHTML = (meta.sources || []).map(s =>
    `<li><a href="${esc(s.url || "https://data.calgary.ca/d/" + s.id)}" target="_blank" rel="noopener">${esc(s.name)}</a>: ${esc(s.use)}</li>`).join("")
    + `<li>Data snapshot built ${esc(meta.built)}.</li>`;
  wire();
  compute();
  initMap();
  render();
}

window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
}
