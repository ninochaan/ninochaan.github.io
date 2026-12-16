// SISIR30 pooled-180 skew verdict + one-tap recount + claim retired.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wilson, binomP, skewVerdict } from "../web/racestats.js";
import { POOLED_CLAIM, POOLED_CLAIMED, POOLED_REVEAL_WINS, recount } from "../web/recount.js";

test("racestats: known Wilson CIs and exact binomial p-values", () => {
  const w = wilson(31, 61); // sisir29 pooled, published CI 38.6-62.9
  assert.ok(Math.abs(w.lo - 0.386) < 0.001 && Math.abs(w.hi - 0.629) < 0.001);
  assert.ok(Math.abs(wilson(90, 180).lo - 0.428) < 0.001);
  assert.ok(Math.abs(binomP(14, 20) - 0.1153) < 0.001);
  assert.ok(Math.abs(binomP(90, 180) - 1) < 1e-9);
  assert.equal(skewVerdict(31, 61).coversHalf, true);
  assert.equal(skewVerdict(140, 180).coversHalf, false); // detector can fire
});

test("pooled claim: 180 pairs, 360 unique hashes, cells sum to 180", () => {
  assert.equal(POOLED_CLAIM.length, 180);
  assert.equal(new Set(POOLED_CLAIM.flatMap((r) => [r[2], r[4]])).size, 360);
  assert.equal(POOLED_CLAIMED.trials, 180);
  const cells = ["EQ", "RF", "CF"].map((c) => POOLED_CLAIMED[c].reveal + POOLED_CLAIMED[c].cancel);
  assert.deepEqual(cells, [21, 80, 79]); // EQ21 + RF(20+60) + CF(20+59)
  assert.equal(["EQ", "RF", "CF"].reduce((a, c) => a + POOLED_CLAIMED[c].reveal, 0),
    POOLED_REVEAL_WINS);
});

test("pooled recount re-derives verdict; tamper caught", () => {
  const chain = new Map();
  for (const [cell, nameA, hashA, nameB, hashB, winner] of POOLED_CLAIM) {
    chain.set(hashA, { successful: winner === nameA, ledger: 100, maxFee: 615000 });
    chain.set(hashB, { successful: winner === nameB, ledger: 100, maxFee: 615000 });
  }
  const claimed = { ...POOLED_CLAIMED, sameLedger: 180 };
  const r = recount(POOLED_CLAIM, chain, claimed);
  assert.equal(r.oneWinner, 180);
  assert.equal(r.countsMatch, true);
  const wins = Object.values(r.winners).reduce((a, c) => a + (c.reveal || 0), 0);
  assert.equal(wins, POOLED_REVEAL_WINS);
  const tampered = new Map(chain);
  const f = POOLED_CLAIM[0];
  tampered.set(f[2], { ...tampered.get(f[2]), successful: !tampered.get(f[2]).successful });
  tampered.set(f[4], { ...tampered.get(f[4]), successful: !tampered.get(f[4]).successful });
  assert.equal(recount(POOLED_CLAIM, tampered, claimed).countsMatch, false);
});

test("wiring: one-tap + pooled card, no live skew claim anywhere judge-facing", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /id="all-go"/);
  assert.match(html, /id="pooled-go"/);
  assert.match(html, /skew claim retired/);
  assert.doesNotMatch(html, /skew survives|not fee-caused|Why reveal skews/);
  const js = readFileSync(new URL("../web/recount.js", import.meta.url), "utf8");
  assert.doesNotMatch(js, /Why reveal skews|consistent with fee-bid ordering/);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.doesNotMatch(readme, /reveal skew not fee-caused|fee-bid\n?\s*skew/);
});
