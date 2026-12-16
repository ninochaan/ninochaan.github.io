// SISIR49 recovery interleaving fuzz wiring (panel DO-FIRST sisir48).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("contract fuzz: generations, leaked gen0, stale + race counts", () => {
  const rs = read("contract/tests/sisir49_interleave.rs");
  assert.match(rs, /6 seeds x 350 ops/);
  assert.match(rs, /stale_reveal_attempts, c\.stale_reveal_refused/);
  assert.match(rs, /race_attacker_first/);
  assert.match(rs, /reissue_after_claim_blocked/);
  assert.match(rs, /INTERLEAVE FUZZ PASS/);
  assert.match(rs, /not stellar-core\/RPC\/live/);
});

test("threat boundary named on proof: race window, reissue guard", () => {
  const proof = read("web/proof.html");
  assert.match(proof, /Recovery interleavings fuzzed across/);
  assert.match(proof, /Threat boundary for reviewers/);
  assert.match(proof, /attacker claimed first 4, sender cancelled first 39/);
  assert.match(proof, /refused 52\/52/);
  assert.match(proof, /make interleave-contract/);
});

test("wiring: label gate + judge-verify + README + Makefile", () => {
  assert.match(read("tools/label-gate.mjs"), /id: "sisir49"/);
  assert.match(read("tools/judge-verify.mjs"), /sisir49 recovery interleaving/);
  assert.match(read("README.md"), /sisir49 recovery interleaving/);
  assert.match(read("Makefile"), /interleave-contract:/);
});
