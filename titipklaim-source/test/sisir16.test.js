// SISIR16 expiry-race gate: exact contract boundaries, both sides.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { claimRaceGate, raceGateText, MIN_COMMIT_AGE, COMMIT_WINDOW }
  from "../web/race.js";
import { STRINGS } from "../web/i18n.js";

const EXP = 1000;
const g = (phase, now, extra = {}) => claimRaceGate(
  { status: "open", nowLedger: now, expiryLedger: EXP, phase, ...extra });

test("constants mirror contract lib.rs", () => {
  const rs = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
  assert.match(rs, new RegExp(`MIN_COMMIT_AGE: u32 = ${MIN_COMMIT_AGE};`));
  assert.match(rs, new RegExp(`COMMIT_WINDOW: u32 = ${COMMIT_WINDOW};`));
});

test("start: go far, warn inside margin, last-commit warn at expiry-2", () => {
  assert.equal(g("start", 900).verdict, "go");
  assert.equal(g("start", EXP - 24).reason, "deadline-very-close");
  assert.equal(g("start", EXP - 25).verdict, "go");
  const last = g("start", EXP - 2);
  assert.equal(last.verdict, "warn");
  assert.equal(last.reason, "last-ledger-to-commit");
  assert.equal(last.lastCommitLedger, EXP - 2);
  assert.equal(last.lastRevealLedger, EXP);
  assert.equal(last.refundFromLedger, EXP + 1);
});

test("start: expiry-1 and expiry block too-late BEFORE activation spend", () => {
  for (const now of [EXP - 1, EXP]) {
    const r = g("start", now);
    assert.equal(r.verdict, "block", `now=${now}`);
    assert.equal(r.reason, "too-late-to-start");
  }
  assert.equal(g("commit", EXP - 1).verdict, "block");
  assert.equal(g("start", EXP + 1).reason, "expired-refund-to-sender");
});

test("double holder: claimed/refunded block every phase by name", () => {
  for (const phase of ["start", "commit", "reveal", "refund"]) {
    assert.equal(claimRaceGate({ status: "claimed", nowLedger: 900,
      expiryLedger: EXP, phase }).reason, "already-claimed");
    assert.equal(claimRaceGate({ status: "refunded", nowLedger: 900,
      expiryLedger: EXP, phase }).reason, "already-refunded");
  }
});

test("reveal: at expiry wins (warn), past expiry blocks", () => {
  assert.equal(g("reveal", EXP - 1, { commitLedger: EXP - 10 }).verdict, "go");
  const at = g("reveal", EXP, { commitLedger: EXP - 2 });
  assert.equal(at.verdict, "warn");
  assert.equal(at.reason, "last-ledger-to-reveal");
  assert.equal(g("reveal", EXP + 1, { commitLedger: EXP - 2 }).reason,
    "expired-refund-to-sender");
});

test("reveal: commit too fresh / window passed named, edges exact", () => {
  const fresh = g("reveal", 501, { commitLedger: 500 });
  assert.equal(fresh.reason, "commit-too-fresh");
  assert.equal(fresh.waitUntilLedger, 502);
  assert.equal(g("reveal", 502, { commitLedger: 500 }).verdict, "go");
  assert.equal(g("reveal", 600, { commitLedger: 500 }).verdict, "go");
  assert.equal(g("reveal", 601, { commitLedger: 500 }).reason,
    "commit-window-passed");
  // unknown commit ledger (retry after reload): expiry still gates
  assert.equal(g("reveal", 900).verdict, "go");
});

test("refund: blocked at expiry (recipient still wins), go at expiry+1", () => {
  const at = g("refund", EXP);
  assert.equal(at.verdict, "block");
  assert.equal(at.reason, "recipient-can-still-claim");
  assert.equal(g("refund", EXP + 1).verdict, "go");
  assert.equal(g("refund", 900).verdict, "block");
});

test("malformed chain state blocks, never guesses", () => {
  for (const bad of [
    { status: "open", nowLedger: null, expiryLedger: EXP },
    { status: "open", nowLedger: 900.5, expiryLedger: EXP },
    { status: "open", nowLedger: 900, expiryLedger: undefined },
    { status: "weird", nowLedger: 900, expiryLedger: EXP },
    { status: undefined, nowLedger: 900, expiryLedger: EXP },
    {}, null, undefined,
  ]) assert.equal(claimRaceGate(bad).verdict, "block", JSON.stringify(bad));
});

test("raceGateText: numbers only, no secret-shaped fields", () => {
  const s = raceGateText(g("start", EXP - 1));
  assert.match(s, /block: too-late-to-start/);
  assert.match(s, /last commit 998/);
  assert.doesNotMatch(s, /secret|pin|code/i);
});

test("i18n: race strings complete EN+ID, same key sets", () => {
  const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith("race"));
  assert.equal(keys.length, 11); // +raceCancelled (SISIR21)
  for (const k of keys) {
    assert.ok(STRINGS.en[k].length > 20, `en ${k}`);
    assert.ok(STRINGS.id[k].length > 20, `id ${k}`);
  }
});

test("wiring: claim page gates start/commit/reveal fresh, index refund gated", () => {
  const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  assert.match(claim, /await freshGate\('start'\); \/\/ before wallet creation \/ activation spend/);
  assert.match(claim, /await freshGate\('commit'\);/);
  assert.match(claim, /await freshGate\('reveal',pending\?\.commitLedger/);
  assert.match(claim, /getOnChain\(frag\.claimId,contractId\),S\.latestLedger\(\)/);
  assert.match(claim, /gate0\.reason==='too-late-to-start'/);
  // start gate runs before activation wallet use in claimTestnet
  assert.ok(claim.indexOf("freshGate('start')") <
    claim.indexOf("localWalletFromSeed(activationSeedHex)"));
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(index, /claimRaceGate\(\{status:chain\?\.status/);
  assert.match(index, /Recipient can still claim until ledger/);
});
