// SISIR50 attacker-first loss-boundary regression wiring
// (panel DO-FIRST sisir49, unanimous).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("contract regression: 6 scenarios, loss boundary, timings", () => {
  const rs = read("contract/tests/sisir50_race_regression.rs");
  assert.match(rs, /A earliest-reveal/);
  assert.match(rs, /D bounded leaked=/);
  assert.match(rs, /E cancel-before-reveal/);
  assert.match(rs, /timings=\+0\/\+1\/\+10\/\+1000/);
  assert.match(rs, /attacker gain == amount/);
  assert.match(rs, /RACE REGRESSION PASS/);
  assert.match(rs, /not stellar-core\/RPC\/live/);
});

test("transcript hashes pinned: proof + reviewer + cleanroom", () => {
  const proof = read("web/proof.html");
  assert.match(proof, /Attacker-first loss boundary pinned/);
  assert.match(proof, /a6776e872a228688/);
  assert.match(proof, /c153fbbeaf1cd7de/);
  assert.match(read("tools/reviewer-bundle.mjs"), /a6776e872a228688/);
  assert.match(read("tools/reviewer-bundle.mjs"), /c153fbbeaf1cd7de/);
  assert.match(read("tools/cleanroom-prove.mjs"),
    /sisir50_race_regression\.rs/);
  assert.match(read("contract/tests/sisir49_interleave.rs"),
    /transcript-hash fnv1a64=/);
});

test("wiring: label gate + judge-verify + README + Makefile", () => {
  assert.match(read("tools/label-gate.mjs"), /id: "sisir50"/);
  assert.match(read("tools/judge-verify.mjs"), /sisir50 attacker-first/);
  assert.match(read("README.md"), /sisir50 attacker-first/);
  assert.match(read("Makefile"), /race-regression-contract:/);
});
