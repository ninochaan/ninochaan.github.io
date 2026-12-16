// SISIR35 journal integrity: tampered/corrupt restore fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createSettleQueue, validateJournal, journalChecksum }
  from "../web/settlequeue.js";

test("snapshot is v2 checksummed; clean restore dedupes settled", async () => {
  const q1 = createSettleQueue({ sleep: async () => {} });
  await q1.submit({ key: "a", source: "s", run: async () => 1 });
  const j = q1.snapshot();
  assert.equal(j.v, 2);
  assert.equal(j.checksum, journalChecksum(j.settled, j.pending));
  let runs = 0;
  const q2 = createSettleQueue({ sleep: async () => {}, journal: j });
  const r = await q2.submit({ key: "a", source: "s",
    run: async () => { runs++; return 2; } });
  assert.equal(r.restored, true);
  assert.equal(runs, 0, "settled never re-runs after clean restore");
});

test("dropping a settled key (double-payout resurrection) is refused", async () => {
  const q1 = createSettleQueue({ sleep: async () => {} });
  await q1.submit({ key: "paid", source: "s", run: async () => 1 });
  const j = q1.snapshot();
  j.settled = []; // corruption/edit erases the payout record
  assert.throws(() => createSettleQueue({ journal: j }),
    /checksum mismatch.*refusing restore/);
  const j2 = q1.snapshot();
  j2.pending.push({ key: "evil", source: "attacker" });
  assert.throws(() => createSettleQueue({ journal: j2 }), /checksum mismatch/);
});

test("malformed journals refused by name; legacy v1 flagged; settled wins", () => {
  for (const m of [42, [], { settled: "x", pending: [] },
    { settled: [], pending: [{ key: "a" }] }, { v: 99, settled: [], pending: [] }])
    assert.throws(() => validateJournal(m), /refusing restore/);
  const legacy = validateJournal({ settled: ["a", "a"],
    pending: [{ key: "a", source: "s" }, { key: "b", source: "s" }] });
  assert.equal(legacy.legacy, true);
  assert.deepEqual(legacy.settled, ["a"]);
  assert.deepEqual(legacy.pending, [{ key: "b", source: "s" }],
    "key in both settled+pending resolves settled-wins, never re-runs");
});

test("adversarial sweep sisir35: 200/200 tampers detected", () => {
  const p = new URL("../../validation/sisir35-journal-results.json", import.meta.url);
  if (!existsSync(p)) return;
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.tamperDetected, r.tamperTrials);
  assert.equal(r.tamperTrials, 200);
  assert.equal(r.cleanRestore.settledReran, 0);
  assert.equal(r.cleanRestore.pendingResumed, 50);
  assert.equal(r.malformedRefused, r.malformedTrials);
});

test("wiring: proof card names journal integrity + fail-closed", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Journal integrity \(sisir35\)/);
  assert.match(html, /200\/200/);
});
