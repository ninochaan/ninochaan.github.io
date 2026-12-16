import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { parseFragment, xlmToStroops } from "../web/demo.js";
const root = new URL("../", import.meta.url);
test("repo prep: license, gitignore, screenshots, judge path present", () => {
  assert.match(readFileSync(new URL("LICENSE", root), "utf8"), /MIT License/);
  assert.match(readFileSync(new URL(".gitignore", root), "utf8"), /contract\/target\//);
  for (const f of ["sender.png", "qr.png", "claimed.png"])
    assert.ok(existsSync(new URL(`screenshots/${f}`, root)), f);
  const readme = readFileSync(new URL("README.md", root), "utf8");
  assert.match(readme, /Try it in 60 seconds/);
  assert.match(readme, /CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU/);
  assert.match(readme, /Testnet only/);
});
test("malformed claim fragments are rejected, never guessed", () => {
  for (const h of ["", "#", "#t..abc", "#x.1." + "A".repeat(80), "#t.1.short", "#t.-1." + "A".repeat(80)])
    assert.equal(parseFragment(h), null, h);
  assert.equal(parseFragment("#t.7." + "A".repeat(80)).claimId, 7);
});
test("xlmToStroops rejects zero, exponent and 8dp amounts", () => {
  for (const v of ["0", "0.0000000", "1e3", "1.12345678", "-5", " 5", ""])
    assert.throws(() => xlmToStroops(v), undefined, v);
  assert.equal(xlmToStroops("0.0000001"), 1n);
});
