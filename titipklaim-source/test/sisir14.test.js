// SISIR14: mid-envelope write-ahead checkpoints (refunding/refunded/
// reclaiming) + restore-wallet-from-secret input gate. The holes:
// journal only saved at start + after a FULL envelope, so dying after
// the refund landed lost the hash/stage; and no UI path back into the
// in-page sender wallet after sessionStorage died with the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifestCloseout, planCloseout, closeoutJournalStart,
  closeoutJournalApply, closeoutJournalCheckpoint, parseCloseoutJournal,
  closeoutJournalResume, closeoutReceiptCsv } from "../web/closeout.js";
import { batchManifestCsv } from "../web/batch.js";
import { walletSecretInput } from "../web/recovery.js";

const SENDER = "G" + "S".repeat(55);
const env = (id) => ({
  label: "Env" + id, amount: "10", asset: "USDX", claimId: id, status: "open",
  link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv${id}`,
  code: "CODE-" + id, activationTx: "f".repeat(64),
  activationStroops: 26_000_000, activationAddress: "G" + "ABCDEFGH"[id % 8].repeat(55),
});
const chain = (status) => ({ status, sender: SENDER, amountStroops: 100_000_000n, expiryLedger: 100 });
function journal2() {
  const { entries } = parseManifestCloseout(batchManifestCsv([env(31), env(32)]));
  const plan = planCloseout(entries, new Map([[31, chain("open")], [32, chain("open")]]), 101, SENDER);
  return closeoutJournalStart(plan.actions, SENDER, "2026-12-15T12:40:00.000Z");
}

test("checkpoint refunding: write-ahead before tx, resume names it in-flight, receipt counts no principal yet", () => {
  let j = journal2();
  j = closeoutJournalCheckpoint(j, 31, "refunding", { amount: "10" });
  const revived = parseCloseoutJournal(JSON.stringify(j)); // browser died mid-refund-tx
  assert.equal(revived.rows[0].stage, "refunding");
  const r = closeoutJournalResume(revived, SENDER);
  assert.deepEqual(r.inFlightIds, [31]);
  assert.deepEqual(r.refundedPendingIds, []); // not known refunded yet
  const csv = closeoutReceiptCsv(revived);
  assert.ok(/31,Env31,USDX,refunding,10/.test(csv));
  assert.ok(/incomplete,0,0/.test(csv)); // principal not counted until landed
});

test("checkpoint refunded+hash the moment refund lands: die before reclaim, banner float-only, hash kept", () => {
  let j = journal2();
  j = closeoutJournalCheckpoint(j, 31, "refunding", { amount: "10" });
  j = closeoutJournalCheckpoint(j, 31, "refunded", { amount: "10", refundTx: "a".repeat(64) });
  const revived = parseCloseoutJournal(JSON.stringify(j)); // died decrypting code
  assert.equal(revived.rows[0].stage, "refunded");
  assert.equal(revived.rows[0].refundTx, "a".repeat(64));
  const r = closeoutJournalResume(revived, SENDER);
  assert.deepEqual(r.refundedPendingIds, [31]);
  assert.deepEqual(r.inFlightIds, []);
  assert.ok(/incomplete,10 USDX,0/.test(closeoutReceiptCsv(revived)));
});

test("checkpoint reclaiming: in-flight + float-only, principal counted, refund hash preserved", () => {
  let j = journal2();
  j = closeoutJournalCheckpoint(j, 31, "refunded", { amount: "10", refundTx: "a".repeat(64) });
  j = closeoutJournalCheckpoint(j, 31, "reclaiming");
  const r = closeoutJournalResume(parseCloseoutJournal(JSON.stringify(j)), SENDER);
  assert.deepEqual(r.inFlightIds, [31]);
  assert.deepEqual(r.refundedPendingIds, [31]);
  assert.equal(j.rows[0].refundTx, "a".repeat(64));
  assert.ok(/incomplete,10 USDX,0/.test(closeoutReceiptCsv(j)));
});

test("checkpoint whitelist: secret-shaped fields cannot ride a checkpoint", () => {
  const j = closeoutJournalCheckpoint(journal2(), 31, "refunded",
    { amount: "10", refundTx: "a".repeat(64), code: "CODE-31", seed: "SSECRET", link: "claim.html#t.31.x" });
  const s = JSON.stringify(j);
  assert.ok(!s.includes("CODE-31") && !s.includes("SSECRET") && !s.includes("claim.html"));
});

test("mid-row drill (pure): die after refund, reload, resume reclaims only, principal once, complete receipt", () => {
  let j = journal2();
  j = closeoutJournalCheckpoint(j, 31, "refunded", { amount: "10", refundTx: "a".repeat(64) });
  const revived = parseCloseoutJournal(JSON.stringify(j));
  let done = closeoutJournalApply(revived, { id: 31, refund: "already", amount: "10",
    reclaim: "reclaimed", netRecoveredXlm: "2.59999", reclaimTx: "b".repeat(64) });
  done = closeoutJournalCheckpoint(done, 32, "refunded", { amount: "10", refundTx: "c".repeat(64) });
  done = closeoutJournalApply(done, { id: 32, refund: "already", amount: "10",
    reclaim: "reclaimed", netRecoveredXlm: "2.59998", reclaimTx: "d".repeat(64) });
  assert.equal(closeoutJournalResume(done, SENDER).complete, true);
  assert.equal(done.rows[0].refundTx, "a".repeat(64)); // pre-death hash survives resume
  assert.ok(/complete,20 USDX,5\.19997/.test(closeoutReceiptCsv(done)));
});

test("walletSecretInput: valid secret passes trimmed; G-address/empty/garbage named, nothing guessed", () => {
  const secret = "S" + "A".repeat(55);
  assert.deepEqual(walletSecretInput("  " + secret + "\n"), { secret });
  assert.match(walletSecretInput("").error, /Paste the backed-up/);
  assert.match(walletSecretInput("G" + "A".repeat(55)).error, /public address/);
  assert.match(walletSecretInput("S" + "A".repeat(54)).error, /does not look like/);
  assert.match(walletSecretInput(secret.toLowerCase()).error, /does not look like/);
  assert.match(walletSecretInput("S" + "1".repeat(55)).error, /does not look like/); // 1 not base32
});

test("wiring: checkpoints before/after refund + before reclaim, restore UI clears field, banner names restore+in-flight", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const refundingAt = idx.indexOf("closeoutJournalCheckpoint(journal,e.id,'refunding'");
  const refundAt = idx.indexOf("S.refundOnChain(wallet,e.id,rowContract(e))", refundingAt);
  const refundedAt = idx.indexOf("closeoutJournalCheckpoint(journal,e.id,'refunded'", refundAt);
  const decryptAt = idx.indexOf("decryptPayload(e.blob,e.code)", refundedAt);
  assert.ok(refundingAt > 0 && refundAt > refundingAt, "refunding checkpoint before refund tx");
  assert.ok(refundedAt > refundAt && decryptAt > refundedAt, "refunded+hash saved before reclaim work");
  assert.ok(idx.includes("closeoutJournalCheckpoint(journal,e.id,'reclaiming');await saveJournal();"));
  assert.ok(idx.includes('id="restore-secret"') && idx.includes('type="password"'));
  assert.ok(idx.includes("walletSecretInput(inp.value)"));
  assert.ok(idx.includes("inp.value='';")); // field cleared on restore
  assert.ok(idx.includes("Restore wallet from your backed-up secret"));
  assert.ok(idx.includes("was mid-transaction when it stopped"));
  assert.ok(!idx.includes("localStorage.setItem('tk-wallet'")); // secret never in localStorage
});

test("journal seq increments per checkpoint/apply and survives parse; garbage seq = 0", async () => {
  const { pickCloseoutJournal } = await import("../web/closeout.js");
  let j = journal2();
  assert.equal(j.seq, 1);
  j = closeoutJournalCheckpoint(j, 31, "refunding", { amount: "10" });
  assert.equal(j.seq, 2);
  j = closeoutJournalCheckpoint(j, 31, "refunded", { amount: "10", refundTx: "a".repeat(64) });
  assert.equal(parseCloseoutJournal(JSON.stringify(j)).seq, 3);
  const poisoned = parseCloseoutJournal(JSON.stringify({ ...j, seq: "999" }));
  assert.equal(poisoned.seq, 0); // forged seq type never wins the pick
  assert.equal(pickCloseoutJournal(poisoned, j), j);
});

test("pickCloseoutJournal: newer seq wins (IDB copy after localStorage loss), nulls safe", async () => {
  const { pickCloseoutJournal } = await import("../web/closeout.js");
  const stale = journal2(); // localStorage copy that survived = start only
  let durable = closeoutJournalCheckpoint(stale, 31, "refunded",
    { amount: "10", refundTx: "a".repeat(64) }); // IDB copy
  assert.equal(pickCloseoutJournal(stale, durable), durable);
  assert.equal(pickCloseoutJournal(durable, stale), durable);
  assert.equal(pickCloseoutJournal(null, durable), durable);
  assert.equal(pickCloseoutJournal(durable, null), durable);
  assert.equal(pickCloseoutJournal(null, null), null);
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes("idbPutJournal(journal)")); // durable store wired
  assert.ok(idx.includes("await saveJournal();")); // checkpoints await the commit
  assert.ok(idx.includes("pickCloseoutJournal(local,await idbGetJournal())"));
});

test("mergeCloseoutJournals: pre-death refund hash survives resume, foreign sender never merges", async () => {
  const { mergeCloseoutJournals } = await import("../web/closeout.js");
  let prev = closeoutJournalCheckpoint(journal2(), 31, "refunded",
    { amount: "10", refundTx: "a".repeat(64) });
  const fresh = journal2(); // resumed run re-plans from scratch
  const merged = mergeCloseoutJournals(prev, fresh);
  assert.equal(merged.rows[0].refundTx, "a".repeat(64));
  assert.ok(merged.seq > prev.seq);
  const foreign = { ...prev, sender: "G" + "X".repeat(55) };
  assert.equal(mergeCloseoutJournals(foreign, fresh), fresh);
  assert.equal(mergeCloseoutJournals(null, fresh), fresh);
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes("mergeCloseoutJournals(await loadJournal()"));
});
