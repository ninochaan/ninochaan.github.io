// SISIR40: one-command prove + label gate (panel DO-FIRST sisir39).
// Gate must bite: unlabelled simulated/mock-as-live claims, lost
// section labels and stripped record surfaces all fail; the real
// surfaces pass. Prove wiring pinned (Makefile/npm/proof/README).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { labelGate, loadGateInputs, blocksOf }
  from "../tools/label-gate.mjs";

const appRoot = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("label gate passes on the real judge-facing surfaces", () => {
  const { surfaces, records } = loadGateInputs(appRoot);
  const r = labelGate(surfaces, records);
  assert.deepEqual(r.violations, []);
  assert.equal(r.pass, true);
  assert.ok(r.mockyBlocks >= 10, `mocky blocks ${r.mockyBlocks}`);
});

test("gate bites: simulated surge claimed as live network", () => {
  const { surfaces, records } = loadGateInputs(appRoot);
  const bad = { ...surfaces, "README.md": surfaces["README.md"] +
    "\n\nOur simulated surge stress ran on the live network " +
    "with 300/300 settled exactly once under real congestion.\n" };
  const r = labelGate(bad, records);
  assert.equal(r.pass, false);
  assert.ok(r.violations.some((v) => /live/.test(v)), r.violations.join(";"));
});

test("gate bites: mainnet/production claims injected", () => {
  const { surfaces, records } = loadGateInputs(appRoot);
  for (const claim of ["TitipKlaim is live on mainnet today for everyone.",
                       "This build is production-ready for real users."]) {
    const bad = { ...surfaces,
      "web/index.html": surfaces["web/index.html"] + `<p>${claim}</p>` };
    assert.equal(labelGate(bad, records).pass, false, claim);
  }
});

test("gate bites: sisir39 label stripped from proof section", () => {
  const { surfaces, records } = loadGateInputs(appRoot);
  const bad = { ...surfaces, "web/proof.html":
    surfaces["web/proof.html"].replace(
      "Same local mock Horizon surface as\nsisir38 (labelled mock — not stellar-core, not an RPC server, not\nlive network)",
      "Same Horizon surface as sisir38") };
  const r = labelGate(bad, records);
  assert.equal(r.pass, false);
  assert.ok(r.violations.some((v) => /sisir39/.test(v)), r.violations.join(";"));
});

test("gate bites: record surface label stripped / record missing", () => {
  const { surfaces, records } = loadGateInputs(appRoot);
  const stripped = { ...records,
    "sisir39-exhaustion-results.json":
      { ...records["sisir39-exhaustion-results.json"], surface: "Horizon" } };
  assert.equal(labelGate(surfaces, stripped).pass, false);
  const missing = { ...records, "sisir38-submit-guard-results.json": null };
  assert.equal(labelGate(surfaces, missing).pass, false);
});

test("prove wiring: Makefile, npm script, proof + README named", () => {
  assert.match(read("Makefile"), /^prove:\n\tnode tools\/prove\.mjs/m);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.prove, "node tools/prove.mjs");
  assert.match(read("web/proof.html"),
    /One-command prove \+ label gate \(sisir40\)/);
  assert.match(read("README.md"), /make prove/);
  const prove = read("tools/prove.mjs");
  for (const step of ["label-gate", "sisir38-replay", "sisir39-replay",
                      "js-suite", "judge-verify", "prove-artifact.json",
                      "recordDriftOnRegen"])
    assert.ok(prove.includes(step), step);
});

test("prove artifact, when present, is all-pass with fresh counts", () => {
  const p = new URL("../../validation/prove-artifact.json", import.meta.url);
  // Inside `make prove` the artifact is being regenerated; the
  // confirmation verify step asserts it. Standalone, a stale FAIL
  // artifact must fail this test.
  if (!existsSync(p) ||
      process.env.TITIPKLAIM_PROVE_BOOTSTRAP === "1") return;
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.allPass, true);
  assert.equal(a.steps.length, 6);
  assert.ok(a.steps.every((s) => s.ok && s.exit === 0));
  assert.match(a.surface, /NOT stellar-core\/RPC\/live/);
});
