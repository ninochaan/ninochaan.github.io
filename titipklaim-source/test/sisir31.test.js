// SISIR31 sponsor-reserve exhaustion + shuffle replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planBatch, sponsorCapacity } from "../web/batch.js";
import { recount, POOLED_CLAIM, POOLED_CLAIMED } from "../web/recount.js";

test("planBatch counts sponsor lock + sender reserve (was partway-fail)", () => {
  const rows = [{ stroops: 100_000_000n }, { stroops: 100_000_000n }];
  const p = planBatch(rows, { balanceStroops: 228_000_000n });
  assert.equal(p.spendXlm, "22.8");
  assert.equal(p.sponsorLockXlm, "2");
  assert.equal(p.neededXlm, "25.8");
  assert.equal(p.affordable, false); // exactly-old-quote balance now refused upfront
  assert.equal(planBatch(rows, { balanceStroops: 258_000_000n }).affordable, true);
});

test("sponsorCapacity boundary: N fits exactly, N+1 refused with shortfall", () => {
  const cap = sponsorCapacity({ balanceStroops: 5_410_000_000n, amountStroops: 30_000_000n });
  assert.equal(cap.maxEnvelopes, 100);
  assert.equal(cap.requiredForMaxXlm, "541");
  assert.equal(cap.shortfallForNextXlm, "5.4");
  const tiny = sponsorCapacity({ balanceStroops: 5_410_000_000n, amountStroops: 1_000_000n });
  assert.ok(tiny.maxEnvelopes < cap.maxEnvelopes * 3, "tiny claims carry bigger float+lock");
});

test("shuffle replay: verdict order-invariant, tamper detected", () => {
  const origIdx = new Map(POOLED_CLAIM.map((r, i) => [r[2], i]));
  const chainOf = (claim) => new Map(claim.flatMap(([pair, nA, hA, nB, hB, win]) => {
    const gap = (origIdx.get(hA) ?? 0) >= POOLED_CLAIMED.sameLedger ? 1 : 0;
    return [[hA, { successful: win === nA, ledger: 1000, maxFee: 300000 }],
      [hB, { successful: win === nB, ledger: 1000 + gap, maxFee: 300000 }]]; }));
  let seed = 20261231;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 100; i++) {
    const claim = [...POOLED_CLAIM];
    for (let k = claim.length - 1; k > 0; k--) {
      const j = Math.floor(rnd() * (k + 1)); [claim[k], claim[j]] = [claim[j], claim[k]]; }
    const r = recount(claim, chainOf(claim), POOLED_CLAIMED);
    assert.equal(r.pass, true); assert.equal(r.oneWinner, 180);
  }
  const row = POOLED_CLAIM[0], chain = chainOf(POOLED_CLAIM);
  chain.delete(row[2]);
  assert.equal(recount(POOLED_CLAIM, chain, POOLED_CLAIMED).pass, false);
});

test("wiring: sponsor lock named in batch preview + proof card", () => {
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(index, /sponsor lock/);
  const proof = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(proof, /sponsor-reserve exhaustion/i);
  assert.match(proof, /shuffle/);
});
