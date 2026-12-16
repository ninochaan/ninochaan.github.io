import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList } from "../web/batch.js";
// agy ronde2 leg01 (Neon Low): baris ambigu wajib error eksplisit, bukan misfund diam
const cases = [
  "Budi Santoso - 50rb (kirim XLM aja)",
  "Siti Rahma, 100 + 25 (bonus juara)",
  // Fake seed-shaped string (invalid checksum, not a real key):
  // a batch line carrying one must error, never misfund.
  `Agus - ${"S" + "A".repeat(55)} - 75`,
  "Rina - 120 - GOLD1111111111111111111111111111111111111111111111111111 ganti GNEW2222222222222222222222222222222222222222222222222222",
  "Doni - 250 USDC (memo nyusul ya)",
];
for (const c of cases) test(`agy-r2 reject: ${c.slice(0,40)}`, () => {
  const r = parseBatchList(c);
  assert.equal(r.rows.length, 0);
  assert.ok(r.errors.length >= 1);
});
