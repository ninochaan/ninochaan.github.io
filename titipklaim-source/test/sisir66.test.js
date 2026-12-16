// Sisir66: label canonicalisation for batch identity. Before
// (measured): same list re-pasted lowercase / double-spaced /
// NBSP-spaced hashed b31ba5fa / bc1bd1bc / b8df184f / b2d058c2 --
// fingerprint+index retry/resume double-fund guard bypassed by
// retyping, although duplicate check already lowercased. After:
// identity = NFKC + whitespace-collapse + lowercase (fingerprint,
// duplicates, resume match), display keeps case, legacy raw-label
// fingerprint recognised on resume/agent-import only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint, batchFingerprintLegacy,
  canonicalBatchLabel } from "../web/batch.js";
import { buildAgentPlan, importAgentPlan } from "../web/agent.js";

test("case/space/NBSP/full-width re-paste = same fingerprint", () => {
  const base = parseBatchList("Ibu Sari, 50 XLM\nBudi, 25 XLM", "XLM");
  const fp = batchFingerprint(base.rows, "XLM");
  for (const variant of ["ibu sari, 50\nbudi, 25",
      "Ibu  Sari, 50\nBudi, 25", "Ibu\u00a0Sari, 50\nBUDI, 25",
      "\uFF29\uFF42\uFF55 \uFF33\uFF41\uFF52\uFF49, 50\nBudi, 25"]) {
    const r = parseBatchList(variant, "XLM");
    assert.deepEqual(r.errors, []);
    assert.equal(batchFingerprint(r.rows, "XLM"), fp, variant);
  }
  // display label: case kept, whitespace collapsed
  assert.equal(parseBatchList("Ibu  Sari, 50", "XLM").rows[0].label, "Ibu Sari");
  assert.equal(canonicalBatchLabel(" Ibu\u00a0SARI "), "ibu sari");
});
test("different person or amount still a different batch (control)", () => {
  const a = batchFingerprint(parseBatchList("Ibu Sari, 50\nBudi, 25", "XLM").rows, "XLM");
  const b = batchFingerprint(parseBatchList("Ibu Sari, 50\nBudi, 26", "XLM").rows, "XLM");
  const c = batchFingerprint(parseBatchList("Ibu Sari, 50\nCici, 25", "XLM").rows, "XLM");
  assert.notEqual(a, b); assert.notEqual(a, c);
});
test("canonical duplicates flagged across case/spacing", () => {
  const r = parseBatchList("Ibu Sari, 50\nibu  sari, 25", "XLM");
  assert.equal(r.duplicates.length, 1);
});
test("legacy fingerprint = pre-sisir66 value; legacy agent plan imports", () => {
  const rows = parseBatchList("Ibu Sari, 50 XLM\nBudi, 25 XLM", "XLM").rows;
  assert.equal(batchFingerprintLegacy(rows, "XLM"), "b31ba5fac726a215e");
  const plan = buildAgentPlan("Ibu Sari, 50 XLM\nBudi, 25 XLM", { asset: "XLM" });
  assert.equal(plan.ok, true, JSON.stringify(plan.violations));
  const legacy = { ...plan, fingerprint: "b31ba5fac726a215e",
    envelopes: plan.envelopes.map((e, i) =>
      ({ ...e, idempotencyKey: `b31ba5fac726a215e:${i}` })) };
  const imp = importAgentPlan(JSON.stringify(legacy));
  assert.equal(imp.ok, true, JSON.stringify(imp.errors));
  const tampered = { ...legacy, fingerprint: "b0000000000000000" };
  assert.equal(importAgentPlan(JSON.stringify(tampered)).ok, false);
});
