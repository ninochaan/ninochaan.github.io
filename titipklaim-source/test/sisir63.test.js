// Sisir63: copy-pasted amount. Before (measured): full-width "５０",
// Arabic-Indic "٥٠", "50 XLM"/"0,5 XLM"/"50xlm" all refused, ticker
// forms with the wrong (ambiguous-grouping) reason. After: NFKC +
// Arabic-digit canonicalisation; trailing ticker accepted only when
// it matches the caller's selected asset; mismatch/no-context named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmountInput, reviewModel } from "../web/sendguard.js";
import { parseBatchList } from "../web/batch.js";

test("script digits canonicalise like the PIN path", () => {
  assert.equal(parseAmountInput("５０").canonical, "50");
  assert.equal(parseAmountInput("٥٠").canonical, "50");
  assert.equal(parseAmountInput("۵۰,۵").canonical, "50.5");
  assert.equal(parseAmountInput("50").stroops, 500_000_000n);
});
test("matching ticker accepted, case/NBSP/fullwidth tolerant", () => {
  for (const s of ["50 XLM", "50xlm", "50\u00A0XLM", "５０ ＸＬＭ", "0,5 XLM"])
    assert.equal(parseAmountInput(s, "XLM").canonical,
      s.startsWith("0") ? "0.5" : "50", s);
  const r = reviewModel({ amountRaw: "50 XLM", label: "Ibu",
    assetCode: "XLM", deadlineLabel: "x", totalText: "y",
    unlockType: "code", pin: null });
  assert.equal(r.headline.startsWith("50 XLM"), true);
});
test("mismatched ticker is a named refusal, never stripped", () => {
  assert.throws(() => parseAmountInput("50 USDC", "XLM"), /USDC.*XLM is selected/);
  assert.throws(() => parseAmountInput("50 XLM"), /no asset is selected/);
  assert.throws(() => reviewModel({ amountRaw: "50 USDC", label: "Ibu",
    assetCode: "XLM", deadlineLabel: "x", totalText: "y",
    unlockType: "code", pin: null }), /switch the asset/);
});
test("ambiguity guard unchanged; batch ticker refused by name", () => {
  assert.throws(() => parseAmountInput("1.000", "XLM"), /ambiguous/);
  assert.throws(() => parseAmountInput("1 000 XLM", "XLM"), /ambiguous/);
  assert.throws(() => parseAmountInput("50 XLM extra", "XLM"), /Nothing was locked/);
  const b = parseBatchList("Ibu Sari, 50 XLM");
  assert.equal(b.rows.length, 0);
  assert.match(b.errors[0], /ticker/);
  assert.equal(parseBatchList("Ibu Sari; ５０").rows[0].stroops, 500_000_000n);
});
