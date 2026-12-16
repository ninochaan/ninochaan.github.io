// Sisir55: QR encoder is decoration, claim link is the product.
// Before: vendor/qrcode.js was a synchronous <head> script (56,694B
// blocking first paint) and qrSvg() threw inside showResult() BEFORE
// linkbox/open-claim were set — one vendor 404 stranded a locked
// escrow with no shareable link; renderVouchers died the same way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const { qrSvg, qrSvgSafe, loadQrEncoder } = await import("../web/qr.js");
const LINK = "https://titipklaim.example/claim.html#t.999." + "Z".repeat(40);

test("no synchronous qrcode script blocks first paint", () => {
  assert.ok(!index.includes('<script src="vendor/qrcode.js">'),
    "encoder must load on demand, not in <head>");
  assert.ok(!/qrcode\.js/.test(index.split("</head>")[0]),
    "head must not reference the encoder at all");
});

test("qrSvgSafe never throws without encoder; fallback is visible", () => {
  delete globalThis.qrcode;
  assert.throws(() => qrSvg(LINK), /not loaded/);
  const html = qrSvgSafe(LINK);
  assert.match(html, /QR unavailable/);
  assert.match(html, /share the link/);
});

test("qrSvgSafe renders real QR when encoder present; throwing encoder falls back", () => {
  globalThis.qrcode = () => ({
    addData() {}, make() {}, getModuleCount: () => 2, isDark: () => true,
  });
  assert.match(qrSvgSafe(LINK), /^<svg /);
  globalThis.qrcode = () => { throw new Error("boom"); };
  assert.match(qrSvgSafe(LINK), /QR unavailable/);
  delete globalThis.qrcode;
});

test("loadQrEncoder resolves false (never rejects) without a document", async () => {
  delete globalThis.qrcode;
  assert.equal(await loadQrEncoder(undefined), false);
  assert.equal(await loadQrEncoder(null), false);
});

test("showResult sets link/share before QR; vouchers use safe QR + late upgrade", () => {
  const show = index.slice(index.indexOf("function showResult"));
  const linkAt = show.indexOf("$('linkbox').textContent=link");
  const qrAt = show.indexOf("qrSvgSafe(link)");
  assert.ok(linkAt >= 0 && qrAt > linkAt, "link must render before QR attempt");
  assert.ok(show.indexOf("$('open-claim').href=link") < qrAt);
  assert.match(show, /loadQrEncoder\(\)\.then/);
  assert.ok(!index.includes("${qrSvg("), "no throwing qrSvg in templates");
  assert.match(index, /\$\{qrSvgSafe\(e\.link\)\}/);
});
