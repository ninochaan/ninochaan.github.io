// SISIR5: independent batch deadline + trial expiry + bulk refund desk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEADLINE_OPTIONS, deadlineOption, expiryLedgerFor, deadlineAtFor,
  isRefundEligible, planBulkRefund, bulkRefundSummary,
  CONTRACT_MIN_DURATION, CONTRACT_MAX_DURATION } from "../web/expiry.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("deadline options: ledger math inside contract bounds, trial labelled", () => {
  assert.equal(deadlineOption("2m").ledgers, 24);
  assert.equal(deadlineOption("2m").seconds, 120);
  assert.equal(deadlineOption("2m").trial, true);
  assert.match(deadlineOption("2m").label, /testnet trial/);
  assert.equal(deadlineOption("1h").ledgers, 720);
  assert.equal(deadlineOption("7d").ledgers, 120_960); // old default unchanged
  assert.equal(deadlineOption("30d").ledgers, CONTRACT_MAX_DURATION);
  for (const o of DEADLINE_OPTIONS) {
    assert.ok(o.ledgers >= CONTRACT_MIN_DURATION, o.value);
    assert.ok(o.ledgers <= CONTRACT_MAX_DURATION, o.value);
    assert.equal(deadlineOption(o.value).seconds, o.ledgers * 5);
  }
  assert.equal(DEADLINE_OPTIONS.filter((o) => o.trial).length, 1);
  assert.throws(() => deadlineOption("90d"), /unknown deadline/);
  assert.throws(() => deadlineOption(""), /unknown deadline/);
});

test("expiry ledger + wall-clock deadline agree", () => {
  assert.equal(expiryLedgerFor("2m", 1_000_000), 1_000_024);
  assert.equal(expiryLedgerFor("7d", 100), 121_060);
  assert.equal(deadlineAtFor("1h", 1_700_000_000_000), 1_700_000_000_000 + 3_600_000);
  assert.equal(deadlineAtFor("2m", 0), 120_000);
});

test("refund eligibility: strictly past expiry, open only, ledger required", () => {
  const row = { id: 1, amount: "3", status: "open", expiryLedger: 500 };
  assert.equal(isRefundEligible(row, 500), false); // contract: sequence > expiry
  assert.equal(isRefundEligible(row, 501), true);
  assert.equal(isRefundEligible({ ...row, status: "claimed" }, 999), false);
  assert.equal(isRefundEligible({ ...row, status: "refunded" }, 999), false);
  assert.equal(isRefundEligible({ id: 2, amount: "1", status: "open" }, 999), false);
  assert.equal(isRefundEligible(null, 999), false);
});

test("bulk plan: totals, activation count, skip reasons", () => {
  const rows = [
    { id: 1, amount: "3", status: "open", expiryLedger: 100, activationAddress: "GA" },
    { id: 2, amount: "2.5", status: "open", expiryLedger: 200, activationAddress: "GB" },
    { id: 3, amount: "9", status: "open", expiryLedger: 10_000 },
    { id: 4, amount: "9", status: "claimed", expiryLedger: 100 },
    { id: 5, amount: "9", status: "open" },
  ];
  const p = planBulkRefund(rows, 201);
  assert.equal(p.count, 2);
  assert.deepEqual(p.eligible.map((r) => r.id), [1, 2]);
  assert.equal(p.totalXlm, "5.5");
  assert.equal(p.activationCount, 2);
  assert.deepEqual(p.skipped, { notOpen: 1, notExpired: 1, noLedger: 1 });
  assert.equal(planBulkRefund([], 201).count, 0);
  assert.equal(planBulkRefund(rows, 200).count, 1); // #2 at boundary not yet
});

test("bulk summary: refunded/already/failed, activation pending named", () => {
  const s = bulkRefundSummary([
    { id: 1, amount: "3", outcome: "refunded", activationAddress: "GA" },
    { id: 2, amount: "2", outcome: "refunded" },
    { id: 3, amount: "9", outcome: "already", activationAddress: "GC" },
    { id: 4, amount: "9", outcome: "failed", activationAddress: "GD" },
  ]);
  assert.deepEqual(s.counts, { refunded: 2, already: 1, failed: 1 });
  assert.equal(s.refundedXlm, "5");
  assert.equal(s.activationPending, 1); // only refunded rows owe a reclaim
  assert.equal(s.done, false);
  assert.equal(bulkRefundSummary([{ id: 1, amount: "1", outcome: "refunded" }]).done, true);
});

test("wiring: batch deadline independent, no silent single-send inheritance", () => {
  const index = read("../web/index.html");
  assert.match(index, /id="deadline-single"/);
  assert.match(index, /id="deadline-batch"/);
  assert.match(index, /batch has its own deadline/);
  assert.ok(!index.includes("$('days')"), "old shared days select must be gone");
  assert.match(index, /expiryLedgerFor\(dl,now\)/);
  assert.equal(index.split("expiryLedgerFor(dl,now)").length - 1, 2); // single + batch
  assert.match(index, /deadline \$\{deadlineOption\(\$\('deadline-batch'\)\.value\)\.label\}/);
  // Trial option present in both selects, never selected by default.
  assert.equal(index.split('value="2m"').length - 1, 2);
  assert.ok(!/value="2m" selected/.test(index));
  assert.equal(index.split('value="7d" selected').length - 1, 2);
});

test("wiring: bulk refund re-reads chain, saves per row, names activation", () => {
  const index = read("../web/index.html");
  assert.match(index, /id="bulk-refund"/);
  assert.match(index, /planBulkRefund\(loadSent\(\),now\)/);
  const handler = index.slice(index.indexOf("$('bulk-refund').onclick"));
  assert.ok(handler.indexOf("getOnChain(row.id,rowContract(row))") < handler.indexOf("refundOnChain(wallet,row.id,rowContract(row))"),
    "chain status re-read before sending refund");
  assert.match(handler, /r\.status='refunded';r\.refundTx=res\.hash;saveSent\(sent\)/);
  assert.match(handler, /activation leftover\(s\) still reclaimable per row/);
  assert.match(index, /past deadline — refund open/);
});
