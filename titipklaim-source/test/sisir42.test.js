// SISIR42 adversarial PIN/QR abuse walkthrough (panel DO-FIRST).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { runAbuseWalkthrough } from "../tools/abuse-walkthrough.mjs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("abuse corpus: 20/20, hostile refused, legit timed", () => {
  const r = runAbuseWalkthrough();
  assert.equal(r.passed, 20); assert.equal(r.total, 20);
  assert.equal(r.allPass, true);
  assert.match(r.surface, /not live network/);
  assert.ok(r.judgeSteps.length === 5);
});
test("wiring: Makefile, npm, proof + README named", () => {
  assert.match(read("Makefile"),
    /^abuse-walkthrough:\n\tnode tools\/abuse-walkthrough\.mjs/m);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["abuse-walkthrough"],
    "node tools/abuse-walkthrough.mjs");
  assert.match(read("web/proof.html"),
    /Adversarial PIN\/QR abuse walkthrough \(sisir42\)/);
  assert.match(read("README.md"), /abuse-walkthrough/);
});
test("artifact present, all-pass, labelled", () => {
  const p = new URL("../../validation/abuse-walkthrough.json",
    import.meta.url);
  assert.ok(existsSync(p));
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.allPass, true); assert.equal(a.passed, 20);
});
