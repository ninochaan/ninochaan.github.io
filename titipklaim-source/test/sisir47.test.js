// SISIR47 PIN-loss / copied-QR recovery route (panel DO-FIRST
// sisir46 sol). Pure route logic + claim-page wiring + proof card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pinLossRoute, pinLossText, STOP_GUESSING_AFTER }
  from "../web/pinloss.js";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("pin-loss routes: retry, stop-guessing v vs legacy, terminal", () => {
  assert.equal(pinLossRoute({ status: "open", mode: "v" }).route,
    "retry-then-ask");
  const v = pinLossRoute({ status: "open", mode: "v",
    wrongAttempts: STOP_GUESSING_AFTER });
  assert.equal(v.route, "stop-guessing-ask-sender");
  assert.equal(v.stopGuessing, true);
  assert.equal(v.senderAction, "resend-pin-or-cancel-reissue");
  const t = pinLossRoute({ status: "open", mode: "t",
    wrongAttempts: 5 });
  assert.equal(t.route, "stop-guessing-wait-expiry");
  assert.match(t.steps("en").join(" "), /auto-refunds to the sender/);
  assert.equal(pinLossRoute({ status: "claimed", mode: "v" }).route,
    "already-claimed");
  assert.equal(pinLossRoute({ status: "refunded", mode: "v" }).route,
    "ask-sender-reissue");
  assert.equal(pinLossRoute({ status: "cancelled", mode: "v" }).route,
    "ask-sender-reissue");
  assert.equal(pinLossRoute({ status: "open", mode: "v",
    ledgersLeft: 0 }).route, "expired-refund-reissue");
  assert.equal(pinLossRoute({ status: null, mode: "v" }).route,
    "unknown-reload");
});

test("copied QR: PIN-secret vs PIN-leaked, v cancellable vs legacy race", () => {
  const a = pinLossRoute({ status: "open", mode: "v",
    concern: "qr-copied" });
  assert.equal(a.route, "copied-qr-pin-secret");
  assert.match(a.steps("en").join(" "), /alone cannot claim/);
  assert.equal(pinLossRoute({ status: "open", mode: "t",
    concern: "qr-copied" }).route, "copied-qr-pin-secret-legacy");
  const leak = pinLossRoute({ status: "open", mode: "v",
    concern: "qr-copied", pinAlsoLeaked: true });
  assert.equal(leak.route, "qr-and-pin-leaked-cancel");
  assert.equal(leak.urgent, true);
  assert.equal(leak.senderAction, "cancel-reissue-new-pin");
  assert.equal(pinLossRoute({ status: "open", mode: "t",
    concern: "qr-copied", pinAlsoLeaked: true }).route,
    "qr-and-pin-leaked-race");
  // EN/ID completeness: every route has steps in both languages,
  // and no step ever tells the recipient to share PIN with the link.
  for (const lang of ["en", "id"]) {
    const routes = pinLossText(lang).routes;
    assert.equal(Object.keys(routes).length, 11, lang);
    for (const steps of Object.values(routes)) {
      assert.ok(steps.length >= 2, lang);
      assert.ok(!/send (the )?pin (together|with the link)/i
        .test(steps.join(" ")), lang);
    }
  }
});

test("wiring: claim card + wrong-PIN counter + proof/label section", () => {
  const claim = read("web/claim.html");
  assert.match(claim, /id="pinloss-card"/);
  assert.match(claim, /pinLossRoute/);
  assert.match(claim, /wrongPinAttempts\+\+/);
  assert.match(claim, /wrongPinAttempts>=3\)showPinLoss/);
  assert.match(read("web/proof.html"),
    /PIN-loss \/ copied-QR recovery \(sisir47\)/);
  assert.match(read("tools/label-gate.mjs"), /id: "sisir47"/);
  assert.match(read("README.md"), /sisir47 PIN-loss/);
});
