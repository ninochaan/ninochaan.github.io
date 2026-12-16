import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RACE_CLAIM, CLAIMED, recount } from "../web/recount.js";
const proof = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");

// SISIR27: judge recounts the 60 races from chain; claim embedded,
// verdict re-derived. Tampered chain data must fail loudly.
function fakeChain(claim) {
  const chain = new Map();
  claim.forEach(([pair, nameA, hashA, nameB, hashB, winner], i) => {
    const ledger = 6264200 + i;
    chain.set(hashA, { successful: winner === nameA, ledger, maxFee: 400000 });
    // 3 adjacent-ledger pairs, mirroring the claimed 57/60.
    chain.set(hashB, { successful: winner === nameB,
      ledger: ledger + (i < 3 ? 1 : 0), maxFee: 300000 });
  });
  return chain;
}
test("recount: claim is 60 pairs / 120 unique hashes, counts as claimed", () => {
  assert.equal(RACE_CLAIM.length, 60);
  assert.equal(new Set(RACE_CLAIM.flatMap(r => [r[2], r[4]])).size, 120);
  const r = recount(RACE_CLAIM, fakeChain(RACE_CLAIM));
  assert.equal(r.pass, true, r.mismatches.join("; "));
  assert.equal(r.sameLedger, CLAIMED.sameLedger);
  assert.deepEqual(r.winners["reveal-vs-cancel"], { reveal: 14, cancel: 6 });
});
test("recount: tampered winner and double-success are caught by hash", () => {
  const chain = fakeChain(RACE_CLAIM);
  const [pair, , hashA, , hashB] = RACE_CLAIM[0];
  const a = chain.get(hashA);
  chain.set(hashA, { ...a, successful: !a.successful });
  chain.set(hashB, { ...chain.get(hashB), successful: !a.successful });
  const r = recount(RACE_CLAIM, chain);
  assert.equal(r.pass, false);
  assert.ok(r.mismatches.some(m => m.includes(hashA.slice(0, 8))), r.mismatches.join("; "));
  const missing = recount(RACE_CLAIM, new Map());
  assert.equal(missing.pass, false);
  assert.equal(missing.checked, 0);
});
test("proof: recount card wired, no trust-us framing", () => {
  assert.match(proof, /Don't trust this page — recount the 60 races from chain/);
  assert.match(proof, /id="recount-go"/);
  assert.match(proof, /src="recount\.js"/);
});
