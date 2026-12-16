// Sisir68: invisible-format label identity. Before (measured):
// "Ibu<ZWSP> Sari" / "Ibu Sari<ZWJ>" / soft-hyphen / word-joiner
// variants render identical to "Ibu Sari" but hashed to different
// fingerprints and missed the duplicate check -- double-fund guard
// bypassed by an invisible character. After: identity drops Cf +
// variation selectors; display strips non-joiner invisibles only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint, batchFingerprintLegacy,
  canonicalBatchLabel } from "../web/batch.js";

test("invisible variants = same fingerprint as plain list", () => {
  const base = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM");
  const fp = batchFingerprint(base.rows, "XLM");
  for (const v of ["Ibu\u200b Sari, 50\nBudi, 25",
                   "Ibu Sari\u200d, 50\nBudi, 25",
                   "Ibu\u00ad Sari, 50\nBudi, 25",
                   "Ibu\u2060 Sari, 50\nBudi, 25",
                   "Ibu\ufeff Sari, 50\nBudi, 25",
                   "Ibu Sari\ufe0f, 50\nBudi, 25"]) {
    const r = parseBatchList(v, "XLM");
    assert.deepEqual(r.errors, [], JSON.stringify(v));
    assert.equal(batchFingerprint(r.rows, "XLM"), fp, JSON.stringify(v));
  }
  assert.equal(canonicalBatchLabel("Ibu\u200b Sari"), "ibu sari");
});

test("duplicate check catches invisible twin", () => {
  const r = parseBatchList("Ibu Sari, 50\nIbu\u200b Sari, 50", "XLM");
  assert.deepEqual(r.duplicates, ["Ibu Sari"]);
});

test("display strips non-joiner invisibles, keeps ZWJ (panel)", () => {
  assert.equal(parseBatchList("Ibu\u200b Sari, 50").rows[0].label, "Ibu Sari");
  assert.equal(parseBatchList("Ibu\u00adSari, 50").rows[0].label, "IbuSari");
  assert.equal(parseBatchList("A\u200dB, 50").rows[0].label, "A\u200dB");
});

test("control: distinct name/amount still differ; legacy fp unchanged", () => {
  const a = batchFingerprint(parseBatchList("Ibu Sari, 50", "XLM").rows, "XLM");
  assert.notEqual(batchFingerprint(parseBatchList("Ibu Sari, 51", "XLM").rows, "XLM"), a);
  assert.notEqual(batchFingerprint(parseBatchList("Ibu Sari2, 50", "XLM").rows, "XLM"), a);
  const rows = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM").rows;
  assert.equal(batchFingerprintLegacy(rows, "XLM"),
    batchFingerprintLegacy([{ label: "Ibu Sari", stroops: 500000000n },
      { label: "Budi", stroops: 250000000n }], "XLM"));
});
