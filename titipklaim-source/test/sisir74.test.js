// Sisir74: amount-first decimal comma space form. Before (measured):
// "50,5 Ibu Sari" => amount 50, label "5 Ibu Sari" (silent misfund +
// wrong-person label). Panel agy Carbon (High) panel-sisir74: hard
// error, no reconstruction (label-digit collision "50,2 Karung").
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList } from "../web/batch.js";

test("amount-first decimal comma space form errors, never misfunds", () => {
  for (const s of ["50,5 Ibu Sari", "50,25 Ibu Sari", "0,5 Budi",
      "50,2 Karung", "50,2026 Iuran"]) {
    const r = parseBatchList(s);
    assert.equal(r.rows.length, 0, s);
    assert.match(r.errors[0], /amount-first decimal comma/, s);
  }
});
test("safe forms unchanged", () => {
  assert.equal(parseBatchList("50,5; Ibu Sari").rows[0].amount, "50.5");
  assert.equal(parseBatchList("50.5, Ibu Sari").rows[0].amount, "50.5");
  assert.equal(parseBatchList("50, Ibu Sari").rows[0].amount, "50");
  assert.equal(parseBatchList("Ibu Sari: 50,5").rows[0].amount, "50.5");
});
