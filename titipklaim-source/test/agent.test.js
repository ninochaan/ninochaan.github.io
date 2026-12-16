import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildAgentPlan, agentReconcile } from "../web/agent.js";

const LIST = "Ibu Sari, 25\nPak RT, 10\nBudi, 5";

test("agent plan: ok plan is dry-run, unapproved, secret-free, idempotent keys", () => {
  const p = buildAgentPlan(LIST, { balanceXlm: "100" });
  assert.equal(p.ok, true);
  assert.equal(p.dryRun, true);
  assert.equal(p.approved, false);
  assert.equal(p.containsSecrets, false);
  assert.equal(p.totals.principalXlm, "40");
  assert.equal(p.totals.neededXlm, "48.2"); // 40 + 3.9 activation + 0.3 reserve + 3 sponsor lock + 1 sender reserve (sisir31)
  assert.equal(p.totals.activationXlm, "3.9");
  assert.equal(p.envelopes.length, 3);
  assert.equal(new Set(p.envelopes.map((e) => e.idempotencyKey)).size, 3);
  // Same list -> same fingerprint/keys: a retrying agent cannot double-fund.
  assert.deepEqual(buildAgentPlan(LIST).envelopes.map((e) => e.idempotencyKey),
    p.envelopes.map((e) => e.idempotencyKey));
  assert.ok(!/code|secret|pin|link/i.test(JSON.stringify(p.envelopes)));
});

test("agent plan: budget + per-envelope caps are violations, not crashes", () => {
  const p = buildAgentPlan(LIST, { budgetCapXlm: "30", perEnvelopeCapXlm: "20" });
  assert.equal(p.ok, false);
  assert.deepEqual(p.violations.map((v) => v.code).sort(),
    ["budget-cap", "per-envelope-cap"]);
});

test("agent plan: unaffordable incl. fee reserve, duplicates, expiry bounds", () => {
  const p = buildAgentPlan("A, 10\nA, 10", { balanceXlm: "20", expiryHours: 0 });
  const codes = p.violations.map((v) => v.code);
  assert.ok(codes.includes("unaffordable")); // 20 principal + 0.2 reserve > 20
  assert.ok(codes.includes("duplicate-label"));
  assert.ok(codes.includes("expiry"));
});

test("agent plan: garbage input returns violations, never throws", () => {
  for (const bad of ["", "nonsense", "A, -5", "A, 1e3", null, undefined]) {
    const p = buildAgentPlan(bad);
    assert.equal(p.ok, false);
    assert.ok(p.violations.length >= 1);
  }
});

test("agent reconcile: claimed/open/refunded sums, unknown = pending", () => {
  const p = buildAgentPlan(LIST);
  const r = agentReconcile(p, ["claimed", "open", "bogus"]);
  assert.deepEqual(r.counts, { open: 1, claimed: 1, refunded: 0, failed: 0, pending: 1 });
  assert.equal(r.claimedXlm, "25");
  assert.equal(r.openXlm, "10");
  assert.equal(r.complete, false);
  assert.equal(agentReconcile(p, ["claimed", "refunded", "claimed"]).complete, true);
});

test("agent CLI: stdin plan exits 0, violation exits 2, JSON both times", () => {
  const run = (input, args = []) => {
    try {
      const out = execFileSync("node", ["tools/agent-plan.mjs", "-", ...args],
        { input, encoding: "utf8" });
      return { code: 0, json: JSON.parse(out) };
    } catch (e) { return { code: e.status, json: JSON.parse(e.stdout) }; }
  };
  const ok = run(LIST, ["--balance", "100"]);
  assert.equal(ok.code, 0); assert.equal(ok.json.ok, true);
  const bad = run(LIST, ["--budget-cap", "10"]);
  assert.equal(bad.code, 2); assert.equal(bad.json.ok, false);
});
