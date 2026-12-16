// SISIR44 stateful sequence fuzzing (panel DO-FIRST sisir43).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("seqfuzz: interleaved ops + invariants after every op", () => {
  const rs = read("contract/tests/sisir44_seqfuzz.rs");
  assert.match(rs, /check_invariants\(&claims/);
  assert.match(rs, /I1 escrow != sum\(Open\)/);
  assert.match(rs, /I3 attacker extracted value/);
  assert.match(rs, /exactly one payout/);
  assert.match(rs, /NOT stellar-core\/RPC\/live/);
});
test("wiring: Makefile, npm, proof + README named", () => {
  assert.match(read("Makefile"),
    /^seqfuzz-contract:\n\tcd contract && cargo test/m);
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts["seqfuzz-contract"], /sisir44_seqfuzz/);
  assert.match(read("web/proof.html"),
    /Stateful sequence fuzzing \(sisir44\)/);
  assert.match(read("README.md"), /seqfuzz-contract/);
});
test("artifact: 292 claims, 1792 checks, escrow 0, labelled", () => {
  const p = new URL("../../validation/sisir44-seqfuzz-results.json",
    import.meta.url);
  assert.ok(existsSync(p));
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.allInvariantsHeld, true);
  assert.equal(a.claims, 292);
  assert.equal(a.invariantChecks, 1792);
  assert.equal(a.predictedRefusals, 1269);
  assert.equal(a.attackerBalance, 0);
  assert.equal(a.escrowAfter, 0);
  assert.match(a.surface, /NOT stellar-core/);
});
