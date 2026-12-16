// Sisir77: homoglyph label identity (hole named sisir68). Before
// (measured): "Ibu Sari" vs "Ibu S\u0430ri" (Cyrillic а) render
// identical, duplicates=[], fingerprints b1626f846b29eeee8 vs
// bd80105fd4f5f27bd -- homoglyph twin double-funds past resume.
// Identity folds Cyrillic/Greek lookalikes to Latin; display kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint, canonicalBatchLabel }
  from "../web/batch.js";

test("homoglyph twin = same identity, duplicate caught, same fingerprint", () => {
  const latin = parseBatchList("Ibu Sari, 50\nBudi, 25");
  const twin = parseBatchList("Ibu S\u0430ri, 50\nBudi, 25");
  assert.equal(twin.rows[0].label, "Ibu S\u0430ri"); // display untouched
  assert.equal(canonicalBatchLabel("Ibu S\u0430ri"), "ibu sari");
  assert.equal(batchFingerprint(twin.rows), batchFingerprint(latin.rows));
  const both = parseBatchList("Ibu Sari, 50\nIbu S\u0430ri, 50");
  assert.equal(both.duplicates.length, 1);
  // Greek omicron + Cyrillic upper-case lookalikes fold too
  assert.equal(canonicalBatchLabel("B\u03BFdi"), "bodi");
  assert.equal(canonicalBatchLabel("\u0410hmad"), "ahmad");
});

test("genuine distinct labels stay distinct", () => {
  assert.notEqual(canonicalBatchLabel("Ibu Sari"),
    canonicalBatchLabel("Ibu Sariyah"));
  assert.notEqual(canonicalBatchLabel("\u0410nna"), // Cyrillic А + nna
    canonicalBatchLabel("Anna Maria"));
  const r = parseBatchList("Ibu Sari, 50\nIbu Sariyah, 50");
  assert.deepEqual(r.duplicates, []);
  assert.equal(r.rows.length, 2);
});

test("panel: case-invariance across scripts + combining marks", () => {
  const c = canonicalBatchLabel;
  assert.equal(c("МАМА"), c("Мама")); assert.equal(c("Мама"), c("мама"));
  assert.equal(c("ΝΙΚΟΣ"), c("Νικος")); assert.equal(c("Νικος"), c("νικος"));
  assert.equal(c("Ibu Sarі"), "ibu sari"); // Cyrillic і U+0456
  assert.equal(c("Cafе́"), c("Café")); // Cyrillic е + combining acute
  assert.equal(c("Eνa"), "eva"); // Greek nu visual v in mixed token
  assert.equal(c("НARI"), "hari"); // Cyrillic En
});
