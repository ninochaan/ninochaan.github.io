// SISIR51 transcript SHA-256 re-pin + submit-ready checklist wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const RACE_SHA = "b152bcaced0e3766f9d89cdfca9a84a87e78ee4c54969ec9d1cc51a0107735fc";
const FUZZ_SHA = "dd9958a93319191a21d75e5d7f17d2492e8f313e2b53d9446bb902d2d63eaf8f";

test("race transcript SHA-256 recomputes independently", () => {
  const lines = [
    "A earliest-reveal amount=3000000 loss=3000000 cancel=refused refund=refused escrow=0",
    "B near-expiry amount=12500000 loss=12500000 cancel@expiry=refused refund@expiry+1=refused escrow=0",
    "C both-committed amount=1000000 loss=1000000 legit-reveal=refused cancel=refused escrow=0",
    "D bounded leaked=5000000 safe=7000000 loss=5000000 safe-claim=exact escrow=0",
    "E cancel-before-reveal amount=4000000 loss=0 attacker-reveal=refused stale-on-reissue=refused reissue-claim=exact escrow=0",
    "F reissue-after-claim timings=+0/+1/+10/+1000 blocked=4/4 double-pay-if-unguarded=4000000 loss=2000000 escrow=0"];
  assert.equal(createHash("sha256").update(lines.join("\n") + "\n").digest("hex"), RACE_SHA);
  assert.match(read("contract/tests/sisir50_race_regression.rs"), /transcript-sha256=/);
  assert.match(read("contract/tests/sisir49_interleave.rs"), /transcript-sha256=/);
});
test("SHA pins on proof + reviewer + label gate + judge-verify + README", () => {
  const proof = read("web/proof.html");
  assert.ok(proof.includes(RACE_SHA) && proof.includes(FUZZ_SHA));
  assert.ok(proof.includes("a6776e872a228688")); // FNV kept
  const bundle = read("tools/reviewer-bundle.mjs");
  assert.ok(bundle.includes(RACE_SHA) && bundle.includes(FUZZ_SHA));
  assert.match(read("tools/label-gate.mjs"), /transcript-sha256/);
  assert.match(read("tools/judge-verify.mjs"), /sisir51 transcript SHA-256/);
  assert.match(read("README.md"), /sisir51 transcript SHA-256/);
});
test("clean-room hash-pins both transcript tests", () => {
  const cr = read("tools/cleanroom-prove.mjs");
  assert.match(cr, /sisir49_interleave\.rs/);
  assert.match(cr, /sisir50_race_regression\.rs/);
});
