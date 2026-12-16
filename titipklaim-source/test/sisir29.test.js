// SISIR29 firing-order isolation claim + recount + skew downgrade wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ORDER_CLAIM, ORDER_CLAIMED, recount } from "../web/recount.js";

test("order claim: 40 pairs, 80 unique hashes, cells 20/20", () => {
  assert.equal(ORDER_CLAIM.length, 40);
  assert.equal(new Set(ORDER_CLAIM.flatMap((r) => [r[2], r[4]])).size, 80);
  assert.deepEqual(ORDER_CLAIMED, { trials: 40, sameLedger: 33, maxLedgerGap: 8,
    RF: { reveal: 9, cancel: 11 }, CF: { reveal: 8, cancel: 12 } });
});

test("order recount re-derives cells; tamper caught", () => {
  const chain = new Map();
  for (const [cell, nameA, hashA, nameB, hashB, winner] of ORDER_CLAIM) {
    chain.set(hashA, { successful: winner === nameA, ledger: 100, maxFee: 615000 });
    chain.set(hashB, { successful: winner === nameB, ledger: 100, maxFee: 615000 });
  }
  const r = recount(ORDER_CLAIM, chain, ORDER_CLAIMED);
  assert.equal(r.oneWinner, 40);
  assert.equal(r.countsMatch, true);
  assert.equal(r.winners.RF.reveal, 9);
  assert.equal(r.winners.CF.reveal, 8);
  const tampered = new Map(chain);
  const first = ORDER_CLAIM[0];
  tampered.set(first[2], { ...tampered.get(first[2]), successful: !tampered.get(first[2]).successful });
  tampered.set(first[4], { ...tampered.get(first[4]), successful: !tampered.get(first[4]).successful });
  const t = recount(ORDER_CLAIM, tampered, ORDER_CLAIMED);
  assert.equal(t.countsMatch, false);
  assert.ok(t.mismatches.length >= 1);
});

test("wiring: order card + skew downgrade on proof page", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /id="order-go"/);
  assert.match(html, /did not replicate/);
  assert.match(html, /84\/180/); // sisir30 pooled verdict supersedes 31/61
  assert.match(html, /9\/11/);
  assert.match(html, /8\/12/);
});
