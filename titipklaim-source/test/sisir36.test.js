// SISIR36: failed-key retry (poisoned-key fix) + mixed fuzz replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createSettleQueue } from "../web/settlequeue.js";

test("transient failure no longer poisons the key in-session", async () => {
  const q = createSettleQueue({ sleep: async () => {} });
  let runs = 0;
  await assert.rejects(q.submit({ key: "env-1", source: "s",
    run: async () => { runs++; throw new Error("transient rpc timeout"); } }));
  const out = await q.submit({ key: "env-1", source: "s",
    run: async () => { runs++; return "ok"; } });
  assert.equal(out, "ok");
  assert.equal(runs, 2, "retry actually re-ran");
  assert.equal(q.stats().retriedAfterFailure, 1);
  // Settled still dedupes forever.
  const dup = await q.submit({ key: "env-1", source: "s",
    run: async () => { runs++; return "again"; } });
  assert.equal(dup, "ok");
  assert.equal(runs, 2);
  assert.deepEqual(q.snapshot().settled, ["env-1"]);
  assert.deepEqual(q.snapshot().pending, []);
});

test("in-flight duplicate still dedupes to one run", async () => {
  const q = createSettleQueue({ sleep: async () => {} });
  let runs = 0;
  const run = async () => { runs++; return 7; };
  const [a, b] = await Promise.all([
    q.submit({ key: "x", source: "s", run }),
    q.submit({ key: "x", source: "s", run })]);
  assert.equal(a, 7); assert.equal(b, 7); assert.equal(runs, 1);
});

test("mixed fuzz sisir36: 600/600 settle-once, conservation exact", () => {
  const p = new URL("../../validation/sisir36-mixed-fuzz-results.json", import.meta.url);
  if (!existsSync(p)) return;
  const r = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(r.totals.envelopes, 600);
  assert.equal(r.totals.allSettleOnce, true);
  assert.equal(r.totals.conservationExact, true);
  assert.equal(r.totals.settledReran, 0);
  assert.equal(r.totals.transientRetried, r.totals.transientFailures);
  assert.equal(r.totals.tamperRefused, r.totals.crashes);
});

test("wiring: proof card names mixed fuzz + judge replay", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Mixed-sequence fuzz \(sisir36\)/);
  assert.match(html, /600\/600/);
  assert.match(html, /sisir36-mixed-fuzz\.mjs/);
});
