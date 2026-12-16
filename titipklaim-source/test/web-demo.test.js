import test from "node:test";
import assert from "node:assert/strict";
import * as web from "../web/demo.js";
import { commitment, claimCommit } from "../src/claim.js";

// The browser module must produce byte-identical hashes to src/claim.js and
// the Rust contract. (Regression: sha256hex once passed a Promise to
// subtle.digest, so the whole web flow threw in a real browser while the
// Node tests stayed green — caught by the 390px playthrough, 14 Dec.)
test("web demo hashes match core vectors", async () => {
  const secret = "00".repeat(16), recv = "G" + "B".repeat(55);
  assert.equal(await web.commitment(secret, 1), commitment(secret, 1));
  assert.equal(await web.commitHash(secret, recv), claimCommit(secret, recv));
});
test("web demo PIN encrypt/decrypt roundtrip, wrong PIN fails", async () => {
  const secret = web.newSecret();
  const blob = await web.encryptSecret(secret, "123456");
  assert.ok(!blob.includes(secret));
  assert.equal(await web.decryptSecret(blob, "123456"), secret);
  await assert.rejects(() => web.decryptSecret(blob, "999999"), /Wrong PIN\/code/);
  const codeBlob = await web.encryptSecret(secret, "K7QX-4M2P-9TWD");
  assert.equal(await web.decryptSecret(codeBlob, "k7qx-4m2p-9twd"), secret);
});
test("web helpers: esc, parseFragment, xlmToStroops", () => {
  assert.equal(web.esc('<img src=x onerror="1">'), "&lt;img src=x onerror=&quot;1&quot;&gt;");
  assert.deepEqual(web.parseFragment("#t.3." + "A".repeat(80)),
    { mode: "t", claimId: 3, blob: "A".repeat(80) });
  assert.equal(web.xlmToStroops("5.5"), 55_000_000n);
  assert.throws(() => web.xlmToStroops("1.00000001"), /7 decimals/);
});
