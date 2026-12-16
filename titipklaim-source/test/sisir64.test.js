// Sisir64: batch ticker rows. Before (measured): "Ibu Sari, 50 XLM"
// refused every row ("no asset is selected here") although batch UI
// and agent plan both carry a selected asset -- context existed,
// never threaded. After: asset threaded UI/agent->parseBatchList,
// matching ticker parses, mismatched row named, row.amount canonical
// + row.asset rides with it, no-context refusal unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";
import { buildAgentPlan, agentReconcile, importAgentPlan } from "../web/agent.js";

test("matching ticker rows parse under selected asset", () => {
  const r = parseBatchList("label,amount XLM\nIbu Sari, 50 XLM\nBudi; 0,5 xlm\nCici, 25", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => [x.amount, x.asset]),
    [["50", "XLM"], ["0.5", "XLM"], ["25", "XLM"]]);
  assert.equal(r.totalXlm, "75.5");
  // Same list plain vs ticker = same fingerprint (retry-safe).
  assert.equal(batchFingerprint(r.rows, "XLM"),
    batchFingerprint(parseBatchList("Ibu Sari,50\nBudi;0,5\nCici,25", "XLM").rows, "XLM"));
});
test("mismatched ticker row refused by name, others kept", () => {
  const r = parseBatchList("Ibu Sari, 50 USDX\nBudi, 25 XLM", "XLM");
  assert.equal(r.rows.length, 1);
  assert.match(r.errors[0], /line 1 \(Ibu Sari\).*USDX but XLM is selected/);
  const u = parseBatchList("Ibu Sari, 50 USDX", "USDX");
  assert.deepEqual(u.errors, []); assert.equal(u.rows[0].asset, "USDX");
});
test("no-context caller keeps named refusal", () => {
  const r = parseBatchList("Ibu Sari, 50 XLM");
  assert.equal(r.rows.length, 0); assert.match(r.errors[0], /ticker/);
});
test("agent plan ticker rows: ok, canonical, reconcile+import round-trip", () => {
  const plan = buildAgentPlan("Ibu Sari, 50 XLM\nBudi, 25 XLM", { asset: "XLM" });
  assert.equal(plan.ok, true, JSON.stringify(plan.violations));
  assert.deepEqual(plan.envelopes.map((e) => e.amountXlm), ["50", "25"]);
  assert.equal(agentReconcile(plan, ["claimed", "open"]).claimedXlm, "50");
  const imp = importAgentPlan(JSON.stringify(plan));
  assert.equal(imp.ok, true, JSON.stringify(imp.errors));
  const bad = buildAgentPlan("Ibu Sari, 50 USDX", { asset: "XLM" });
  assert.equal(bad.ok, false);
  assert.match(bad.violations[0].detail, /USDX but XLM is selected/);
});
