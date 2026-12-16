// SISIR45 mutation testing (panel DO-FIRST sisir44).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("oracle: pooled twin + guessed-secret commit kill survivors", () => {
  const rs = read("contract/tests/sisir45_mutation.rs");
  assert.match(rs, /let twin = f\.create\(700/);
  assert.match(rs, /replay did not drain the twin/);
  assert.match(rs, /guessed secret refused by commitment/);
  assert.match(rs, /NOT stellar-core\/RPC\/live/);
});
test("harness: 8 seeded mutants, exact-pattern guard, restore step", () => {
  const m = read("tools/mutation-check.mjs");
  for (const id of ["payout-skim", "cancel-auth-skip", "replay-allowed",
                    "early-refund", "commit-age-zero",
                    "wrong-secret-accepted", "reveal-after-expiry",
                    "zero-amount-create"])
    assert.ok(m.includes(`id: "${id}"`), id);
  assert.match(m, /pattern occurs/);
  assert.match(m, /shipped contract restored/);
});
test("wiring + artifact: 8/8 killed, control pass, labelled", () => {
  assert.match(read("Makefile"),
    /^mutation-contract:\n\tnode tools\/mutation-check\.mjs/m);
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts["mutation-contract"], /mutation-check/);
  assert.match(read("web/proof.html"), /Mutation testing \(sisir45\)/);
  assert.match(read("README.md"), /mutation-contract/);
  const p = new URL("../../validation/sisir45-mutation-results.json",
    import.meta.url);
  assert.ok(existsSync(p));
  const a = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(a.controlPass, true);
  assert.equal(a.mutants, 8);
  assert.equal(a.killed, 8);
  assert.equal(a.survived, 0);
  assert.match(a.surface, /NOT stellar-core/);
});
