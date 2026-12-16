// Sisir73: dash/colon form + Indonesian decimal comma. Before
// (measured): "Ibu Sari: 50,5" parsed label "Ibu Sari: 50" amount
// 5 -- silent 10x misfund (comma split first); semicolon form read
// 50.5 correctly. Panel agy Carbon (High) panel-sisir73: fraction
// exactly 3 digits is thousands-ambiguous, digit labels collide
// with CSV label+amount, thousand-dot/space/>7dp must error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";

test("decimal comma reconstructs, fingerprint == plain form", () => {
  for (const src of ["Ibu Sari: 50,5", "Ibu Sari - 50,5",
      "Ibu Sari = 50,5", "1. Ibu Sari: 50,5",
      "Siti Nur-Aini - 50,5 XLM"]) {
    const r = parseBatchList(src, "XLM");
    assert.deepEqual(r.errors, [], src);
    assert.equal(r.rows[0].amount, "50.5", src);
    assert.ok(!/\d/.test(r.rows[0].label), src);
    assert.ok(r.ignoredColumns.some((x) => x.includes("decimal-comma")));
  }
  const a = parseBatchList("Ibu Sari: 50,5\nBudi - 25,25", "XLM");
  const b = parseBatchList("Ibu Sari, 50.5\nBudi, 25.25", "XLM");
  assert.equal(batchFingerprint(a.rows, "XLM"),
    batchFingerprint(b.rows, "XLM"));
});

test("ambiguous decimal comma errors, never amount=fraction", () => {
  for (const bad of ["Ibu Sari: 50,500", "Ibu Sari: 1.000,5",
      "Shift 08:30,50 XLM", "Kamar: 12,150 USDC",
      "Ibu Sari: 50, 5", "Ibu Sari: 0,12345678"]) {
    const r = parseBatchList(bad, "XLM");
    assert.equal(r.rows.length, 0, bad);
    assert.equal(r.errors.length, 1, bad);
  }
});

test("plain forms unchanged", () => {
  for (const [src, amt] of [["Ibu Sari, 50", "50"],
      ["Ibu Sari;50,5", "50.5"], ["Ibu Sari: 50.5", "50.5"],
      ["Ibu Sari - 50", "50"]]) {
    const r = parseBatchList(src, "XLM");
    assert.deepEqual(r.errors, [], src);
    assert.deepEqual([r.rows[0].label, r.rows[0].amount],
      ["Ibu Sari", amt], src);
  }
});
