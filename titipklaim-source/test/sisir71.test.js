// Sisir71: amount-first column order. Before (measured): header
// "Jumlah,Nama" skipped but data "50, Ibu Sari" errored every row
// (50 read as label, name as ambiguous amount). After: unambiguous
// swap, echoed, same rows/fingerprint as normal order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";

test("amount-first sheet = same rows/fingerprint, order echoed", () => {
  const r = parseBatchList("Jumlah,Nama\n50,Ibu Sari\n25,Budi", "XLM");
  assert.deepEqual(r.errors, []);
  assert.equal(r.headerSkipped, 1);
  assert.deepEqual(r.rows.map((x) => [x.label, x.amount]),
    [["Ibu Sari", "50"], ["Budi", "25"]]);
  assert.equal(r.ignoredColumns.length, 2);
  assert.ok(r.ignoredColumns[0].includes("amount-first"));
  const plain = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM");
  assert.equal(batchFingerprint(r.rows, "XLM"),
    batchFingerprint(plain.rows, "XLM"));
});

test("amount-first with ticker/tab/index forms", () => {
  const t = parseBatchList("50 XLM\tIbu Sari", "XLM");
  assert.deepEqual(t.errors, []); assert.equal(t.rows[0].amount, "50");
  const idx = parseBatchList("1, 50, Ibu Sari", "XLM");
  // index strip needs name-shaped 2nd cell; 50 is not, so no guess
  assert.equal(idx.rows.length, 0); assert.equal(idx.errors.length, 1);
});

test("no false swap: numeric label, two amounts, normal order", () => {
  const num = parseBatchList("50, 60", "XLM"); // label 50, amount 60 stays
  assert.deepEqual(num.errors, []);
  assert.deepEqual([num.rows[0].label, num.rows[0].amount], ["50", "60"]);
  assert.equal(num.ignoredColumns.length, 0);
  const normal = parseBatchList("Ibu Sari, 50", "XLM");
  assert.equal(normal.ignoredColumns.length, 0);
  const code = parseBatchList("007, James Bond", "XLM");
  assert.equal(code.rows.length, 0); // leading-zero code never swaps
  assert.equal(code.errors.length, 1);
  const words = parseBatchList("50, lima puluh", "XLM");
  assert.deepEqual(words.errors, []); // name-shaped, swapped, echoed
  assert.equal(words.rows[0].label, "lima puluh");
});

test("mixed order rows in one paste both land, each echoed", () => {
  const r = parseBatchList("Ibu Sari, 50\n25, Budi", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => x.label), ["Ibu Sari", "Budi"]);
  assert.equal(r.ignoredColumns.length, 1);
});
