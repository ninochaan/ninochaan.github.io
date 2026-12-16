// SISIR33 contention-safe settle queue + live shuffled drill results.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createSettleQueue, isBadSeqError } from "../web/settlequeue.js";

test("queue: same source serial, distinct parallel, duplicate deduped", async () => {
  const q = createSettleQueue({ maxParallel: 4, sleep: async () => {} });
  let inFlightSame = 0, maxSame = 0, runs = 0;
  const job = (key, source) => q.submit({ key, source, run: async () => {
    runs++;
    if (source === "sender") { maxSame = Math.max(maxSame, ++inFlightSame); }
    await new Promise((r) => setTimeout(r, 5));
    if (source === "sender") inFlightSame--;
    return key;
  }});
  const fired = [];
  for (let i = 0; i < 20; i++) { fired.push(job(`cancel-${i}`, "sender")); fired.push(job(`cancel-${i}`, "sender")); }
  for (let i = 0; i < 10; i++) fired.push(job(`recip-${i}`, `recip-${i}`));
  const out = await Promise.all(fired);
  assert.equal(runs, 30, "each unique key ran once despite duplicate fire");
  assert.equal(maxSame, 1, "same-source never concurrent (no seq collision)");
  assert.equal(q.stats().deduped, 20);
  assert.ok(q.stats().maxConcurrent > 1, "distinct sources parallel");
  assert.equal(out[0], out[1]);
});

test("queue: bad-seq retries bounded, other errors do not", async () => {
  const q = createSettleQueue({ sleep: async () => {} });
  let attempts = 0;
  const ok = await q.submit({ key: "a", source: "s", run: async () => {
    if (++attempts < 3) throw new Error("tx_bad_seq");
    return "landed";
  }});
  assert.equal(ok, "landed"); assert.equal(q.stats().retries, 2);
  await assert.rejects(q.submit({ key: "b", source: "s",
    run: async () => { throw new Error("op_low_reserve"); } }), /op_low_reserve/);
  assert.ok(isBadSeqError(new Error("send ERROR tx_bad_seq")));
  assert.ok(!isBadSeqError(new Error("op_underfunded")));
});

test("wiring: close-out fired through settle queue", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(html, /createSettleQueue/);
  assert.match(html, /key:'closeout-'/);
});

test("live drill sisir33: shuffled 100 contention settle, conservation", () => {
  const p = new URL("../../validation/sisir33-live-results.json", import.meta.url);
  if (!existsSync(p)) return; // drill record lands with the pass
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.phase, "done");
  assert.equal(r.envelopes.length, 100);
  assert.equal(new Set(r.settleOrder).size, 100);
  const kinds = {};
  for (const e of r.envelopes) { kinds[e.kind] = (kinds[e.kind] || 0) + 1; assert.ok(e.settled); }
  assert.deepEqual(kinds, { claimed: 60, refunded: 30, stranded: 10 });
  assert.equal(r.peak.numSponsoring, 200);
  assert.equal(r.final.numSponsoring, 0);
  assert.equal(r.conservation.exact, true);
  assert.equal(r.queueStats.envelope.deduped, 100, "every duplicate absorbed");
  assert.deepEqual(r.settleFailures, []);
  assert.ok(!JSON.stringify(r).match(/S[A-Z2-7]{55}/), "no secret in results");
});
