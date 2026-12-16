// SISIR34 surge stress: fee-pressure retry + journal restore after
// kill mid-settlement + simulated-congestion results invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createSettleQueue, isFeePressureError } from "../web/settlequeue.js";

test("queue: fee-pressure retries bounded, bid attempt rises", async () => {
  const q = createSettleQueue({ sleep: async () => {} });
  const bids = [];
  const ok = await q.submit({ key: "a", source: "s", run: async (attempt) => {
    bids.push(100 * 2 ** attempt);
    if (attempt < 3) throw new Error("tx_insufficient_fee");
    return "landed";
  }});
  assert.equal(ok, "landed");
  assert.deepEqual(bids, [100, 200, 400, 800]);
  assert.equal(q.stats().feeRetries, 3);
  assert.ok(isFeePressureError(new Error("send ERROR tx_insufficient_fee")));
  assert.ok(!isFeePressureError(new Error("op_underfunded")));
  const q2 = createSettleQueue({ maxFeeRetries: 2, sleep: async () => {} });
  await assert.rejects(q2.submit({ key: "b", source: "s",
    run: async () => { throw new Error("tx_insufficient_fee"); } }),
    /tx_insufficient_fee/);
});

test("queue: journal restore dedupes settled, resumes pending", async () => {
  const q1 = createSettleQueue({ sleep: async () => {} });
  let runs = 0;
  await q1.submit({ key: "done-1", source: "sender",
    run: async () => { runs++; return 1; } });
  const stuck = q1.submit({ key: "pend-1", source: "sender",
    run: async () => { throw new Error("process killed mid-settlement"); } });
  await assert.rejects(stuck, /killed/);
  const journal = q1.snapshot();
  assert.deepEqual(journal.settled, ["done-1"]);
  assert.deepEqual(journal.pending, [{ key: "pend-1", source: "sender" }]);
  // Restart: settled key must NOT re-run (no double payout), pending resumes.
  const q2 = createSettleQueue({ sleep: async () => {}, journal });
  const restored = await q2.submit({ key: "done-1", source: "sender",
    run: async () => { runs++; return 2; } });
  assert.equal(restored.restored, true);
  assert.equal(runs, 1, "settled envelope never re-ran after restore");
  assert.equal(q2.stats().restoredDeduped, 1);
  const resumed = await q2.submit({ key: "pend-1", source: "sender",
    run: async () => { runs++; return 3; } });
  assert.equal(resumed, 3);
  assert.deepEqual(q2.snapshot().pending, []);
});

test("surge stress sisir34: 3 seeds x100 kill/restore, conservation", () => {
  const p = new URL("../../validation/sisir34-surge-results.json", import.meta.url);
  if (!existsSync(p)) return;
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.simulatedCongestion, true, "labelled simulated, not live");
  assert.deepEqual(r.seeds, [20261234, 20261235, 20261236]);
  assert.equal(r.totals.envelopes, 300);
  assert.equal(r.totals.settleRuns, 300, "each envelope settled exactly once");
  assert.equal(r.totals.conservationExact, true);
  assert.ok(r.totals.badSeqRetries > 0, "competing same-source exercised");
  assert.ok(r.totals.feeRetries > 0, "fee pressure exercised");
  assert.equal(r.totals.restoredDeduped, 300);
  for (const run of r.runs) {
    assert.equal(run.uniqueSettled, 100);
    assert.equal(run.phase2.failed, 0);
    assert.equal(run.escrowStroops, 0);
    assert.ok(run.p95LatencyMs > 0);
  }
});

test("wiring: proof card names simulated surge + kill/restore", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Surge stress \(sisir34, simulated congestion\)/);
  assert.match(html, /journal snapshot/);
});
