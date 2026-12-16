import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClaimInput, claimFragment, rescueError } from "../web/rescue.js";

const BLOB = "Ab3-_xY9".repeat(10); // 80 chars, full blob charset

test("rescue: full claim URL parses, fragment rebuilt same-page only", () => {
  const p = parseClaimInput(`https://example.com/claim.html#t.6.${BLOB}`);
  assert.deepEqual(p, { mode: "t", claimId: 6, blob: BLOB });
  assert.equal(claimFragment(p), `#t.6.${BLOB}`);
});

test("rescue: link buried in forwarded chat text parses", () => {
  const msg = `Halo Bu, ini link klaimnya ya https://x.id/claim.html#d.12.${BLOB} PIN-nya saya kirim terpisah`;
  assert.deepEqual(parseClaimInput(msg), { mode: "d", claimId: 12, blob: BLOB });
});

test("rescue: bare fragment and bare t.id.blob parse; claim id 0 allowed", () => {
  assert.equal(parseClaimInput(`#t.0.${BLOB}`).claimId, 0);
  assert.equal(parseClaimInput(`t.42.${BLOB}`).claimId, 42);
});

test("rescue: truncated blob rejected with cut-off next action", () => {
  const cut = `https://x.id/claim.html#t.6.${BLOB.slice(0, 79)}`;
  assert.equal(parseClaimInput(cut), null);
  assert.match(rescueError(cut), /cut off/);
});

test("rescue: hostile/non-claim input never yields a fragment", () => {
  for (const bad of ["javascript:alert(1)", "https://evil.example/phish",
                     "", "   ", "t.6.", "#x.6." + BLOB, "PIN 654321"])
    assert.equal(parseClaimInput(bad), null, bad);
  assert.match(rescueError("hello"), /does not look like/);
  assert.match(rescueError(""), /Paste the claim link/);
});
