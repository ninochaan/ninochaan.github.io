// SISIR43 contract-level abuse execution (panel DO-FIRST sisir42).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("contract abuse test present: 200 guesses + front-run + grief", () => {
  const rs = read("contract/tests/sisir43_abuse.rs");
  assert.match(rs, /for i in 0\.\.200u32/);
  assert.match(rs, /Copied-secret front-run/);
  assert.match(rs, /no lockout/);
  assert.match(rs, /NOT stellar-core RPC/);
});
test("wiring: Makefile, npm, proof + README named", () => {
  assert.match(read("Makefile"),
    /^abuse-contract:\n\tcd contract && cargo test/m);
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts["abuse-contract"], /sisir43_abuse/);
  assert.match(read("web/proof.html"),
    /Contract-level abuse execution \(sisir43\)/);
  assert.match(read("README.md"), /abuse-contract/);
});
test("artifact present, 210/210 refused, labelled", () => {
  const p = new URL("../../validation/sisir43-abuse-results.json",
    import.meta.url);
  assert.ok(existsSync(p));
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.allRefused, true);
  assert.equal(a.refused, 210); assert.equal(a.attacks, 210);
  assert.equal(a.attackerBalance, 0);
  assert.match(a.surface, /NOT stellar-core/);
});
