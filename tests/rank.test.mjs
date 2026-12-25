// Run with: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { METRICS, percentiles, presetWeights, rank } from "../assets/js/rank.js";

const rows = JSON.parse(fs.readFileSync(new URL("../data/communities.json", import.meta.url)))
  .features.map(f => f.properties);

test("percentiles put the better end at 100", () => {
  const p = percentiles([{ value: 1 }, { value: 2 }, { value: 3 }]);
  assert.deepEqual(p.map(x => x.value), [100, 50, 0]); // value: lower is better
});

test("ties share a percentile and missing stays null", () => {
  const p = percentiles([{ walk: 5 }, { walk: 5 }, { walk: null }]);
  assert.equal(p[0].walk, p[1].walk);
  assert.equal(p[2].walk, null);
});

test("every community gets a score between 0 and 100", () => {
  const r = rank(rows, percentiles(rows), presetWeights("balanced"), {});
  assert.equal(r.kept.length, rows.length);
  for (const s of r.kept) assert.ok(s.score >= 0 && s.score <= 100);
  assert.deepEqual(r.kept.map(s => s.rank).slice(0, 3), [1, 2, 3]);
});

test("budget, sector and population filters hold", () => {
  const r = rank(rows, percentiles(rows), presetWeights("family"),
    { budget: 700000, sectors: ["South"], minPop: 3000 });
  assert.ok(r.kept.length > 0);
  for (const s of r.kept) {
    assert.ok(s.row.value == null || s.row.value <= 700000);
    assert.equal(s.row.sector, "South");
    assert.ok(s.row.pop >= 3000);
  }
});

test("closest match leaves out the anchor and scores it as identical to itself", () => {
  const a = rows[0].code;
  const r = rank(rows, percentiles(rows), presetWeights("balanced"), {}, a);
  assert.ok(!r.kept.some(s => s.row.code === a));
  assert.equal(r.all.find(s => s.row.code === a).score, 100);
});

test("weights only count metrics that exist", () => {
  const keys = new Set(METRICS.map(m => m.key));
  for (const k of Object.keys(presetWeights("train"))) assert.ok(keys.has(k));
});
