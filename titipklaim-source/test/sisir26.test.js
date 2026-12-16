import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const proof = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
// SISIR26: same-ledger simultaneous race card pinned to live results.
test("proof: same-ledger race 60 trials, 57 same-ledger, both directions each pair", () => {
  assert.match(proof, /Same-ledger exit race — 60 trials, loser lands FAILED/);
  assert.match(proof, /60\/60 exactly one principal; 57\/60 both txs in the same ledger/);
  assert.match(proof, /reveal won 14, cancel won 6/);
  assert.match(proof, /reveal 11, refund 9/);
  assert.match(proof, /cancel 8, refund 12/);
  for (const h of ["ff3fd8e3", "7661558e", "c148da88", "5c6ee865", "e94dd73d", "df0774bf"])
    assert.ok(proof.includes(h), h);
});
