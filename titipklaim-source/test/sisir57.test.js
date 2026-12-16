// SISIR57: device-clock skew. Before: 3 builds used SDK
// setTimeout(120) = device clock +120s as maxTime; a phone >120s
// behind ledger time built every tx already expired (tx_too_late,
// identical rebuilds), a phone ahead made reconcile expire early.
// After: offset from Horizon Date header, explicit
// setTimebounds(0, correctedNow+120) at all 3 build sites,
// corrected nowSec in reconcile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { offsetFromDateHeader, correctedNowSec, timeboundsFor,
  applyTimebounds, TX_WINDOW_SEC } from "../web/clock.js";
import vm from "node:vm";
const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");

test("skew matrix: corrected maxTime is in ledger future at every skew", () => {
  const realMs = Date.parse("2026-12-16T05:00:00Z");
  const header = new Date(realMs).toUTCString();
  for (const skewSec of [-86400, -3600, -360, -180, -121, 0, 180, 3600, 86400]) {
    const deviceMs = realMs + skewSec * 1000;
    const off = offsetFromDateHeader(header, deviceMs);
    const tb = timeboundsFor(off, deviceMs);
    assert.equal(tb.minTime, 0);
    // Ledger judges maxTime against real (ledger) time:
    assert.ok(tb.maxTime > realMs / 1000,
      `skew ${skewSec}: maxTime must not be already expired`);
    assert.equal(tb.maxTime, realMs / 1000 + TX_WINDOW_SEC);
    assert.equal(correctedNowSec(off, deviceMs), realMs / 1000);
    // Before (device-anchored): expired whenever skew < -120.
    if (skewSec < -120)
      assert.ok(deviceMs / 1000 + 120 <= realMs / 1000,
        "pre-fix build was provably tx_too_late at this skew");
  }
});

test("garbage/absurd headers fall back to offset 0, never throw", () => {
  const now = Date.parse("2026-12-16T05:00:00Z");
  assert.equal(offsetFromDateHeader(null, now), 0);
  assert.equal(offsetFromDateHeader("not a date", now), 0);
  assert.equal(offsetFromDateHeader(
    new Date(now + 30 * 86400e3).toUTCString(), now), 0);
  assert.equal(timeboundsFor(0, now).maxTime, now / 1000 + 120);
});

test("all build sites use corrected bounds; none device-anchored", () => {
  assert.ok(!stellar.includes(".setTimeout(120)"),
    "device-clock setTimeout(120) must be gone");
  assert.equal(stellar.match(/applyTimebounds\(/g).length, 3);
  assert.ok(!stellar.includes("setTimebounds(timeboundsFor"),
    "SDK setTimebounds(min,max) takes two numbers, not an object");
  assert.match(stellar, /captureClockOffset\(acctRes\)/);
  assert.match(stellar, /correctedNowSec\(clockOffsetMs\)/);
});

test("applyTimebounds builds a real tx on the vendored SDK", () => {
  globalThis.self = globalThis; globalThis.window = globalThis;
  const code = readFileSync(new URL("../web/vendor/stellar-sdk.min.js",
    import.meta.url), "utf8");
  const m = { exports: {} };
  vm.runInThisContext(`(function(module,exports){${code}})`)(m, m.exports);
  const sdk = m.exports;
  const kp = sdk.Keypair.random();
  const src = new sdk.Account(kp.publicKey(), "1");
  const deviceMs = Date.parse("2026-12-16T05:00:00Z");
  const tx = applyTimebounds(new sdk.TransactionBuilder(src, {
    fee: sdk.BASE_FEE, networkPassphrase: sdk.Networks.TESTNET })
    .addOperation(sdk.Operation.payment({ destination: kp.publicKey(),
      asset: sdk.Asset.native(), amount: "1" })), 3600e3, deviceMs).build();
  assert.equal(Number(tx.timeBounds.minTime), 0);
  assert.equal(Number(tx.timeBounds.maxTime),
    deviceMs / 1000 + 3600 + TX_WINDOW_SEC);
});
