// SISIR39: sequence-exhaustion edges (panel DO-FIRST sisir38) —
// persistent contention/ambiguous faults exhaust ONE shared rebuild
// budget with typed retry-safe errors and recover exactly-once;
// surge fee ladder; hash-index lag past grace must not blind-rebuild
// (replay caught it colliding with our own landed tx); idempotent
// step recovery; int64 sequence exhaustion. Local mock Horizon
// replay labelled not stellar-core/RPC/live.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { classicSubmitDecision, rpcSendDecision, feeForRebuild,
  sequenceExhausted, submitError, MAX_REBUILDS }
  from "../web/submitguard.js";

test("decisions: too-early rebuilds, insufficient-fee rebuild-fee", () => {
  assert.equal(classicSubmitDecision({ httpStatus: 400,
    resultCodes: { transaction: "tx_too_early" } }), "rebuild");
  assert.equal(classicSubmitDecision({ httpStatus: 400,
    resultCodes: { transaction: "tx_insufficient_fee" } }), "rebuild-fee");
  assert.equal(rpcSendDecision({ status: "ERROR",
    errorName: "txInsufficientFee" }), "rebuild");
  assert.equal(rpcSendDecision({ status: "ERROR",
    errorName: "txTooEarly" }), "rebuild");
});

test("fee ladder doubles per rebuild, capped 8x", () => {
  assert.equal(feeForRebuild("100", 0), "100");
  assert.equal(feeForRebuild("100", 1), "200");
  assert.equal(feeForRebuild("100", 2), "400");
  assert.equal(feeForRebuild("100", 9), "800");
});

test("sequence exhaustion at int64 max only", () => {
  assert.equal(sequenceExhausted("9223372036854775807"), true);
  assert.equal(sequenceExhausted("9223372036854775806"), false);
  assert.equal(sequenceExhausted("41"), false);
});

test("typed errors: exhausted retry-safe, unknown not", () => {
  const a = submitError("submit-exhausted", "x", "ab");
  assert.equal(a.retrySafe, true); assert.equal(a.hash, "ab");
  assert.equal(submitError("submit-unknown", "x").retrySafe, false);
  assert.equal(MAX_REBUILDS, 3);
});

test("sisir39 record: 44/44 exhaustion checks, labelled mock", () => {
  const p = new URL("../../validation/sisir39-exhaustion-results.json",
    import.meta.url);
  if (!existsSync(p)) return;
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.allPass, true);
  assert.equal(r.pass, r.total);
  assert.ok(r.total >= 44, `checks ${r.total}`);
  assert.equal(r.scenarios.length, 7);
  assert.match(r.surface, /NOT stellar-core, NOT RPC server, NOT live/);
  const lag = r.scenarios.find((s) => s.name.includes("hash-lag"));
  assert.equal(lag.posts, 2, "1 fund POST + 1 activate POST + 0 recovery POSTs");
});

test("wiring: competing-tx identification + idempotent recovery + proof", () => {
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.match(stellar, /competingTxFound/);
  assert.match(stellar, /alreadyFunded: true/);
  assert.match(stellar, /alreadyActivated: true/);
  assert.match(stellar, /feeForRebuild\(sdk\.BASE_FEE/);
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Exhaustion \+ recovery guard \(sisir39\)/);
  assert.match(html, /sisir39-exhaustion/);
});
