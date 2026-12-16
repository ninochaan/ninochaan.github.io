import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), "utf8");

// SISIR20 judge path: PIN + Claim above the fold on the recipient page,
// demo PIN hint on the page where it is typed, proof txs on first screen.
test("recipient: PIN and claim button come before steps/no-wallet explainer", () => {
  const s = read("claim.html");
  assert.ok(s.indexOf('id="pin"') < s.indexOf('id="steps"'));
  assert.ok(s.indexOf('id="go"') < s.indexOf('id="no-wallet"'));
  assert.ok(s.indexOf('id="out"') < s.indexOf('id="steps"'));
});
test("recipient: demo hint names PIN, only unhidden in demo mode", () => {
  const s = read("claim.html");
  assert.match(s, /id="demo-hint" hidden/);
  assert.match(s, /Demo simulation\.<\/b>\s*PIN <code>654321<\/code>/);
  assert.equal(s.match(/\$\('demo-hint'\)\.hidden=false/g).length, 1);
  assert.ok(s.indexOf("$('demo-hint').hidden=false") > s.indexOf("frag.mode==='d'"));
});
test("claimed state scrolls into view (demo + testnet)", () => {
  const s = read("claim.html");
  assert.equal(s.match(/out\.scrollIntoView/g).length, 2);
});
test("proof: 61 tx links (58 unique txs), 3 direct evidence links in the demo map", () => {
  const s = read("proof.html");
  assert.equal(s.match(/explorer\/testnet\/tx\//g).length, 61);
  const map = s.slice(s.indexOf("The 3 demos"), s.indexOf("<h2>Contracts"));
  assert.equal(map.match(/stellar\.expert/g).length, 3);
});
test("landing hero: short labels, proof count matches proof page", () => {
  const s = read("index.html");
  assert.match(s, /Try it in 60 seconds — no wallet</);
  assert.match(s, /one-tap recount of 560 race txs/); // sisir30
});
