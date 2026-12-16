// Sisir72: amount-first + extra columns, header-bound order, WA
// dash/colon form. Before (measured): "50, Ibu Sari, THR 2026"
// errored; "50, Ibu Sari, 081234567890" funded the PHONE as the
// amount; "No,Jumlah,Nama / 1,50,Ibu Sari" errored although the
// header declares the order; "1. Ibu Sari - 50" errored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";

test("amount-first + note/phone: sole money wins, echoed", () => {
  for (const src of ["50, Ibu Sari, THR 2026",
      "50, 081234567890, Ibu Sari", "50, Ibu Sari, 081234567890"]) {
    const r = parseBatchList(src, "XLM");
    assert.deepEqual(r.errors, [], src);
    assert.deepEqual(r.rows.map((x) => [x.label, x.amount]),
      [["Ibu Sari", "50"]], src);
    assert.ok(r.ignoredColumns.some((x) => x.includes("amount-first")));
  }
  const a = parseBatchList("50, Ibu Sari, THR\n25, Budi, THR", "XLM");
  const b = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM");
  assert.equal(batchFingerprint(a.rows, "XLM"),
    batchFingerprint(b.rows, "XLM"));
});

test("header binds column order (index/amount/note/phone)", () => {
  const r = parseBatchList(
    "No,Jumlah,Nama\n1,50,Ibu Sari\n2,25,Budi", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => [x.label, x.amount]),
    [["Ibu Sari", "50"], ["Budi", "25"]]);
  const n = parseBatchList(
    "Jumlah,Nama,Catatan\n50,Ibu Sari,THR", "XLM");
  assert.deepEqual(n.rows.map((x) => [x.label, x.amount]),
    [["Ibu Sari", "50"]]);
  assert.ok(n.ignoredColumns.some((x) => x.includes('note column "THR"')));
});

test("index+amount-first headerless only on strict 1..N sequence", () => {
  const seq = parseBatchList("1, 50, Ibu Sari\n2, 25, Budi", "XLM");
  assert.deepEqual(seq.errors, []);
  assert.deepEqual(seq.rows.map((x) => x.amount), ["50", "25"]);
  const single = parseBatchList("1, 50, Ibu Sari", "XLM");
  assert.equal(single.rows.length, 0); assert.equal(single.errors.length, 1);
  const bothSeq = parseBatchList("1, 2, Ibu Sari\n2, 3, Budi", "XLM");
  assert.equal(bothSeq.rows.length, 0); // which column is the index?
});

test("no false swap: two money cells, leading-zero code", () => {
  const idx = parseBatchList("50, Ibu Sari, 60", "XLM");
  assert.deepEqual([idx.rows[0].label, idx.rows[0].amount],
    ["Ibu Sari", "60"]); // index reading kept, never guessed
  const code = parseBatchList("007, Ibu Sari, THR", "XLM");
  assert.equal(code.rows.length, 0); assert.equal(code.errors.length, 1);
  const two = parseBatchList("50, 60, Ibu Sari", "XLM");
  assert.equal(two.rows.length, 0);
});

test("WhatsApp dash/colon recap, hyphenated name intact", () => {
  const r = parseBatchList("1. Ibu Sari - 50\n2. Pak Budi - 75", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => [x.label, x.amount]),
    [["Ibu Sari", "50"], ["Pak Budi", "75"]]);
  const h = parseBatchList("Siti Nur-Aini - 50 XLM", "XLM");
  assert.deepEqual([h.rows[0].label, h.rows[0].amount],
    ["Siti Nur-Aini", "50"]);
  const c = parseBatchList("Ibu Sari: 50", "XLM");
  assert.equal(c.rows[0].amount, "50");
  for (const bad of ["Ibu Sari-50", "Ibu Sari - 50 - 2026"]) {
    const x = parseBatchList(bad, "XLM");
    assert.equal(x.rows.length, 0, bad);
    assert.equal(x.errors.length, 1, bad);
  }
});
