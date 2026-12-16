// SISIR21 sender-cancel (contract v3): mirror state machine, race
// gate, v/t link modes, manifest/recovery contract mode, wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClaim, commitClaim, revealClaim, cancelClaim, claimCommit,
         claimLink, parseClaimFragment, newSecret } from "../src/claim.js";
import { claimRaceGate } from "../web/race.js";
import { parseManifestCloseout } from "../web/closeout.js";
import { parseRecoveryCsv } from "../web/recovery.js";
import { summarizeHistory } from "../web/history.js";
import { parseFragment } from "../web/demo.js";
import { parseClaimInput } from "../web/rescue.js";

const SENDER = "G" + "A".repeat(55), RECIP = "G" + "B".repeat(55);
const mk = () => createClaim({ id: 0, sender: SENDER, amountStroops: 70_000_000n,
  expiryLedger: 1000, currentLedger: 100, secret: SECRET, nonce: 42 });
const SECRET = newSecret();

test("cancel: sender reclaims Open envelope, link dies, garbage commit cannot grief-block", () => {
  let c = mk();
  c = commitClaim(c, { commitHash: claimCommit(SECRET, RECIP), recipient: RECIP, ledger: 100 });
  const cancelled = cancelClaim(c, { sender: SENDER, ledger: 103 });
  assert.equal(cancelled.status, "cancelled");
  assert.throws(() => revealClaim(cancelled, { secret: SECRET, recipient: RECIP, ledger: 103 }), /not open/);
  assert.throws(() => cancelClaim(cancelled, { sender: SENDER, ledger: 104 }), /not open/);
});

test("cancel guards: non-sender, after claim, after expiry (refund owns it)", () => {
  const c = mk();
  assert.throws(() => cancelClaim(c, { sender: RECIP, ledger: 100 }), /only the sender/);
  assert.throws(() => cancelClaim(c, { sender: SENDER, ledger: 1001 }), /expired: use refund/);
  assert.equal(cancelClaim(c, { sender: SENDER, ledger: 1000 }).status, "cancelled"); // at expiry ok
  let claimed = commitClaim(c, { commitHash: claimCommit(SECRET, RECIP), recipient: RECIP, ledger: 100 });
  claimed = revealClaim(claimed, { secret: SECRET, recipient: RECIP, ledger: 103 });
  assert.throws(() => cancelClaim(claimed, { sender: SENDER, ledger: 104 }), /not open/);
});

test("race gate: cancel phase + cancelled blocks recipient before spend", () => {
  assert.equal(claimRaceGate({ status: "open", nowLedger: 500, expiryLedger: 1000, phase: "cancel" }).reason,
    "cancel-eligible");
  assert.equal(claimRaceGate({ status: "open", nowLedger: 1001, expiryLedger: 1000, phase: "cancel" }).verdict, "block");
  const g = claimRaceGate({ status: "cancelled", nowLedger: 500, expiryLedger: 1000, phase: "start" });
  assert.deepEqual([g.verdict, g.reason], ["block", "already-cancelled"]);
});

test("link modes: v=v3, t=legacy v2, d=demo across parsers", () => {
  const blob = "A".repeat(80);
  assert.equal(parseClaimFragment(`#v.3.${blob}`).mode, "v");
  assert.equal(parseClaimFragment(`#t.3.${blob}`).mode, "t");
  assert.equal(parseFragment(`#v.3.${blob}`).mode, "v");
  assert.equal(parseClaimInput(`https://x/claim.html#v.3.${blob}`).mode, "v");
  assert.match(claimLink("https://x/", 3, blob, "v"), /#v\.3\./);
});

test("manifest + recovery keep contract mode from the link", () => {
  const head = "label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address\n";
  const row = (mode) => `Sari,3,XLM,1.3,0,open,https://x.test/claim.html#${mode}.0.AbCdEfGhIjKlMnOpQrStUv,CODE1,,\n`;
  assert.equal(parseManifestCloseout(head + row("v")).entries[0].contractMode, "v");
  assert.equal(parseManifestCloseout(head + row("t")).entries[0].contractMode, "t");
  assert.equal(parseRecoveryCsv(head + row("v")).rows[0].contractMode, "v");
});

test("history totals count cancelled separately", () => {
  const s = summarizeHistory([
    { id: 0, amount: "7", asset: "XLM", status: "cancelled" },
    { id: 1, amount: "5", asset: "USDX", status: "cancelled" }]);
  assert.equal(s.counts.cancelled, 2);
  assert.equal(s.cancelledXlm, "7");
  assert.equal(s.byAsset.USDX.cancelled, "5");
});

test("wiring: cancel button only on v3 rows, fresh gate + sender match, legacy preserved", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(idx, /data-cancel-t/);
  assert.match(idx, /rowContract\(c\)===S\.CONTRACT_ID/);
  assert.match(idx, /phase:'cancel'/);
  assert.match(idx, /chain\.sender!==wallet\.address/);
  assert.match(idx, /S\.cancelOnChain\(wallet,id,cid\)/);
  assert.match(idx, /claimUrl\('v',res\.claimId,blob\)/);
  const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  assert.match(claim, /frag\?\.mode==='v'\?S\.CONTRACT_ID:S\.LEGACY_CONTRACT_ID/);
  const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.match(stellar, /LEGACY_CONTRACT_ID = "CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU"/);
  assert.match(stellar, /export async function cancelOnChain/);
});
