// SISIR46 reviewer self-run bundle (panel DO-FIRST sisir45).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("bundle plan: checksummed, extract-run, not published", async () => {
  const m = await import("../tools/reviewer-bundle.mjs");
  const plan = m.bundlePlan();
  assert.equal(plan.bundle, "titipklaim-reviewer-bundle.tar.gz");
  assert.ok(plan.reviewerRuns.some((r) => r.includes("sha256sum -c")));
  assert.match(plan.surface, /NOT published/);
  assert.match(plan.surface, /NOT stellar-core\/RPC\/live/);
  const src = read("tools/reviewer-bundle.mjs");
  assert.match(src, /tamperDetected/);
  assert.match(src, /SECRET HITS, refusing to pack/);
});
test("wiring: Makefile/npm/proof/README/label-gate section", () => {
  assert.match(read("Makefile"),
    /^reviewer-bundle:\n\tnode tools\/reviewer-bundle\.mjs/m);
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts["reviewer-bundle"], /reviewer-bundle/);
  assert.match(read("web/proof.html"),
    /Reviewer self-run bundle \(sisir46\)/);
  assert.match(read("README.md"), /reviewer-bundle/);
  assert.match(read("tools/label-gate.mjs"), /id: "sisir46"/);
});
test("artifact: secret scan 0, checksums + tamper + extract-run", () => {
  const p = new URL("../../validation/sisir46-reviewer-bundle.json",
    import.meta.url);
  assert.ok(existsSync(p));
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.secretHits.length, 0);
  assert.match(a.surface, /NOT published/);
  if (a.provisional !== true) {
    assert.equal(a.allPass, true);
    assert.equal(a.extract.tamperDetected, true);
    assert.equal(a.extract.checksumsOk, a.extract.checksumsTotal);
    assert.ok(a.extract.jsTestsPass >= 275);
    assert.equal(a.extract.jsTestsFail, 0);
    assert.ok(a.extract.judgeVerifyPass >= 46);
  }
});
