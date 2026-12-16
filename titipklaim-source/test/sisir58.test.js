// SISIR58: copy/share silent death. Before: 5 bare
// navigator.clipboard.writeText sites (index x4 incl share fallback,
// claim backup secret) — undefined clipboard = sync TypeError,
// rejection unhandled, zero feedback. After: copyText never throws,
// legacy fallback, feedback label, share cancel != error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyText, copyWithFeedback, shareOrCopy } from "../web/clipboard.js";
const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");

function fakeDoc(execResult) {
  const els = [];
  return { els, activeElement: null, getSelection: () => null,
    body: { appendChild: (e) => els.push(e) },
    createElement: () => ({ style: {}, dataset: {},
      setAttribute() {}, select() {}, setSelectionRange() {},
      remove() { this.removed = true; } }),
    execCommand: () => execResult };
}
test("no clipboard object: legacy fallback copies, textarea removed", async () => {
  const doc = fakeDoc(true);
  const r = await copyText("SSECRET", { navigator: {}, document: doc });
  assert.deepEqual(r, { ok: true, method: "execCommand" });
  assert.equal(doc.els[0].value, "SSECRET");
  assert.equal(doc.els[0].removed, true, "secret textarea must not linger in DOM");
});
test("clipboard rejects + execCommand fails: resolves ok=false, never throws", async () => {
  const r = await copyText("x", {
    navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    document: fakeDoc(false) });
  assert.deepEqual(r, { ok: false, method: "none" });
  const r2 = await copyText("x", { navigator: {}, document: null });
  assert.equal(r2.ok, false);
});
test("feedback label + share cancel/fallback", async () => {
  const btn = { textContent: "Copy link", dataset: {} };
  await copyWithFeedback(btn, "https://x", {
    navigator: { clipboard: { writeText: async () => {} } }, document: null });
  assert.match(btn.textContent, /Copied/);
  const cancel = await shareOrCopy({ url: "u" }, btn, {
    navigator: { share: async () => { const e = new Error("x"); e.name = "AbortError"; throw e; } },
    document: null });
  assert.equal(cancel.method, "cancelled");
  const fb = await shareOrCopy({ url: "u2" }, btn, {
    navigator: { clipboard: { writeText: async () => {} } }, document: null });
  assert.deepEqual(fb, { ok: true, method: "clipboard" });
});
test("all 5 sites wired, 0 bare clipboard/share left, preload pinned", () => {
  for (const s of [idx, claim]) {
    assert.ok(!s.includes("navigator.clipboard.writeText"));
    assert.ok(!s.includes("navigator.share"));
    assert.match(s, /modulepreload" href="clipboard\.js"/);
  }
  assert.equal(idx.match(/copyWithFeedback\(e\.currentTarget/g).length, 3);
  assert.match(idx, /shareOrCopy\(/);
  assert.match(claim, /copyWithFeedback\(e\.currentTarget,wallet\.secret\)/);
});
