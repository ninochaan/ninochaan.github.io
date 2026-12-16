// SISIR28 fee-isolation claim + recount + runbook wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FEE_CLAIM, FEE_CLAIMED, recount } from "../web/recount.js";

test("fee claim: 61 pairs, 122 unique hashes, cells 21/20/20", () => {
  assert.equal(FEE_CLAIM.length, 61);
  assert.equal(new Set(FEE_CLAIM.flatMap((r) => [r[2], r[4]])).size, 122);
  assert.deepEqual(FEE_CLAIMED, { trials: 61, sameLedger: 48, maxLedgerGap: 5,
    EQ: { reveal: 14, cancel: 7 }, RH: { reveal: 9, cancel: 11 },
    CH: { reveal: 14, cancel: 6 } });
});

test("fee recount re-derives cells; tamper caught", () => {
  const chain = new Map();
  for (const [cell, nameA, hashA, nameB, hashB, winner] of FEE_CLAIM) {
    chain.set(hashA, { successful: winner === nameA, ledger: 100, maxFee: 315000 });
    chain.set(hashB, { successful: winner === nameB, ledger: 100, maxFee: 1515000 });
  }
  // sameLedger in synthetic chain is 61, not claimed 48: counts must
  // still match per cell and one-winner must hold; pass stays false
  // only on the ledger claim, proving each check is independent.
  const r = recount(FEE_CLAIM, chain, FEE_CLAIMED);
  assert.equal(r.oneWinner, 61);
  assert.equal(r.countsMatch, true);
  assert.equal(r.winners.EQ.reveal, 14);
  assert.equal(r.winners.CH.cancel, 6);
  const tampered = new Map(chain);
  const first = FEE_CLAIM[0];
  tampered.set(first[2], { ...tampered.get(first[2]), successful: !tampered.get(first[2]).successful });
  tampered.set(first[4], { ...tampered.get(first[4]), successful: !tampered.get(first[4]).successful });
  const t = recount(FEE_CLAIM, tampered, FEE_CLAIMED);
  assert.equal(t.countsMatch, false);
  assert.ok(t.mismatches.length >= 1);
});

test("wiring: fee card + 90s runbook on proof page", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /id="fee-go"/);
  assert.match(html, /Verify in 90 seconds/);
  assert.match(html, /14\/7/);
  assert.match(html, /does not buy ordering/); // sisir30: skew claim retired
});
