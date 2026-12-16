// Sisir76: label-first space decimal comma. Before (measured):
// "Ibu Sari 50,5" label "Ibu Sari 50" amount 5 (10x misfund).
// Panel agy Carbon panel-sisir76 REJECTED reconstruction (CSV
// collision "Peserta 1,50" = label "Peserta 1" amount 50 would
// reconstruct to amount 1.50): hard error all space forms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList } from "../web/batch.js";

test("space decimal comma errors, never amount=fraction", () => {
  for (const s of ["Ibu Sari 50,5", "Ibu Sari 0,5", "Ibu Sari 50,500",
      "Ibu Sari 1.250,5", "Ibu Sari Rp50,5", "Ibu Sari Rp 50, 5",
      "Ibu Sari 1.250, 5", "Ibu Sari 50,5 XLM",
      "- Ibu Sari 50,5", "1. Ibu Sari 50,5", "Peserta 1,50", "Batch Juni 2026,5",
      "Kamar VIP 2,50", "1. Blok A 12,5", "Ibu Sari, 50,5"]) {
    const r = parseBatchList(s);
    assert.equal(r.rows.length, 0, s);
    assert.match(r.errors[0], /ambiguous decimal comma/, s);
  }
});
test("attached-digit and CSV/dash safe forms unchanged", () => {
  assert.equal(parseBatchList("user12,50").rows[0].amount, "50");
  assert.equal(parseBatchList("Blok A2,50").rows[0].label, "Blok A2");
  const p = parseBatchList("Peserta 1, 50").rows[0];
  assert.equal(p.label, "Peserta 1"); assert.equal(p.amount, "50");
  assert.equal(parseBatchList("Ibu Sari - 50,5").rows[0].amount, "50.5");
  assert.equal(parseBatchList("Ibu Sari, 50").rows[0].amount, "50");
  const b = parseBatchList("Blok A 12, 5").rows[0];
  assert.equal(b.label, "Blok A 12"); assert.equal(b.amount, "5");
  assert.equal(parseBatchList("Batch Juni 2026, 50.5").rows[0].amount, "50.5");
});
