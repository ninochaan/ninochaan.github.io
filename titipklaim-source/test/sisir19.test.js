// SISIR19 sender-error door: amount ambiguity, weak PINs, read-back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseAmountInput, weakPinReason, amountInWords,
  formatGrouped, reviewModel } from "../web/sendguard.js";
import { parseBatchList } from "../web/batch.js";

test("decimal comma parses, ambiguous grouping refuses to guess", () => {
  assert.equal(parseAmountInput("0,5").stroops, 5_000_000n);
  assert.equal(parseAmountInput("0,5").canonical, "0.5");
  assert.equal(parseAmountInput("50,25").canonical, "50.25");
  assert.equal(parseAmountInput("0.500").canonical, "0.5");
  assert.equal(parseAmountInput("1.000,50").canonical, "1000.5");
  assert.equal(parseAmountInput("1,000.50").canonical, "1000.5");
  for (const bad of ["1.000", "1,000", "1.000.000", "1 000", "50.000"])
    assert.throws(() => parseAmountInput(bad), /ambiguous/, bad);
  for (const bad of ["", "abc", "-5", "1e3", "0", "0,0", "1.12345678"])
    assert.throws(() => parseAmountInput(bad), /Nothing was locked|more than 0|empty/, bad);
});

test("weak PIN shapes refused, ordinary PIN passes", () => {
  for (const p of ["123456", "654321", "000000", "111111", "112233",
    "121212", "123123", "012345", "135790", "258369"])
    assert.ok(weakPinReason(p), p);
  assert.equal(weakPinReason("481516"), null);
  assert.equal(weakPinReason("902104"), null);
  assert.ok(weakPinReason("12345"));
});

test("read-back headline carries grouped digits + words (50 vs 500)", () => {
  assert.equal(formatGrouped("1000.5"), "1,000.5");
  assert.equal(amountInWords("500"), "five hundred");
  assert.equal(amountInWords("50"), "fifty");
  assert.equal(amountInWords("0.5"), "zero point five");
  const r = reviewModel({ amountRaw: "500", label: "Ibu", assetCode: "XLM",
    deadlineLabel: "7 days", totalText: "total", unlockType: "pin", pin: "481516" });
  assert.match(r.headline, /500 XLM \(five hundred XLM\)/);
  assert.ok(r.lines.some((l) => /cancel from Your claims until they claim/.test(l)));
  assert.ok(r.warnings.some((w) => /strong claim code is safer/.test(w)));
});

test("review refuses weak PIN and ambiguous amount before locking", () => {
  const base = { label: "Ibu", assetCode: "XLM", deadlineLabel: "7 days",
    totalText: "t", unlockType: "pin", pin: "481516" };
  assert.throws(() => reviewModel({ ...base, amountRaw: "50", pin: "123456" }),
    /first anyone guesses.*Nothing was locked/s);
  assert.throws(() => reviewModel({ ...base, amountRaw: "1.000" }), /ambiguous/);
  const r = reviewModel({ ...base, amountRaw: "0,5", label: "" });
  assert.equal(r.canonical, "0.5");
  assert.ok(r.warnings.length >= 2); // no label + under activation float
});

test("batch amounts inherit the same guard", () => {
  const bad = parseBatchList("Ibu Sari, 1.000\nBudi, 5");
  assert.equal(bad.rows.length, 1);
  assert.match(bad.errors[0], /ambiguous/);
  const ok = parseBatchList("Ibu Sari; 0,5\nBudi; 5");
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.rows[0].stroops, 5_000_000n);
});

test("wiring: two-step review, judge demos bypass, input change disarms", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(html, /id="send-review"/);
  assert.match(html, /Review before locking/);
  assert.match(html, /judgeBypass=true/);
  assert.match(html, /reviewArmed!==sendFingerprint\(\)/);
  assert.match(html, /Confirm — lock/);
  // review gate sits before any secret generation / locking
  assert.ok(html.indexOf("reviewArmed!==sendFingerprint()") <
    html.indexOf("const secret="), "review before secret");
});
