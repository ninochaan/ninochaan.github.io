// SISIR6: sponsored-reserve activation — float 2.2 -> 1.3 XLM/envelope.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planActivation, activationMode, sweepPlan, topupStroops, activationFundStroops,
  ACTIVATION_FUND_STROOPS, ACTIVATION_RECIPIENT_STROOPS,
  SPONSORED_RESERVE_STROOPS, LEGACY_ACTIVATION_FUND_STROOPS }
  from "../web/activation.js";
import { classifyDestination, minBalanceStroops } from "../web/preflight.js";
import { parseBatchList, planBatch } from "../web/batch.js";

const acct = (bal, x = {}) => ({ subentry_count: 0, num_sponsoring: 0,
  num_sponsored: 0, balances: [{ asset_type: "native", balance: bal }], ...x });
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("sponsored math: 1.3 fund = 0.15 headroom + 1.0 sponsored reserve + slack", () => {
  assert.equal(ACTIVATION_FUND_STROOPS, 13_000_000n);
  assert.equal(ACTIVATION_RECIPIENT_STROOPS, 1_500_000n);
  assert.equal(SPONSORED_RESERVE_STROOPS, 10_000_000n);
  // After creating recipient, activation holds 1.15 >= 1.0 sponsoring reserve.
  assert.ok(ACTIVATION_FUND_STROOPS - ACTIVATION_RECIPIENT_STROOPS
    >= SPONSORED_RESERVE_STROOPS);
  const p = planActivation(30_000_000n); // Sari 3 XLM
  assert.equal(p.senderTotalXlm, "4.3"); // was 5.2
  assert.equal(p.floatSavedXlm, "0.9");
  assert.equal(LEGACY_ACTIVATION_FUND_STROOPS, 22_000_000n);
  const batch = planBatch(parseBatchList("Sari, 3\nBudi, 2").rows);
  assert.equal(batch.neededXlm, "10.8"); // 7.8 spend + 2 lock + 1 reserve (sisir31)
});

test("recipient preflight: sponsored 0.15 balance is ready (min balance 0)", () => {
  const sponsored = acct("0.1500000", { num_sponsored: 2 });
  assert.equal(minBalanceStroops(sponsored), 0n);
  assert.equal(classifyDestination(sponsored).status, "ready");
  // Same balance unsponsored would be low — sponsorship is what readies it.
  assert.equal(classifyDestination(acct("0.1500000")).status, "low");
  // Fee headroom covers measured commit+reveal fees (~0.0075 XLM) 20x.
  assert.ok(ACTIVATION_RECIPIENT_STROOPS > 750_000n);
});

test("activationMode: sponsored vs legacy read from Horizon, never guessed", () => {
  assert.equal(activationMode(acct("1.3000000", { num_sponsored: 2 })), "sponsored");
  assert.equal(activationMode(acct("2.2000000")), "legacy");
  assert.equal(activationMode(acct("1.1499700", { num_sponsored: 2, num_sponsoring: 2 })), "sponsored");
  assert.equal(activationMode(null), "missing");
  assert.equal(activationMode({}), "unknown");
  assert.equal(activationMode(acct("garbage", { num_sponsored: 2 })), "unknown");
});

test("sweepPlan: revoke-then-merge when covered, merge-only otherwise", () => {
  const sponsoring = acct("1.1499600", { num_sponsored: 2, num_sponsoring: 2 });
  // Claimed 3: recipient 3.15 covers own 1 XLM reserve -> revoke + merge.
  assert.deepEqual(sweepPlan(sponsoring, acct("3.1500000", { num_sponsored: 2 })),
    ["revoke", "merge"]);
  // Tiny claim: recipient below reserve -> pay-excess, revoke, merge
  // (merge while sponsoring = op_is_sponsor, revoke below = op_low_reserve).
  assert.deepEqual(sweepPlan(sponsoring, acct("0.2500000", { num_sponsored: 2 })),
    ["pay-excess", "revoke", "merge"]);
  // Activation sponsoring somebody else: blocked, named.
  assert.deepEqual(sweepPlan(sponsoring, acct("9998")), ["blocked-sponsoring"]);
  // Boundary: exactly 1.0 covers reserve.
  assert.deepEqual(sweepPlan(sponsoring, acct("1.0000000", { num_sponsored: 2 })),
    ["revoke", "merge"]);
  // Expiry reclaim to sender (not sponsored by activation): merge only.
  assert.deepEqual(sweepPlan(acct("1.3000000", { num_sponsored: 2 }), acct("9998")),
    ["merge"]);
  // Legacy activation: merge only.
  assert.deepEqual(sweepPlan(acct("1.0500000"), acct("4.15")), ["merge"]);
  assert.deepEqual(sweepPlan(null, null), ["merge"]);
});

test("tiny claims carry bigger float so sweep always completes", () => {
  assert.equal(activationFundStroops(30_000_000n), 13_000_000n); // 3 XLM
  assert.equal(activationFundStroops(7_200_000n), 13_000_000n); // 0.72 boundary
  assert.equal(activationFundStroops(1_000_000n), 19_200_000n); // 0.1 -> 1.92
  assert.equal(activationFundStroops(1n), 20_199_999n); // dust -> ~2.02 < legacy 2.2
  const tiny = planBatch(parseBatchList("Kecil, 0.1\nSari, 3").rows);
  assert.equal(tiny.activationXlm, "3.22"); // 1.92 + 1.3
  assert.equal(planActivation(1_000_000n).senderTotalXlm, "2.02");
});

test("top-up cap follows activation minimum: sponsored 0, legacy 1 XLM", () => {
  const low = classifyDestination(acct("0.5000000")); // shortfall 0.55
  assert.equal(topupStroops(low, 13_000_000n, 0n), 6_500_000n);
  // Shortfall 1.2: sponsored activation (min 0) can cover, legacy cannot
  // (cap 2.2-1=1.2 covers exactly shortfall but headroom trimmed to cap).
  const lower = classifyDestination(acct("0")); // needs 1.05, shortfall 1.05
  assert.equal(topupStroops(lower, 13_000_000n, 0n), 11_500_000n);
  assert.equal(topupStroops(lower, 11_000_000n, 10_000_000n), null);
});

test("wiring: sponsored ops + co-sign + legacy fallback in stellar.js", () => {
  const st = read("../web/stellar.js");
  assert.match(st, /beginSponsoringFutureReserves\(\{ sponsoredId: activationWallet\.address \}\)/);
  assert.match(st, /beginSponsoringFutureReserves\(\{ sponsoredId: recipientAddress \}\)/);
  assert.match(st, /endSponsoringFutureReserves\(\{ source: recipientAddress \}\)/);
  assert.match(st, /revokeAccountSponsorship\(\{ account: destinationAddress \}\)/);
  assert.match(st, /LEGACY_ACTIVATION_RECIPIENT_STROOPS/);
  assert.match(st, /activationMode\(actAcct\)/);
  assert.match(st, /extraSigners/);
  const idx = read("../web/index.html");
  assert.match(idx, /1\.3 XLM sponsored/);
  assert.ok(!idx.includes("+2.2 XLM activation"));
  const claim = read("../web/claim.html");
  assert.match(claim, /activateRecipient\(activation,wallet,pre,claimAsset\)/);
});
