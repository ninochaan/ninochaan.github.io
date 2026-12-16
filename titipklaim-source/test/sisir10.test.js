// SISIR10 post-claim move-out: recipient can spend from the in-page
// wallet, close-and-recover-reserve, backup guard, refresh restore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moveOutPlan, backupGuard, restoreDecision } from "../web/moveout.js";
import { assetByCode } from "../web/asset.js";

const XLM = assetByCode("XLM"), USDX = assetByCode("USDX");
const DEST = "G" + "B".repeat(55), SELF = "G" + "A".repeat(55);
const acct = (xlm, x = {}) => ({ account_id: SELF, subentry_count: 0,
  num_sponsoring: 0, num_sponsored: 0,
  balances: [{ asset_type: "native", balance: xlm }], ...x });
const usdxAcct = (xlm, usdx, x = {}) => acct(xlm, { subentry_count: 1, balances: [
  { asset_type: "native", balance: xlm },
  { asset_type: "credit_alphanum4", asset_code: "USDX",
    asset_issuer: USDX.issuer, balance: usdx }], ...x });
const destUsdx = { balances: [{ asset_type: "native", balance: "5" },
  { asset_type: "credit_alphanum4", asset_code: "USDX",
    asset_issuer: USDX.issuer, balance: "0" }] };
const destPlain = { balances: [{ asset_type: "native", balance: "5" }] };

test("XLM partial: spendable = balance - reserve - margin, keeps named", () => {
  const p = moveOutPlan({ account: acct("6.29"), asset: XLM,
    destination: DEST, destinationAccount: destPlain });
  assert.equal(p.status, "ready");
  assert.equal(p.sendAmount, "5.28999"); // 6.29 - 1 reserve - 0.00001 fee
  assert.equal(p.keepsXlm, "1.00001");
  assert.deepEqual(p.steps.map((s) => s.op), ["payment"]);
});

test("XLM to missing wallet: create-account, under 1 XLM blocked named", () => {
  const ok = moveOutPlan({ account: acct("6.29"), asset: XLM,
    destination: DEST, destinationAccount: null, amountStroops: 20_000_000n });
  assert.deepEqual(ok.steps.map((s) => s.op), ["create-account"]);
  const small = moveOutPlan({ account: acct("6.29"), asset: XLM,
    destination: DEST, destinationAccount: null, amountStroops: 5_000_000n });
  assert.equal(small.status, "blocked"); assert.match(small.reason, /at least 1 XLM/);
});

test("XLM close: merge recovers reserve; missing dest = create+merge", () => {
  const p = moveOutPlan({ account: acct("6.29"), asset: XLM, destination: DEST,
    destinationAccount: destPlain, closeWallet: true });
  assert.deepEqual(p.steps.map((s) => s.op), ["merge"]);
  assert.equal(p.sendAmount, "6.28999"); assert.equal(p.keepsXlm, "0");
  const m = moveOutPlan({ account: acct("6.29"), asset: XLM, destination: DEST,
    destinationAccount: null, closeWallet: true });
  assert.deepEqual(m.steps.map((s) => s.op), ["create-account", "merge"]);
  assert.equal(m.steps[0].amountStroops, 52_899_900n);
});

test("XLM close blocked while trustline subentry remains, named next step", () => {
  const p = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: XLM,
    destination: DEST, destinationAccount: destPlain, closeWallet: true });
  assert.equal(p.status, "blocked"); assert.match(p.reason, /stablecoin out first/);
});

test("USDX partial: all balance sendable, trustline + reserve stay", () => {
  const p = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: USDX,
    destination: DEST, destinationAccount: destUsdx });
  assert.equal(p.status, "ready"); assert.equal(p.sendAmount, "25");
  assert.equal(p.keepsXlm, "2.59"); assert.equal(p.keepsAsset, "0");
});

test("USDX close: payment + remove-trustline + merge, reserve recovered", () => {
  const p = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: USDX,
    destination: DEST, destinationAccount: destUsdx, closeWallet: true });
  assert.deepEqual(p.steps.map((s) => s.op),
    ["payment", "remove-trustline", "merge"]);
  assert.equal(p.mergeXlm, "2.58997"); assert.equal(p.keepsXlm, "0");
});

test("USDX blocked named: no-trustline dest, missing dest, partial close", () => {
  const a = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: USDX,
    destination: DEST, destinationAccount: destPlain });
  assert.match(a.reason, /no USDX trustline/);
  const b = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: USDX,
    destination: DEST, destinationAccount: null });
  assert.match(b.reason, /does not exist yet/);
  const c = moveOutPlan({ account: usdxAcct("2.59", "25"), asset: USDX,
    destination: DEST, destinationAccount: destUsdx,
    amountStroops: 10_000_000n, closeWallet: true });
  assert.match(c.reason, /full USDX balance/);
});

test("self / malformed destination / over-amount blocked, nothing guessed", () => {
  assert.match(moveOutPlan({ account: acct("6"), asset: XLM,
    destination: SELF, destinationAccount: destPlain }).reason, /same wallet/);
  assert.equal(moveOutPlan({ account: acct("6"), asset: XLM,
    destination: "hello", destinationAccount: destPlain }).status, "blocked");
  assert.match(moveOutPlan({ account: acct("6"), asset: XLM, destination: DEST,
    destinationAccount: destPlain, amountStroops: 60_000_000n }).reason,
    /above spendable/);
  assert.equal(moveOutPlan({ account: {}, asset: XLM, destination: DEST,
    destinationAccount: destPlain }).status, "blocked");
});

test("backup guard + refresh restore decision", () => {
  assert.equal(backupGuard({ hasSecret: true }).warnOnLeave, true);
  assert.equal(backupGuard({ hasSecret: true, backupConfirmed: true }).warnOnLeave, false);
  assert.equal(backupGuard({ hasSecret: true, movedOut: true }).warnOnLeave, false);
  assert.equal(backupGuard({}).warnOnLeave, false); // Freighter: no secret held
  assert.equal(restoreDecision("claimed", { secret: "S…", address: SELF }).restore, true);
  assert.equal(restoreDecision("open", { secret: "S…", address: SELF }).restore, false);
  assert.equal(restoreDecision("claimed", null).restore, false);
  assert.equal(restoreDecision("claimed", { secret: "S…", address: "bad" }).restore, false);
});

test("wiring: preview before send, confirm, guard, restore, executor ops", () => {
  const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.ok(claim.indexOf('id="move-preview"') < claim.indexOf('id="move-send"'));
  assert.match(claim, /moveOutPreview/); assert.match(claim, /confirm\(/);
  assert.match(claim, /beforeunload/); assert.match(claim, /restoreDecision/);
  assert.match(claim, /backup-confirmed/);
  assert.match(stellar, /isValidEd25519PublicKey/);
  assert.match(stellar, /accountMerge/); assert.match(stellar, /limit: "0"/);
});

test("exact-fee preview regression: live A balance 2.59991 -> merge 2.59988", () => {
  const p = moveOutPlan({ account: usdxAcct("2.59991", "100"), asset: USDX,
    destination: DEST, destinationAccount: destUsdx, closeWallet: true });
  assert.equal(p.mergeXlm, "2.59988"); // observed dest delta, tx 2d43f35c
  assert.equal(p.feeStroops, 300n);
});
