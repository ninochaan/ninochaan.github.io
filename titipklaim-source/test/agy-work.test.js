// Agy-work 16 Dec 2026 leg01 (Gemini 4 Neon Low): amount-first
// 3-column paste had its amount eaten as a spreadsheet index.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList } from "../web/batch.js";

test("amount-first 3-col: amount not eaten as index, honest error", () => {
  const r = parseBatchList(
    "500\tGAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7\tJuara 1", "XLM");
  assert.equal(r.rows.length, 0);
  assert.equal(r.errors.length, 1);
  assert.ok(!r.errors[0].includes("ambiguous"), r.errors[0]);
  assert.ok(!r.ignoredColumns.some((c) => c.includes("index")));
});

test("real index column still stripped", () => {
  const r = parseBatchList("1, Ibu Sari, 50", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual([r.rows[0].label, r.rows[0].amount], ["Ibu Sari", "50"]);
});
