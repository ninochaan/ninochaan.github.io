// SISIR7: walletless stablecoin claim — sponsored trustline, float 2.6,
// sweep order, asset read from on-chain SAC, totals never mix assets.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ASSETS, assetByCode, assetBySac, planAssetClaim,
  trustlineStatus, assetBalanceStroops, TEST_USD_SAC, TEST_USD_ISSUER } from "../web/asset.js";
import { sweepPlan } from "../web/activation.js";
import { summarizeHistory, waClaimText, waReceiptText, historyCsv } from "../web/history.js";
import { planBulkRefund, bulkRefundSummary } from "../web/expiry.js";
import { STRINGS } from "../web/i18n.js";

const acct = (bal, x = {}) => ({ subentry_count: 0, num_sponsoring: 0,
  num_sponsored: 0, balances: [{ asset_type: "native", balance: bal }], ...x });
const usdx = assetByCode("USDX");

test("asset registry: XLM float 1.3, USDX float 2.6, SAC lookup exact", () => {
  assert.equal(assetByCode("XLM").floatStroops, 13_000_000n);
  assert.equal(usdx.floatStroops, 26_000_000n);
  assert.equal(assetBySac(TEST_USD_SAC).code, "USDX");
  assert.equal(assetBySac("CUNKNOWN"), null); // never guessed as XLM
  const p = planAssetClaim(usdx, 250_000_000n);
  assert.equal(p.amountXlm, "25");
  assert.equal(p.floatXlm, "2.6");
  assert.equal(p.recipientLockedReserveXlm, "1.5");
  assert.equal(p.needsTrustline, true);
});

test("trustline verdicts: missing account vs no trustline vs has vs unknown", () => {
  assert.equal(trustlineStatus(null, usdx), "missing-account");
  assert.equal(trustlineStatus(acct("5"), usdx), "no-trustline");
  assert.equal(trustlineStatus({ balances: [
    { asset_code: "USDX", asset_issuer: TEST_USD_ISSUER, balance: "25.0000000" }] }, usdx),
    "has-trustline");
  assert.equal(trustlineStatus({ balances: [
    { asset_code: "USDX", asset_issuer: "GOTHER", balance: "25" }] }, usdx),
    "no-trustline"); // same code, wrong issuer is not the asset
  assert.equal(trustlineStatus({}, usdx), "unknown");
  assert.equal(trustlineStatus(null, assetByCode("XLM")), "native");
  assert.equal(assetBalanceStroops({ balances: [
    { asset_code: "USDX", asset_issuer: TEST_USD_ISSUER, balance: "25.5" }] }, usdx),
    255_000_000n);
});

test("sweep plan: sponsored trustline order proven on claim #16", () => {
  const act = acct("2.45", { num_sponsored: 2, num_sponsoring: 3 });
  const fresh = acct("0.15", { num_sponsored: 3, subentry_count: 1 });
  assert.deepEqual(sweepPlan(act, fresh),
    ["pay-excess", "revoke-trustline", "pay-excess", "revoke", "merge"]);
  const rich = acct("2.0", { num_sponsored: 3, subentry_count: 1 });
  assert.deepEqual(sweepPlan(act, rich), ["revoke-trustline", "revoke", "merge"]);
  // partial-sweep retry: only trustline still sponsored
  assert.deepEqual(sweepPlan(acct("1.0", { num_sponsored: 2, num_sponsoring: 1 }),
    acct("0.5", { num_sponsored: 1, subentry_count: 1 })),
    ["pay-excess", "revoke-trustline", "merge"]);
  // reclaim to sender while recipient+trustline sponsored: blocked, named
  assert.deepEqual(sweepPlan(act, acct("100")), ["blocked-sponsoring"]);
  // XLM path unchanged
  assert.deepEqual(sweepPlan(acct("1.15", { num_sponsored: 2, num_sponsoring: 2 }),
    acct("3.15", { num_sponsored: 2 })), ["revoke", "merge"]);
});

test("history/bulk totals never mix USDX into XLM", () => {
  const rows = [
    { id: 1, amount: "5", status: "open", expiryLedger: 10 },
    { id: 2, amount: "25", asset: "USDX", status: "open", expiryLedger: 10 },
    { id: 3, amount: "10", asset: "USDX", status: "claimed", expiryLedger: 10 }];
  const sum = summarizeHistory(rows);
  assert.equal(sum.openXlm, "5");
  assert.equal(sum.byAsset.USDX.open, "25");
  assert.equal(sum.byAsset.USDX.claimed, "10");
  const plan = planBulkRefund(rows, 11);
  assert.equal(plan.totalXlm, "5");
  assert.deepEqual(plan.totalsByAsset, { XLM: "5", USDX: "25" });
  const done = bulkRefundSummary(rows.slice(0, 2).map((r) =>
    ({ ...r, outcome: "refunded" })));
  assert.deepEqual(done.refundedByAsset, { XLM: "5", USDX: "25" });
  assert.match(historyCsv(rows), /2,,25,USDX,open/);
});

test("WA text carries asset, never a PIN", () => {
  const t = waClaimText({ amount: "25", asset: "USDX", link: "https://x/#t.16.blob" });
  assert.match(t, /25 USDX/);
  assert.doesNotMatch(t, /\b\d{6}\b/);
  assert.match(waReceiptText({ amount: "25", asset: "USDX", claimId: 16 }),
    /25 USDX \(klaim #16\)/);
});

test("recipient stablecoin strings exist in EN and ID", () => {
  for (const lang of ["en", "id"])
    for (const k of ["stablecoinNote", "trustlineMissing", "unknownAsset"])
      assert.ok(STRINGS[lang][k]?.length > 20, `${lang}.${k}`);
  assert.deepEqual(Object.keys(STRINGS.en).sort(), Object.keys(STRINGS.id).sort());
});

test("wiring: asset select + faucet, claim reads asset from chain token", () => {
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.match(index, /id="asset"/);
  assert.match(index, /faucetTestUsd/);
  assert.match(index, /tokenSac:asset\.sac/);
  assert.match(claim, /assetBySac\(claim\.token\)/);
  assert.match(claim, /trustlineMissing/);
  assert.match(stellar, /revokeTrustlineSponsorship/);
  assert.match(stellar, /createStellarAssetContract/);
  assert.match(stellar, /changeTrust\(\{ asset: classicAsset\(sdk\), source: recipientAddress \}\)/);
});
