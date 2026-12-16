// Sisir69: batch row order is not identity. Before (measured): the
// same list sorted differently hashed bc1bd1bcc7f0a723e vs
// b1626f846b29eeee8, so a reordered retry missed resume and
// re-funded every envelope. After: fingerprint is a multiset,
// resume matches by row identity consumed once, agent idempotency
// keys are row-identity based, ordered/legacy plans still import.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint, batchFingerprintOrdered,
  batchFingerprintLegacy, matchBatchResume } from "../web/batch.js";
import { buildAgentPlan, importAgentPlan } from "../web/agent.js";

test("permuted list = same fingerprint; different multiset differs", () => {
  const a = parseBatchList("Ibu Sari, 50\nBudi, 25\nCitra, 10", "XLM").rows;
  const b = parseBatchList("Citra, 10\nIbu Sari, 50\nBudi, 25", "XLM").rows;
  assert.equal(batchFingerprint(a, "XLM"), batchFingerprint(b, "XLM"));
  assert.notEqual(batchFingerprintOrdered(a, "XLM"),
    batchFingerprintOrdered(b, "XLM")); // pre-69 hash really did differ
  const c = parseBatchList("Ibu Sari, 50\nBudi, 25\nCitra, 11", "XLM").rows;
  assert.notEqual(batchFingerprint(a, "XLM"), batchFingerprint(c, "XLM"));
  // duplicate identical rows count twice (multiset, panel)
  const d = parseBatchList("Ibu Sari, 50\nIbu Sari, 50", "XLM").rows;
  const e = parseBatchList("Ibu Sari, 50", "XLM").rows;
  assert.notEqual(batchFingerprint(d, "XLM"), batchFingerprint(e, "XLM"));
});

test("resume: reordered retry reuses funded rows, each consumed once", () => {
  const rows = parseBatchList("Budi, 25\nIbu Sari, 50", "XLM").rows;
  const fp = batchFingerprint(rows, "XLM");
  const sent = [
    { batch: fp, label: "Ibu Sari", amount: "50", asset: "XLM", id: 1 },
    { batch: fp, label: "Budi", amount: "25", asset: "XLM", id: 2 }];
  assert.deepEqual(matchBatchResume(rows, sent, "XLM").map((x) => x?.id),
    [2, 1]);
  // one funded duplicate of two identical rows: exactly one resumes
  const dup = parseBatchList("Ibu Sari, 50\nIbu Sari, 50", "XLM").rows;
  const one = [{ batch: batchFingerprint(dup, "XLM"), label: "Ibu Sari",
    amount: "50", asset: "XLM", id: 7 }];
  assert.deepEqual(matchBatchResume(dup, one, "XLM").map((x) => x?.id ?? null),
    [7, null]);
  // different asset never reuses
  assert.deepEqual(matchBatchResume(rows,
    sent.map((x) => ({ ...x, asset: "USDX" })), "XLM"), [null, null]);
});

test("resume: complete pre-69 batch retried reordered still found", () => {
  const orig = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM").rows;
  const oldFp = batchFingerprintOrdered(orig, "XLM");
  const sent = [
    { batch: oldFp, label: "Ibu Sari", amount: "50", asset: "XLM", id: 1 },
    { batch: oldFp, label: "Budi", amount: "25", asset: "XLM", id: 2 }];
  const retry = parseBatchList("Budi, 25\nIbu Sari, 50", "XLM").rows;
  assert.deepEqual(matchBatchResume(retry, sent, "XLM").map((x) => x?.id),
    [2, 1]);
  // partial pre-69 group + reorder: named hole, no subset guessing
  assert.deepEqual(matchBatchResume(retry, sent.slice(0, 1), "XLM"),
    [null, null]);
  // unrelated batch group never matches
  const other = sent.map((x) => ({ ...x, batch: "bdeadbeefdeadbeef",
    amount: "99" }));
  assert.deepEqual(matchBatchResume(retry, other, "XLM"), [null, null]);
});

test("agent plan: idempotency keys stable under reorder; old plans import", () => {
  const p1 = buildAgentPlan("Ibu Sari, 50\nBudi, 25");
  const p2 = buildAgentPlan("Budi, 25\nIbu Sari, 50");
  assert.equal(p1.fingerprint, p2.fingerprint);
  const keyOf = (p, label) =>
    p.envelopes.find((e) => e.label === label).idempotencyKey;
  assert.equal(keyOf(p1, "Ibu Sari"), keyOf(p2, "Ibu Sari"));
  assert.equal(keyOf(p1, "Budi"), keyOf(p2, "Budi"));
  assert.notEqual(keyOf(p1, "Ibu Sari"), keyOf(p1, "Budi"));
  // pre-69 ordered-fingerprint plan with index keys still imports
  const rows = parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM").rows;
  const orderedFp = batchFingerprintOrdered(rows, "XLM");
  const old = { ...p1, fingerprint: orderedFp,
    envelopes: p1.envelopes.map((e, i) =>
      ({ ...e, idempotencyKey: `${orderedFp}:${i}` })) };
  assert.equal(importAgentPlan(JSON.stringify(old)).ok, true);
  // tampered amount still rejected
  const bad = { ...p1, envelopes: p1.envelopes.map((e, i) =>
    i === 0 ? { ...e, amountXlm: "51", amount: "51" } : e) };
  assert.equal(importAgentPlan(JSON.stringify(bad)).ok, false);
  assert.ok(batchFingerprintLegacy(rows, "XLM")); // legacy path intact
});
