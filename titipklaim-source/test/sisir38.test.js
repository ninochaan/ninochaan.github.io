// SISIR38: submit guard — sequence conflict + ambiguous timeout on
// the sponsored fresh-wallet flow (panel DO-FIRST sisir37; local
// mock Horizon replay, labelled — stellar-cli/docker absent, so no
// stellar-core/RPC server; real client code + vendored SDK).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { classicSubmitDecision, reconcileDecision, rpcSendDecision }
  from "../web/submitguard.js";

test("classic decision: bad-seq/expired rebuild, op failure rejected, 5xx ambiguous", () => {
  assert.equal(classicSubmitDecision({ httpStatus: 200 }), "landed");
  assert.equal(classicSubmitDecision({ httpStatus: 400,
    resultCodes: { transaction: "tx_bad_seq" } }), "rebuild");
  assert.equal(classicSubmitDecision({ httpStatus: 400,
    resultCodes: { transaction: "tx_too_late" } }), "rebuild");
  assert.equal(classicSubmitDecision({ httpStatus: 400,
    resultCodes: { transaction: "tx_failed",
      operations: ["op_success", "op_already_exists"] } }), "rejected");
  assert.equal(classicSubmitDecision({ httpStatus: 500 }), "ambiguous");
  assert.equal(classicSubmitDecision({ httpStatus: 504,
    resultCodes: null }), "ambiguous");
});

test("reconcile: hash found wins; consumed seq needs grace; expiry proves not-landed", () => {
  const base = { txSeq: 42n, maxTimeSec: 2000, gracePolls: 3 };
  assert.equal(reconcileDecision({ ...base, txFound: true,
    txSuccessful: true, accountSeq: 42n, nowSec: 3000 }), "landed");
  assert.equal(reconcileDecision({ ...base, txFound: true,
    txSuccessful: false, accountSeq: 42n, nowSec: 1000 }), "failed-onchain");
  // Sequence consumed but hash not yet visible: ingestion lag must
  // not trigger a double sponsored-create. SISIR39: grace expiry
  // alone never rebuilds — only a positively identified competing
  // tx (same sequence, different hash in account tx list) does.
  assert.equal(reconcileDecision({ ...base, txFound: false,
    accountSeq: 42n, nowSec: 1000, pollsWaited: 1 }), "wait");
  assert.equal(reconcileDecision({ ...base, txFound: false,
    accountSeq: 42n, nowSec: 1000, pollsWaited: 99 }), "wait");
  assert.equal(reconcileDecision({ ...base, txFound: false,
    accountSeq: 42n, nowSec: 1000, pollsWaited: 0,
    competingTxFound: true }), "rebuild");
  // Sequence untouched and timebounds still open: could still land.
  assert.equal(reconcileDecision({ ...base, txFound: false,
    accountSeq: 41n, nowSec: 1000, pollsWaited: 9 }), "wait");
  // Sequence untouched past expiry: provably never landed.
  assert.equal(reconcileDecision({ ...base, txFound: false,
    accountSeq: 41n, nowSec: 2001, pollsWaited: 0 }), "rebuild");
});

test("rpc decision: poll, resend-same, rebuild on txBadSeq, ambiguous on loss", () => {
  assert.equal(rpcSendDecision({ status: "PENDING" }), "poll");
  assert.equal(rpcSendDecision({ status: "DUPLICATE" }), "poll");
  assert.equal(rpcSendDecision({ status: "TRY_AGAIN_LATER" }), "resend-same");
  assert.equal(rpcSendDecision({ status: "ERROR", errorName: "txBadSeq" }), "rebuild");
  assert.equal(rpcSendDecision({ status: "ERROR", errorName: "txInsufficientBalance" }), "rejected");
  assert.equal(rpcSendDecision({}), "ambiguous");
});

test("sisir38 record: 47/47 mock-Horizon checks, labelled not live/RPC", () => {
  const p = new URL("../../validation/sisir38-submit-guard-results.json", import.meta.url);
  if (!existsSync(p)) return;
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.allPass, true);
  assert.equal(r.pass, r.total);
  assert.ok(r.total >= 47, `checks ${r.total}`);
  assert.equal(r.scenarios.length, 7);
  assert.match(r.surface, /NOT stellar-core, NOT RPC server, NOT live/);
  const dropped = r.scenarios.find((s) => s.name.includes("drop-after-apply"));
  assert.equal(dropped.posts, 2, "ambiguous landed: reconciled, never resubmitted");
});

test("wiring: stellar.js uses guard + hex hash; proof card names sisir38", () => {
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.match(stellar, /from "\.\/submitguard\.js"/);
  assert.match(stellar, /reconciled: true/);
  assert.doesNotMatch(stellar, /hash\(\)\.toString\("hex"\)/);
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Sequence-conflict \+ ambiguous-timeout guard \(sisir38\)/);
  assert.match(html, /sisir38-submit-guard/);
});
