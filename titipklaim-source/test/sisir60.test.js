// SISIR60: crypto.subtle is secure-context only. Before (measured with
// subtle stubbed away, as on http:// LAN/preview or a restricted frame):
// commitment threw "Cannot read properties of undefined (reading
// 'digest')", encrypt likewise, and decryptPayload's catch-all reported
// "Wrong PIN" for the CORRECT PIN. After: one capability guard names the
// secure-context problem (EN+ID, PIN not checked, funds untouched),
// refuses before secret generation, and AES-GCM failure says wrong-PIN
// OR damaged link (the two are indistinguishable, panel).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { commitment, commitHash, encryptPayload, decryptPayload,
  newSecret, requireSubtle, SECURE_CONTEXT_ERROR } from "../web/demo.js";
import { friendlyError } from "../web/history.js";
const demo = readFileSync(new URL("../web/demo.js", import.meta.url), "utf8");

const SECRET = "00".repeat(16);
async function insecure(fn) {
  const real = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", { configurable: true,
    value: { getRandomValues: (a) => real.getRandomValues(a) } });
  try { return await fn(); }
  finally { Object.defineProperty(globalThis, "crypto",
    { configurable: true, value: real }); }
}

test("insecure context: commitment/encrypt/newSecret refuse by name, no cryptic TypeError", async () => {
  await insecure(async () => {
    assert.throws(() => requireSubtle(), /Secure connection needed/);
    assert.throws(() => newSecret(), /Secure connection needed/,
      "secret must not be minted where it cannot be committed/encrypted");
    await assert.rejects(commitment(SECRET, 1), /https:\/\//);
    await assert.rejects(commitHash(SECRET, "GABC"), /PIN was not checked/);
    await assert.rejects(encryptPayload(SECRET, "123456"), /Butuh koneksi aman/);
  });
});
test("decrypt: correct PIN insecure = secure-context error, never wrong PIN; restore works", async () => {
  const blob = await encryptPayload(SECRET, "123456");
  await insecure(async () => {
    await assert.rejects(decryptPayload(blob, "123456"), (e) => {
      assert.match(e.message, /Secure connection needed/);
      assert.ok(!/wrong pin/i.test(e.message), "correct PIN masked as wrong");
      return true;
    });
  });
  assert.equal(await decryptPayload(blob, "123456"), SECRET);
  await assert.rejects(decryptPayload(blob, "654321"),
    /Wrong PIN\/code, or this claim link is damaged/);
});
test("friendlyError: secure-context maps to ID next step; wrong PIN still maps", () => {
  assert.match(friendlyError(SECURE_CONTEXT_ERROR), /koneksi aman \(HTTPS\)/);
  assert.match(friendlyError(SECURE_CONTEXT_ERROR), /PIN belum dicek/);
  assert.match(friendlyError("Wrong PIN/code, or this claim link is damaged"),
    /PIN\/kode salah/);
});
test("wiring: every subtle use goes through the guard, 0 bare sites", () => {
  assert.ok(!/crypto\.subtle\./.test(demo), "bare crypto.subtle site remains");
  assert.ok((demo.match(/requireSubtle\(\)/g) || []).length >= 6);
});
