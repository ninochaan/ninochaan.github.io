import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAgentPlan, importAgentPlan } from "../web/agent.js";
import { pickLang, t, claimLink, STRINGS } from "../web/i18n.js";

const LIST = "Ibu Sari, 25\nPak RT, 10\nBudi, 5";

test("agent import: exported plan round-trips to the same batch list", () => {
  const plan = buildAgentPlan(LIST, { balanceXlm: "100" });
  const imp = importAgentPlan(JSON.stringify(plan));
  assert.equal(imp.ok, true, imp.errors.join("; "));
  assert.equal(imp.batchText, LIST);
  assert.equal(imp.fingerprint, plan.fingerprint);
  assert.equal(imp.totals.neededXlm, "48.2");
  assert.match(imp.nextStep, /Nothing funded/);
});

test("agent import: tampered amount or totals rejected whole", () => {
  const plan = buildAgentPlan(LIST);
  const tampered = structuredClone(plan);
  tampered.envelopes[0].amountXlm = "250"; // agent quietly 10x one envelope
  const imp = importAgentPlan(JSON.stringify(tampered));
  assert.equal(imp.ok, false);
  assert.equal(imp.batchText, null);
  assert.ok(imp.errors.some((e) => /fingerprint|totals/.test(e)));
  const totals = structuredClone(plan);
  totals.totals.principalXlm = "4";
  assert.equal(importAgentPlan(JSON.stringify(totals)).ok, false);
});

test("agent import: self-approved or secret-bearing plan rejected", () => {
  const plan = buildAgentPlan(LIST);
  const selfApproved = { ...structuredClone(plan), approved: true };
  assert.ok(importAgentPlan(JSON.stringify(selfApproved)).errors
    .some((e) => /self-approve/.test(e)));
  const smuggled = structuredClone(plan);
  smuggled.envelopes[0].claim_code = "ABCD-EFGH-JKLM";
  assert.ok(importAgentPlan(JSON.stringify(smuggled)).errors
    .some((e) => /secret-bearing/.test(e)));
});

test("agent import: garbage and cap-violating plans rejected, never throw", () => {
  for (const bad of ["", "not json", "[]", "{}", null, undefined])
    assert.equal(importAgentPlan(bad).ok, false, String(bad));
  // Plan exported under a loose cap, re-imported: its own policy is
  // re-checked, and a plan whose envelopes break its stated cap fails.
  const over = buildAgentPlan(LIST, { budgetCapXlm: "30" });
  assert.equal(over.ok, false);
  assert.equal(importAgentPlan(JSON.stringify(over)).ok, false);
});

test("i18n: ?lang= beats stored beats browser; unknown never guesses", () => {
  assert.equal(pickLang("?lang=id", "en", "en-US"), "id");
  assert.equal(pickLang("", "id", "en-US"), "id");
  assert.equal(pickLang("", null, "id-ID"), "id");
  assert.equal(pickLang("?lang=fr", null, "fr-FR"), "en");
  assert.equal(pickLang("", "xx", ""), "en");
});

test("i18n: every English string has an Indonesian twin, vars fill", () => {
  assert.deepEqual(Object.keys(STRINGS.id).sort(), Object.keys(STRINGS.en).sort());
  assert.equal(t("id", "countdownLeft", { time: "2d 0h" }),
    "⏳ Sisa waktu sekitar 2d 0h untuk mengambil");
  assert.equal(t("id", "claimedDemo", { amount: "25", asset: "XLM" }),
    "25 XLM berhasil diambil (demo).");
  assert.equal(t("xx", "title"), "Claim your money"); // unknown lang -> en
});

test("i18n: claim link carries lang in query, fragment untouched", () => {
  const blob = "Ab3-_xY9".repeat(10);
  assert.equal(claimLink("https://x.id/", "t", 6, blob, "id"),
    `https://x.id/claim.html?lang=id#t.6.${blob}`);
  assert.equal(claimLink("https://x.id/", "d", 1, blob, "en"),
    `https://x.id/claim.html#d.1.${blob}`);
});
