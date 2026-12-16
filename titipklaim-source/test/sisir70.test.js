// Sisir70: spreadsheet-column paste. Before (measured): "No\tNama\t
// Jumlah" copy errored every line, unit header / trailing comma /
// note column / phone column all refused. After: exactly-one-money
// -cell rule, ignored columns echoed, header first-line only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";

test("spreadsheet copy: index column + header = same rows/fingerprint", () => {
  const sheet = parseBatchList(
    "No\tNama\tJumlah\n1\tIbu Sari\t50\n2\tBudi\t25", "XLM");
  assert.deepEqual(sheet.errors, []);
  assert.equal(sheet.headerSkipped, 1);
  assert.deepEqual(sheet.rows.map((r) => [r.label, r.amount]),
    [["Ibu Sari", "50"], ["Budi", "25"]]);
  assert.equal(sheet.ignoredColumns.length, 2);
  const plain = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM");
  assert.equal(batchFingerprint(sheet.rows, "XLM"),
    batchFingerprint(plain.rows, "XLM")); // resume guard sees one batch
});

test("unit header + trailing comma accepted, header surfaced", () => {
  const r = parseBatchList(
    "Nama Penerima, Jumlah (XLM)\nIbu Sari, 50,\nBudi, 25,", "XLM");
  assert.deepEqual(r.errors, []);
  assert.equal(r.headerSkipped, 1);
  assert.equal(r.rows.length, 2);
  const en = parseBatchList("Recipient Name, Amount (XLM)\nIbu Sari, 50", "XLM");
  assert.deepEqual(en.errors, []);
  assert.equal(en.rows.length, 1);
});

test("note/phone columns ignored and echoed; two amounts refuse", () => {
  const note = parseBatchList("Ibu Sari, 50, THR 2026\nBudi, 25, untuk Citra", "XLM");
  assert.deepEqual(note.errors, []);
  assert.equal(note.rows.length, 2);
  assert.ok(note.ignoredColumns.some((x) => x.includes("untuk Citra")));
  const phone = parseBatchList("Ibu Sari, 081234567890, 50", "XLM");
  assert.deepEqual(phone.errors, []);
  assert.equal(phone.rows[0].amount, "50"); // never the phone as amount
  assert.ok(phone.ignoredColumns[0].includes("phone"));
  assert.ok(!phone.ignoredColumns[0].includes("0812")); // counted, not echoed
  const two = parseBatchList("Ibu Sari, 50, 60", "XLM");
  assert.equal(two.rows.length, 0);
  assert.ok(two.errors[0].includes("two amounts"));
});

test("index+note 4-column sheet row; interior empty still refuses", () => {
  const r = parseBatchList("1, Ibu Sari, 50, THR\n2, Budi, 25, THR", "XLM");
  assert.deepEqual(r.errors, []);
  assert.equal(r.rows.length, 2);
  const hole = parseBatchList("Ibu Sari, , 50", "XLM");
  assert.equal(hole.rows.length, 0);
  assert.ok(hole.errors[0].includes("empty column"));
});

test("header false-positives: data named Jumlah/Nama stays data", () => {
  const r = parseBatchList("Jumlah, 50\nNama, 25", "XLM");
  assert.deepEqual(r.errors, []);
  assert.equal(r.headerSkipped, 0);
  assert.equal(r.rows.length, 2);
  // mid-stream header-shaped line errors visibly, never silently dropped
  const mid = parseBatchList("Ibu Sari, 50\nNama, Jumlah\nBudi, 25", "XLM");
  assert.equal(mid.rows.length, 2);
  assert.equal(mid.errors.length, 1);
  assert.equal(mid.headerSkipped, 0);
});
