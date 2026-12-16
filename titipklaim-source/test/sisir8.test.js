// SISIR8: batch stablecoin envelopes — principal in USDX, 2.6 XLM float
// per envelope, two balances never summed, fingerprint per asset,
// manifest/reconcile/agent-plan asset-aware.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBatchList, planBatch, batchFingerprint, reconcileBatch,
  batchManifestCsv } from "../web/batch.js";
import { buildAgentPlan, importAgentPlan, agentReconcile } from "../web/agent.js";

const rows = parseBatchList("Sari, 10\nBudi, 15").rows;

test("USDX batch plan: 25 USDX principal + 5.2 activation + 0.2 reserve, two balances", () => {
  const p = planBatch(rows, { asset: "USDX" });
  assert.equal(p.asset, "USDX"); assert.equal(p.native, false);
  assert.equal(p.principalAmount, "25");
  assert.equal(p.neededAssetAmount, "25");
  assert.equal(p.activationXlm, "5.2"); // 2 x 2.6 sponsored account+trustline
  assert.equal(p.activationPerClaimXlm, "2.6");
  assert.equal(p.neededXlm, "8.4"); // 5.4 spend + 2 lock + 1 reserve; principal never added
  assert.equal(p.affordable, null); // balances not both given
});

test("USDX affordability: each balance checked on its own, shortfall named per balance", () => {
  const ok = planBatch(rows, { asset: "USDX",
    balanceStroops: 84_000_000n, assetBalanceStroops: 250_000_000n });
  assert.equal(ok.affordable, true);
  const shortUsd = planBatch(rows, { asset: "USDX",
    balanceStroops: 999_000_000n, assetBalanceStroops: 249_999_999n });
  assert.equal(shortUsd.affordable, false);
  assert.equal(shortUsd.shortfallAssetStroops, 1n);
  assert.equal(shortUsd.shortfallStroops, 0n); // rich XLM cannot cover USDX
  const shortXlm = planBatch(rows, { asset: "USDX",
    balanceStroops: 83_999_999n, assetBalanceStroops: 999_000_000n });
  assert.equal(shortXlm.affordable, false);
  assert.equal(shortXlm.shortfallStroops, 1n);
  // XLM batch unchanged
  const x = planBatch(rows);
  assert.equal(x.neededXlm, "30.8"); assert.equal(x.neededAssetAmount, "0");
});

test("fingerprint separates assets, XLM canon unchanged", () => {
  assert.equal(batchFingerprint(rows), batchFingerprint(rows, "XLM"));
  assert.notEqual(batchFingerprint(rows, "USDX"), batchFingerprint(rows, "XLM"));
  assert.equal(batchFingerprint(rows, "USDX"), batchFingerprint(rows, "USDX"));
});

test("reconcile + manifest carry USDX, activation still XLM", () => {
  const env = [
    { label: "Sari", amount: "10", asset: "USDX", stroops: 100_000_000n,
      claimId: 18, status: "claimed", link: "l", code: "c",
      activationTx: "f".repeat(64), activationStroops: 26_000_000 },
    { label: "Budi", amount: "15", asset: "USDX", stroops: 150_000_000n,
      claimId: 19, status: "open", link: "l2", code: "d",
      activationTx: "e".repeat(64), activationStroops: 26_000_000 }];
  const r = reconcileBatch(env);
  assert.equal(r.asset, "USDX");
  assert.equal(r.claimedAmount, "10"); assert.equal(r.openAmount, "15");
  assert.equal(r.activationXlm, "5.2");
  const csv = batchManifestCsv(env);
  assert.ok(csv.includes("Sari,10,USDX,2.6,18,claimed"));
  assert.ok(csv.includes("Budi,15,USDX,2.6,19,open"));
});

test("agent plan USDX: totals two balances, caps per balance, import round-trip", () => {
  const p = buildAgentPlan("Sari, 10\nBudi, 15",
    { asset: "USDX", balanceXlm: "10", assetBalance: "100" });
  assert.equal(p.ok, true); assert.equal(p.asset, "USDX");
  assert.equal(p.totals.neededAssetAmount, "25");
  assert.equal(p.totals.neededXlm, "8.4");
  assert.equal(p.totals.activationXlm, "5.2");
  assert.ok(p.envelopes.every((e) => e.asset === "USDX"));
  const imp = importAgentPlan(JSON.stringify(p));
  assert.equal(imp.ok, true); assert.equal(imp.asset, "USDX");
  // tampering the asset flips fingerprint+totals: rejected whole
  const tampered = { ...p, asset: "XLM" };
  assert.equal(importAgentPlan(JSON.stringify(tampered)).ok, false);
  // budget cap binds the principal balance too
  const capped = buildAgentPlan("Sari, 10\nBudi, 15",
    { asset: "USDX", budgetCapXlm: "20" });
  assert.equal(capped.ok, false);
  assert.ok(capped.violations.some((v) => v.code === "budget-cap"));
  // unknown asset is a violation, never silently XLM
  const bad = buildAgentPlan("Sari, 10", { asset: "DOGE" });
  assert.equal(bad.ok, false);
  // pre-SISIR8 XLM plan (no asset field) still imports
  const old = buildAgentPlan("Sari, 3\nBudi, 2"); delete old.asset;
  old.envelopes.forEach((e) => delete e.asset);
  assert.equal(importAgentPlan(JSON.stringify(old)).ok, true);
});

test("agent reconcile reports in the plan asset", () => {
  const p = buildAgentPlan("Sari, 10\nBudi, 15", { asset: "USDX" });
  const r = agentReconcile(p, ["claimed", "open"]);
  assert.equal(r.asset, "USDX");
  assert.equal(r.claimedAmount, "10"); assert.equal(r.openAmount, "15");
});

test("wiring: batch asset select, two-balance check, tokenSac + 2.6 float in batch fund", () => {
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(index, /id="batch-asset"/);
  assert.match(index, /batchFingerprint\(r\.rows,asset\.code\)/);
  assert.match(index, /assetBalanceStroops:assetBalStroops/);
  assert.match(index, /tokenSac:asset\.sac/);
  assert.match(index, /asset\.native\?activationFundStroops\(e\.stroops\):asset\.floatStroops/);
  assert.match(index, /two balances needed upfront/);
  assert.match(index, /\$\('batch-asset'\)\.value=imp\.asset/);
});
