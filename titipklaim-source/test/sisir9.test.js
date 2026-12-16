// SISIR9: stranded-activation rescue — recipient created but claim never
// revealed used to strand the whole float (blocked-sponsoring). Rescue
// lifts recipient to reserve+0.05 buffer, revokes, merges rest to sender.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rescuePlan, sponsoredRecipientFromOps } from "../web/activation.js";

const acct = (b, sub = 0, sponsoring = 0, sponsored = 0) => ({
  subentry_count: sub, num_sponsoring: sponsoring, num_sponsored: sponsored,
  balances: [{ asset_type: "native", balance: b }] });
const ops = (p) => p.steps.map((s) => s.op);

test("stablecoin stranded: pay-excess, revoke trustline, pay, revoke, merge; net 1.05 of 2.6", () => {
  const p = rescuePlan(acct("2.45", 0, 3, 2), acct("0.15", 1, 0, 3),
    { assetNative: false });
  assert.equal(p.status, "rescue"); assert.equal(p.shape, "account+trustline");
  assert.deepEqual(ops(p), ["pay-recipient", "revoke-trustline",
    "pay-recipient", "revoke-account", "merge-sender"]);
  assert.equal(p.senderTopupXlm, "0");
  assert.equal(p.netRecoverableXlm, "1.05");
  assert.equal(p.recipientKeepsXlm, "1.55"); // 1.5 reserve + 0.05 claim fees
});

test("XLM stranded deadlock: temporary sender top-up 0.752, net 0.25 of 1.3", () => {
  const p = rescuePlan(acct("1.15", 0, 2, 2), acct("0.15", 0, 0, 2));
  assert.equal(p.status, "rescue"); assert.equal(p.shape, "account");
  assert.deepEqual(ops(p), ["sender-topup", "pay-recipient",
    "revoke-account", "merge-sender"]);
  assert.equal(p.senderTopupXlm, "0.752");
  assert.equal(p.netRecoverableXlm, "0.25");
  assert.equal(p.recipientKeepsXlm, "1.05");
});

test("trustline-only stranded (existing wallet): net 2.05, no top-up", () => {
  const p = rescuePlan(acct("2.6", 0, 1, 2), acct("1.0", 1, 0, 1),
    { assetNative: false });
  assert.deepEqual(ops(p), ["pay-recipient", "revoke-trustline", "merge-sender"]);
  assert.equal(p.netRecoverableXlm, "2.05");
  assert.equal(p.recipientKeepsXlm, "1.55");
});

test("recipient already over reserve (claimed, sweep failed): revoke + merge full float", () => {
  const p = rescuePlan(acct("1.15", 0, 2, 2), acct("5.15", 0, 0, 2));
  assert.deepEqual(ops(p), ["revoke-account", "merge-sender"]);
  assert.equal(p.netRecoverableXlm, "1.15");
  assert.equal(p.recipientKeepsXlm, "5.15");
});

test("merge-only when nothing sponsored; drained float blocked named", () => {
  const m = rescuePlan(acct("1.3", 0, 0, 2), null);
  assert.equal(m.status, "merge-only"); assert.equal(m.netRecoverableXlm, "1.3");
  const d = rescuePlan(acct("0.2", 0, 2, 2), acct("0.15", 0, 0, 2));
  assert.equal(d.status, "blocked"); assert.match(d.reason, /too drained/);
  assert.deepEqual(d.steps, []);
});

test("unknown shapes blocked, never guessed: native+trustline, sponsoring>3, mismatch, malformed", () => {
  assert.equal(rescuePlan(acct("2.6", 0, 1, 2), acct("1", 1, 0, 1)).status, "blocked");
  assert.equal(rescuePlan(acct("3", 0, 4, 2), acct("0.15", 1, 0, 4),
    { assetNative: false }).status, "blocked");
  assert.equal(rescuePlan(acct("1.15", 0, 2, 2), acct("0.15", 0, 0, 0)).status, "blocked");
  assert.equal(rescuePlan({}, acct("0.15")).status, "blocked");
  assert.equal(rescuePlan(acct("1.15", 0, 2, 2), {}).status, "blocked");
  assert.equal(rescuePlan(null, null).status, "blocked");
});

test("recipient discovery from Horizon ops: activation-sourced only, ambiguous = null", () => {
  const ACT = "GACT", SENDER = "GSEND", RECIP = "GRECIP";
  const records = [
    { type: "begin_sponsoring_future_reserves", source_account: SENDER, sponsored_id: ACT },
    { type: "create_account", funder: SENDER, account: ACT },
    { type: "begin_sponsoring_future_reserves", source_account: ACT, sponsored_id: RECIP },
    { type: "create_account", funder: ACT, account: RECIP },
    { type: "change_trust", source_account: RECIP },
    { type: "payment", source_account: ACT, to: RECIP },
  ];
  assert.equal(sponsoredRecipientFromOps(records, ACT), RECIP);
  assert.equal(sponsoredRecipientFromOps(records.slice(0, 2), ACT), null);
  assert.equal(sponsoredRecipientFromOps(
    [...records, { type: "create_account", funder: ACT, account: "GOTHER" }], ACT), null);
  assert.equal(sponsoredRecipientFromOps(null, ACT), null);
  assert.equal(sponsoredRecipientFromOps(records, null), null);
});

test("wiring: preview before PIN, address match guard, rescue executor steps", () => {
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.ok(index.indexOf("activationRescuePreview")
    < index.indexOf("prompt('PIN/code for claim #'+id"));
  assert.match(index, /activation\.address!==c\.activationAddress/);
  assert.match(index, /rescueActivation\(activation,wallet,asset\)/);
  assert.match(index, /created-but-never-revealed/);
  for (const step of ["sender-topup", "pay-recipient", "revoke-trustline",
    "revoke-account", "merge-sender"])
    assert.ok(stellar.includes(`"${step}"`), step);
  assert.match(stellar, /operations\?order=asc&limit=200/);
});
