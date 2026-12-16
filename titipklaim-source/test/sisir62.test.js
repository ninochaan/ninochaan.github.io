// Sisir62: grouped/full-width PIN. Before (measured): "482 913",
// "482-913", full-width and Arabic-Indic forms of the CORRECT PIN threw
// the generic unlock error in web+src (claim code already tolerated
// separators; PIN did not), and weakPinReason called grouped "123 456"
// a format error instead of the common PIN it is. After: one NFKC +
// separator-strip canonicalisation; plain input byte-identical, so
// blobs encrypted before this pass decrypt with grouped input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeUnlock as webNorm, encryptPayload, decryptPayload }
  from "../web/demo.js";
import { normalizeUnlock as srcNorm, encryptSecret, decryptSecret }
  from "../src/claim.js";
import { weakPinReason } from "../web/sendguard.js";

test("grouped and full-width PIN canonicalise in both mirrors", () => {
  for (const p of ["482913", " 482913 ", "482 913", "482-913",
                   "４８２９１３", "٤٨٢٩١٣", "۴۸۲۹۱۳", "482913\n"])
    assert.equal(webNorm(p), "482913", p), assert.equal(srcNorm(p), "482913", p);
});
test("blob encrypted with plain PIN decrypts with grouped PIN (web+src)", async () => {
  const secret = "ab".repeat(16);
  const blob = await encryptPayload(secret, "482913");
  assert.equal(await decryptPayload(blob, "482 913"), secret);
  const blob2 = encryptSecret(secret, "482913", 1000);
  assert.equal(decryptSecret(blob2, "４８２-９１３", 1000), secret);
});
test("weak-PIN guard judges the canonical PIN", () => {
  assert.match(weakPinReason("123 456"), /first anyone guesses/);
  assert.match(weakPinReason("１２３４５６"), /first anyone guesses/);
  assert.equal(weakPinReason("482 913"), null);
});
test("garbage and wrong-length still refuse, code path unchanged", () => {
  for (const p of ["48291", "4829130", "48a913", "", "482.913"])
    assert.throws(() => webNorm(p)), assert.throws(() => srcNorm(p));
  assert.equal(webNorm("abcd-efgh-1234"), "ABCDEFGH1234");
});
