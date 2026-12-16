import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyDestination, minBalanceStroops, xlmToStroopsExact }
  from "../web/preflight.js";
import { t } from "../web/i18n.js";

const acct = (balance, extra = {}) => ({
  subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  balances: [{ asset_type: "native", balance }], ...extra,
});

test("preflight: unfunded G... (Horizon 404) is missing, never ready", () => {
  assert.equal(classifyDestination(null).status, "missing");
  assert.equal(classifyDestination(undefined).status, "missing");
});

test("preflight: exactly at 1 XLM base reserve is low (no fee headroom)", () => {
  const v = classifyDestination(acct("1.0000000"));
  assert.equal(v.status, "low");
  assert.equal(v.minXlm, "1");
  assert.equal(v.neededXlm, "1.05");
  assert.equal(v.shortfallXlm, "0.05");
});

test("preflight: reserve + fee buffer boundary is exact, stroop-level", () => {
  assert.equal(classifyDestination(acct("1.0499999")).status, "low");
  const ok = classifyDestination(acct("1.0500000"));
  assert.equal(ok.status, "ready");
  assert.equal(ok.availableXlm, "0.05");
  assert.equal(classifyDestination(acct("10000.0000000")).status, "ready");
});

test("preflight: subentries/sponsoring raise the minimum, sponsored lowers it", () => {
  assert.equal(minBalanceStroops(acct("9", { subentry_count: 2 })), 20_000_000n); // 2 XLM
  assert.equal(classifyDestination(acct("1.5", { subentry_count: 2 })).status, "low");
  assert.equal(minBalanceStroops(acct("9", { num_sponsored: 2 })), 0n);
  assert.equal(classifyDestination(acct("0.1000000", { num_sponsored: 2 })).status, "ready");
  // Garbage counts never shrink the reserve below the plain-account floor.
  assert.equal(minBalanceStroops(acct("9", { subentry_count: -3, num_sponsored: "x" })),
    10_000_000n);
});

test("preflight: malformed account payload is unknown, never waved through", () => {
  for (const bad of [{}, { balances: [] }, acct("1e3"), acct("-5"), acct("1.12345678"),
                     acct(""), { balances: [{ asset_type: "credit_alphanum4", balance: "9" }] }])
    assert.equal(classifyDestination(bad).status, "unknown", JSON.stringify(bad));
  assert.equal(xlmToStroopsExact("0.0000001"), 1n);
  assert.equal(xlmToStroopsExact("25"), 250_000_000n);
});

test("preflight: recipient next-action strings exist in ID and EN with amounts", () => {
  const id = t("id", "walletLow", { balance: "1", needed: "1.05" });
  assert.match(id, /dompet baru/);
  assert.match(id, /1\.05 XLM/);
  assert.match(t("id", "walletMissing"), /belum aktif/);
  assert.match(t("id", "noWalletTitle"), /Belum punya dompet/);
  assert.match(t("en", "walletLow", { balance: "1", needed: "1.05" }), /new wallet/);
  assert.match(t("en", "noWalletBody"), /reserve/);
});
