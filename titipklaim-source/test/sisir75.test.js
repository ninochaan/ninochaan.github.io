// Sisir75: amount-first decimal comma separator variants. Before
// (measured): "50,5 - Ibu Sari"/"50,5: Ibu Sari"/en-dash/em-dash/
// pipe/paren silently amount 50 (sisir74 regex only \s+letter).
// Panel Carbon High+Medium panel-sisir75: narrow [-:] whitelist
// rejected, general amount-first decimal-comma rule (incl.
// 1.250,5 and Rp prefix), hard error, no reconstruction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList } from "../web/batch.js";

test("separator variants error, never misfund 50", () => {
  for (const s of ["50,5 - Ibu Sari", "50,5: Ibu Sari",
      "50,5 \u2013 Ibu Sari", "50,5 \u2014 Ibu Sari",
      "50,5 | Ibu Sari", "50,5 (Ibu Sari)", "50,5-Ibu Sari",
      "1.250,5 - Ibu Sari", "Rp 50,5 - Ibu Sari"]) {
    const r = parseBatchList(s);
    assert.equal(r.rows.length, 0, s);
    assert.match(r.errors[0], /amount-first decimal comma/, s);
  }
});
test("safe forms unchanged", () => {
  assert.equal(parseBatchList("Ibu Sari - 50,5").rows[0].amount, "50.5");
  assert.equal(parseBatchList("50,5; Ibu Sari").rows[0].amount, "50.5");
  assert.equal(parseBatchList("50, Ibu Sari").rows[0].amount, "50");
  assert.equal(parseBatchList("50,Ibu Sari").rows[0].amount, "50");
  const d = parseBatchList("50, 12-Des").rows[0];
  assert.equal(d.amount, "50"); assert.equal(d.label, "12-Des");
});
