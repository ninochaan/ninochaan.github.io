// SISIR32 live 100-envelope sponsor-reserve exhaustion drill (testnet).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const results = JSON.parse(readFileSync(
  new URL("../../validation/sisir32-live-results.json", import.meta.url), "utf8"));

test("live drill: exact 541 start, peak lock, settle mix, conservation", () => {
  assert.equal(results.startBalanceStroops, "5410000000");
  assert.equal(results.capacityAt541.maxEnvelopes, 100);
  assert.equal(results.capacityAt541.shortfallFor101stXlm, "5.4");
  assert.equal(results.peak.numSponsoring, 200);
  assert.equal(results.peak.minStroops, "1010000000");
  assert.equal(results.peak.balanceAboveMin, true);
  const e = results.envelopes;
  assert.equal(e.length, 100);
  assert.equal(e.filter((x) => x.revealTx).length, 60);
  assert.equal(e.filter((x) => x.cancelTx).length, 40);
  assert.equal(e.filter((x) => x.rescueTx).length, 10);
  assert.equal(Math.min(...e.map((x) => x.claimId)), 310);
  assert.equal(Math.max(...e.map((x) => x.claimId)), 409);
  assert.equal(results.final.numSponsoring, 0);
  assert.equal(results.conservation.exact, true);
  assert.equal(results.conservation.accountedStroops, "5410000000");
  // No secrets in the published results record.
  assert.ok(!JSON.stringify(results).match(/"secret"|Secret|S[A-Z2-7]{55}/));
});

test("wiring: proof card carries live drill, not offline-only claim", () => {
  const proof = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(proof, /100 envelopes live on testnet/);
  assert.match(proof, /num_sponsoring=<b>200<\/b>/);
  assert.match(proof, /conservation exact/);
  assert.doesNotMatch(proof, /Offline exact-stroop stress/);
});
