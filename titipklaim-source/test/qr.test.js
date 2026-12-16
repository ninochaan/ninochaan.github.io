import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Load the vendored encoder the same way the browser does (classic script).
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL("../web/vendor/qrcode.js", import.meta.url), "utf8"), ctx);
globalThis.qrcode = ctx.qrcode;
const { qrSvg } = await import("../web/qr.js");

test("qr: claim link renders a sized SVG with finder patterns", () => {
  const link = "https://example.app/claim.html#t.12." + "Ab3-_".repeat(16);
  const svg = qrSvg(link);
  assert.match(svg, /^<svg /);
  const size = Number(svg.match(/viewBox="0 0 (\d+) \1"/)[1]);
  assert.ok(size >= 29 && size <= 80, `module count sane: ${size}`);
  // Finder pattern top-left: dark run starting at margin offset (2,2).
  assert.ok(svg.includes("M2 2h1v1h-1z"), "finder pattern present");
  assert.equal(qrSvg(link), svg, "deterministic");
  assert.notEqual(qrSvg(link + "x"), svg, "content-sensitive");
});
test("qr: long link still encodes (auto version)", () => {
  const svg = qrSvg("https://titipklaim.example/claim.html#t.999." + "Z".repeat(90));
  assert.match(svg, /<path d="M/);
});
