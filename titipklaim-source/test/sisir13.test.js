// SISIR13: interruption-proof close-out — per-row journal (public facts
// only, code/link/seed can never enter), resume banner data, auditable
// receipt CSV, fresh-ledger race guard in the executor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifestCloseout, planCloseout, closeoutJournalStart,
  closeoutJournalApply, parseCloseoutJournal, closeoutJournalResume,
  closeoutReceiptCsv, CLOSEOUT_JOURNAL_KEY } from "../web/closeout.js";
import { batchManifestCsv } from "../web/batch.js";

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
  const plan = planCloseout(entries, new Map([[31, chain("open")], [32, chain("refunded")]]), 101, SENDER);
  return closeoutJournalStart(plan.actions, SENDER, "2026-12-15T04:30:00.000Z");
}

test("journal start: whitelist only — code/link/blob/seed never enter storage shape", () => {
  const j = journal2();
  const s = JSON.stringify(j);
  assert.ok(!s.includes("CODE-31") && !s.includes("claim.html") && !s.includes("AbCdEf"));
  assert.deepEqual(j.rows.map((r) => [r.id, r.stage]), [[31, "planned"], [32, "refunded"]]);
  assert.equal(j.sender, SENDER);
});

test("journal apply: refund-then-die is resumable 'refunded', reclaim is final, error named", () => {
  let j = journal2();
  j = closeoutJournalApply(j, { id: 31, refund: "refunded", amount: "10",
    refundTx: "a".repeat(64), reclaim: null, error: "browser died simulated" });
  assert.equal(j.rows[0].stage, "refunded");
  assert.equal(j.rows[0].refundTx, "a".repeat(64));
  const resume = closeoutJournalResume(j, SENDER);
  assert.deepEqual(resume.pendingIds, [31, 32]);
  assert.deepEqual(resume.refundedPendingIds, [31, 32]);
  assert.equal(resume.complete, false);
  j = closeoutJournalApply(j, { id: 31, refund: "already", reclaim: "reclaimed",
    netRecoveredXlm: "2.59999", reclaimTx: "b".repeat(64) });
  j = closeoutJournalApply(j, { id: 32, refund: "already", reclaim: "gone" });
  assert.equal(closeoutJournalResume(j, SENDER).complete, true);
  assert.equal(j.rows[0].amount, "10"); // earlier amount survives resume fold
});

test("journal parse: stored junk / secret-shaped fields stripped, garbage = null", () => {
  const poisoned = JSON.stringify({ v: 1, sender: SENDER, started: "x", rows: [
    { id: 31, label: "Sari", asset: "USDX", stage: "refunded", amount: "10",
      code: "CODE-31", link: "https://x/claim.html#t.31.blob", seed: "SSECRET",
      refundTx: "not-a-hash", error: "ok" },
    { id: "nope", stage: "reclaimed" }] });
  const j = parseCloseoutJournal(poisoned);
  assert.equal(j.rows.length, 1);
  assert.ok(!JSON.stringify(j).includes("CODE-31"));
  assert.ok(!JSON.stringify(j).includes("SSECRET"));
  assert.equal(j.rows[0].refundTx, ""); // non-hash dropped, never rendered as tx
  assert.equal(parseCloseoutJournal("{broken"), null);
  assert.equal(parseCloseoutJournal('{"v":2,"rows":[]}'), null);
  assert.equal(parseCloseoutJournal(""), null);
});

test("resume: sender mismatch named, counts exact", () => {
  const j = journal2();
  assert.equal(closeoutJournalResume(j, "G" + "X".repeat(55)).senderMismatch, true);
  assert.equal(closeoutJournalResume(j, SENDER).senderMismatch, false);
  assert.equal(closeoutJournalResume(j, null).total, 2);
});

test("receipt CSV: tx hashes + totals, no code/link columns, formula-injection guarded", () => {
  let j = journal2();
  j.rows[0].label = "=HYPERLINK(evil)";
  j = closeoutJournalApply(j, { id: 31, refund: "refunded", amount: "10",
    refundTx: "a".repeat(64), reclaim: "reclaimed", netRecoveredXlm: "2.59999",
    reclaimTx: "b".repeat(64) });
  j = closeoutJournalApply(j, { id: 32, refund: "already", reclaim: "gone" });
  const csv = closeoutReceiptCsv(j);
  assert.ok(csv.startsWith("claim_id,label,asset,stage,principal_refunded,float_recovered_xlm,refund_tx,reclaim_tx,error\n"));
  assert.ok(!csv.includes("CODE-") && !csv.includes("claim.html"));
  assert.ok(csv.includes("'=HYPERLINK(evil)")); // neutralised for spreadsheets
  assert.ok(csv.includes("a".repeat(64)) && csv.includes("b".repeat(64)));
  assert.ok(/TOTAL,2\/2 envelopes closed,,complete,10 USDX,2\.59999/.test(csv));
});

test("receipt CSV: incomplete run says incomplete with pending stage per row", () => {
  const csv = closeoutReceiptCsv(journal2());
  assert.ok(/31,Env31,USDX,planned/.test(csv));
  assert.ok(/TOTAL,0\/2 envelopes closed,,incomplete/.test(csv));
});

test("interruption drill (pure): die after row 1 of 2, reload from storage, resume finishes, no double count", () => {
  let j = journal2();
  j = closeoutJournalApply(j, { id: 31, refund: "refunded", amount: "10",
    refundTx: "a".repeat(64), reclaim: "reclaimed", netRecoveredXlm: "2.59999",
    reclaimTx: "b".repeat(64) });
  // browser dies here; only the journal string survives
  const revived = parseCloseoutJournal(JSON.stringify(j));
  const resume = closeoutJournalResume(revived, SENDER);
  assert.deepEqual(resume.pendingIds, [32]);
  assert.equal(resume.doneCount, 1);
  const done = closeoutJournalApply(revived,
    { id: 32, refund: "already", reclaim: "reclaimed", netRecoveredXlm: "2.59998",
      reclaimTx: "c".repeat(64) });
  const csv = closeoutReceiptCsv(done);
  assert.ok(/complete,10 USDX,5\.19997/.test(csv)); // principal counted once
});

test("wiring: journal persisted per row, resume banner, receipt download, fresh ledger per row", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes('id="closeout-resume"'));
  assert.ok(idx.includes('id="closeout-receipt"'));
  assert.ok(idx.includes("CLOSEOUT_JOURNAL_KEY"));
  assert.ok(idx.includes("closeoutJournalApply(journal,res)"));
  assert.ok(idx.includes("safeSet('local',CLOSEOUT_JOURNAL_KEY")); // sisir59: never-throw storage
  assert.ok(idx.includes("re-import the same manifest to resume"));
  assert.ok(idx.includes("titipklaim-closeout-receipt.csv"));
  // race guard: expiry re-checked against a FRESH ledger inside the loop,
  // not the pre-confirm snapshot
  assert.ok(idx.includes("const freshNow=await S.latestLedger()"));
  assert.ok(idx.includes("freshNow>chain.expiryLedger"));
  assert.equal(CLOSEOUT_JOURNAL_KEY, "titipklaim-closeout-journal-v1");
});
