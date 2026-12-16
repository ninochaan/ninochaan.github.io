// SISIR61: claim-link parsers disagreed on the claimId/blob domain.
// Before (measured): web parseFragment accepted
// #v.99999999999999999999.<80> as claimId 1e20 (Number rounding past
// u64, cryptic BigInt/nativeToScVal failure downstream), src/claim.js
// mirror returned null for the 123-char v2 blob web+rescue accept, and
// rescue capped id at 10 digits (leading-zero transcription of a valid
// id rejected there, accepted by fragment). After: one domain in all
// three parsers — blob 80|123, claimId VALUE 0..9999999999 via BigInt
// (0 = first claim, contract next_id starts 0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFragment } from "../web/demo.js";
import { parseClaimFragment } from "../src/claim.js";
import { parseClaimInput } from "../web/rescue.js";
const B80 = "A".repeat(80), B123 = "A".repeat(123);
const all = (frag) => [parseFragment(frag), parseClaimFragment(frag),
  parseClaimInput(`https://x.example/claim.html${frag}`)];

test("huge claimId rejected by all three, never rounded", () => {
  for (const p of all(`#v.99999999999999999999.${B80}`)) assert.equal(p, null);
  for (const p of all(`#v.10000000000.${B80}`)) assert.equal(p, null);
});
test("boundary + zero + leading zeros exact in all three", () => {
  for (const p of all(`#v.9999999999.${B80}`)) assert.equal(p.claimId, 9999999999);
  for (const p of all(`#v.0.${B80}`)) assert.equal(p.claimId, 0);
  for (const p of all(`#v.0000000000510.${B80}`)) assert.equal(p.claimId, 510);
});
test("v2 123-char blob parses in src mirror too; 80 twin unchanged", () => {
  for (const p of all(`#v.510.${B123}`)) assert.equal(p.claimId, 510);
  for (const p of all(`#t.510.${B80}`)) assert.equal(p.mode, "t");
  for (const p of all(`#v.510.${B80.slice(0, 79)}`)) assert.equal(p, null);
});
test("legacy no-mode fragment still demo in fragment parsers", () => {
  assert.equal(parseFragment(`#7.${B123}`).claimId, 7);
  assert.equal(parseClaimFragment(`#7.${B80}`).mode, "d");
});
