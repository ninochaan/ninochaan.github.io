import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// SISIR25 exit race live card: 3 cells, one principal each, hashes linked.
test("proof: exit race card 11/11 with claim #9/#10/#12 hashes", () => {
  const s = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(s, /Exit race, live on sponsored recipients — 11\/11/);
  for (const h of ["c2c0749e", "7970e306", "0d7af33e"]) assert.ok(s.includes(h), h);
  assert.match(s, /exactly one principal transfer each/);
});
