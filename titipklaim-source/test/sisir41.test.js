// SISIR41 clean-room prove (panel DO-FIRST sisir40): regenerated
// files start absent, env scrubbed, wiring pinned, artifact honest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { cleanroomPlan, REGENERATED, HASHED }
  from "../tools/cleanroom-prove.mjs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("plan: prove outputs start absent, proxy env scrubbed", () => {
  const plan = cleanroomPlan();
  for (const f of ["validation/prove-artifact.json",
    "validation/sisir38-submit-guard-results.json",
    "validation/sisir39-exhaustion-results.json",
    "validation/cleanroom-artifact.json"])
    assert.ok(REGENERATED.includes(f), f);
  assert.ok(plan.envScrubbed.includes("https_proxy"));
  assert.ok(plan.excludes.includes("app/contract/target"));
  assert.ok(HASHED.includes("app/tools/cleanroom-prove.mjs"));
});

test("wiring: Makefile, npm, proof + README named", () => {
  assert.match(read("Makefile"),
    /^prove-cleanroom:\n\tnode tools\/cleanroom-prove\.mjs/m);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["prove-cleanroom"],
    "node tools/cleanroom-prove.mjs");
  assert.match(read("web/proof.html"), /Clean-room prove \(sisir41\)/);
  assert.match(read("README.md"), /prove-cleanroom/);
});

test("cleanroom artifact, when present, is all-pass with hashes", () => {
  const p = new URL("../../validation/cleanroom-artifact.json",
    import.meta.url);
  if (!existsSync(p) ||
      process.env.TITIPKLAIM_PROVE_BOOTSTRAP === "1") return;
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.allPass, true);
  assert.equal(a.absentBefore.length, 5);
  assert.equal(a.regeneratedPresent.length, 4);
  assert.ok(a.hashMatch.every((h) => h.match));
  assert.match(a.surface, /NOT stellar-core\/RPC\/live/);
});
