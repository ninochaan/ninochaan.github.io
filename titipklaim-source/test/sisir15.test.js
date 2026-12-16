// SISIR15: ambiguous-kill reconciliation + journal lineage guards.
// Holes: (1) die after refund/sweep tx accepted but before its hash is
// journaled -> resume runs no new tx, receipt "complete" with blank
// hash/float forever; (2) dual-store pick compared seq only, seq resets
// per batch so a stale IDB copy of an OLD batch resurrects over a new
// one; (3) resume merge dropped prev rows absent from the fresh plan
// and polluted new batches; (4) no cross-tab lock on close-out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifestCloseout, planCloseout, closeoutJournalStart,
  closeoutJournalApply, closeoutJournalCheckpoint, parseCloseoutJournal,
  closeoutReceiptCsv, pickCloseoutJournal, mergeCloseoutJournals,
  refundTxFromEvents, reclaimMergeFromOps, mergeCreditFromEffects }
  from "../web/closeout.js";
import { batchManifestCsv } from "../web/batch.js";

const SENDER = "G" + "S".repeat(55);
const CONTRACT = "CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU";
const env = (id) => ({
  label: "Env" + id, amount: "10", asset: "USDX", claimId: id, status: "open",
  link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv${id}`,
  code: "CODE-" + id, activationTx: "f".repeat(64),
  activationStroops: 26_000_000, activationAddress: "G" + "ABCDEFGH"[id % 8].repeat(55),
});
const chain = (status) => ({ status, sender: SENDER, amountStroops: 100_000_000n, expiryLedger: 100 });
function journalOf(ids, started) {
  const { entries } = parseManifestCloseout(batchManifestCsv(ids.map(env)));
  const plan = planCloseout(entries,
    new Map(ids.map((id) => [id, chain("open")])), 101, SENDER);
  return closeoutJournalStart(plan.actions, SENDER, started);
}

test("pick: stale OLD batch (high seq) never resurrects over newer batch (seq reset)", () => {
  let oldBatch = journalOf([31], "2026-12-15T01:00:00.000Z");
  for (let i = 0; i < 5; i++)
    oldBatch = closeoutJournalCheckpoint(oldBatch, 31, "refunded",
      { amount: "10", refundTx: "a".repeat(64) }); // seq 6 in IDB
  const newBatch = journalOf([41], "2026-12-15T13:00:00.000Z"); // seq 1, IDB write failed
  assert.equal(pickCloseoutJournal(newBatch, oldBatch), newBatch);
  assert.equal(pickCloseoutJournal(oldBatch, newBatch), newBatch);
  // same lineage (same started): seq still decides, as SISIR14
  const later = closeoutJournalCheckpoint(newBatch, 41, "refunding", { amount: "10" });
  assert.equal(pickCloseoutJournal(newBatch, later), later);
  // unparseable started falls back to seq, never crashes
  const noDate = { ...oldBatch, started: "garbage" };
  assert.equal(pickCloseoutJournal(noDate, newBatch), noDate);
});

test("merge: disjoint prev batch never pollutes a new batch receipt", () => {
  const prev = closeoutJournalCheckpoint(
    journalOf([31], "2026-12-15T01:00:00.000Z"), 31, "reclaimed",
    { amount: "10", refundTx: "a".repeat(64), reclaimTx: "b".repeat(64) });
  const fresh = journalOf([41, 42], "2026-12-15T13:00:00.000Z");
  assert.equal(mergeCloseoutJournals(prev, fresh), fresh);
});

test("merge: overlap keeps prev rows missing from fresh plan (claimed meanwhile/subset)", () => {
  let prev = journalOf([31, 32], "2026-12-15T01:00:00.000Z");
  prev = closeoutJournalCheckpoint(prev, 31, "refunded",
    { amount: "10", refundTx: "a".repeat(64) });
  prev = closeoutJournalApply(prev, { id: 31, refund: "already", amount: "10",
    reclaim: "reclaimed", netRecoveredXlm: "2.6", reclaimTx: "b".repeat(64) });
  // resume plan only has #32 (#31 claimed in the meantime -> skipped)
  const fresh = journalOf([32], "2026-12-15T13:00:00.000Z");
  const merged = mergeCloseoutJournals(prev, fresh);
  assert.deepEqual(merged.rows.map((r) => r.id), [32, 31]);
  assert.equal(merged.rows[1].stage, "reclaimed");
  assert.equal(merged.rows[1].refundTx, "a".repeat(64));
  const csv = closeoutReceiptCsv(merged);
  assert.ok(csv.includes("a".repeat(64)) && /1\/2 envelopes closed/.test(csv));
});

test("merge+apply: a final row never regresses (fresh plan or error result)", () => {
  let prev = journalOf([31], "2026-12-15T01:00:00.000Z");
  prev = closeoutJournalApply(prev, { id: 31, refund: "refunded", amount: "10",
    refundTx: "a".repeat(64), reclaim: "reclaimed",
    netRecoveredXlm: "2.6", reclaimTx: "b".repeat(64) });
  const fresh = journalOf([31], "2026-12-15T13:00:00.000Z"); // planned again
  const merged = mergeCloseoutJournals(prev, fresh);
  assert.equal(merged.rows[0].stage, "reclaimed");
  const afterError = closeoutJournalApply(merged,
    { id: 31, refund: null, reclaim: null, error: "decrypt failed" });
  assert.equal(afterError.rows[0].stage, "reclaimed");
  assert.equal(afterError.rows[0].error, "");
  assert.ok(/complete,10 USDX,2\.6/.test(closeoutReceiptCsv(afterError)));
});

test("refundTxFromEvents: unique exact refund event wins; wrong id/amount/contract/symbol rejected", () => {
  const ev = (over) => ({ txHash: "a".repeat(64), contractId: CONTRACT,
    topicSymbol: "refund", topicId: 31, amountStroops: 100_000_000n, ...over });
  const q = { claimId: 31, amountStroops: 100_000_000n, contractId: CONTRACT };
  assert.equal(refundTxFromEvents([ev({})], q), "a".repeat(64));
  assert.equal(refundTxFromEvents([ev({ topicId: 32 })], q), null);
  assert.equal(refundTxFromEvents([ev({ amountStroops: 99n })], q), null);
  assert.equal(refundTxFromEvents([ev({ contractId: "C" + "X".repeat(55) })], q), null);
  assert.equal(refundTxFromEvents([ev({ topicSymbol: "reveal" })], q), null);
  assert.equal(refundTxFromEvents([], q), null);
  assert.equal(refundTxFromEvents(null, q), null);
  // duplicate delivery of the same event is still one hash
  assert.equal(refundTxFromEvents([ev({}), ev({})], q), "a".repeat(64));
});

test("refundTxFromEvents: two distinct matching hashes = ambiguous, never guessed", () => {
  const ev = (h) => ({ txHash: h, contractId: CONTRACT,
    topicSymbol: "refund", topicId: 31, amountStroops: 100_000_000n });
  assert.equal(refundTxFromEvents([ev("a".repeat(64)), ev("b".repeat(64))],
    { claimId: 31, amountStroops: 100_000_000n, contractId: CONTRACT }), null);
  assert.equal(refundTxFromEvents([ev("not-a-hash")],
    { claimId: 31, amountStroops: 100_000_000n, contractId: CONTRACT }), null);
});

test("reclaimMergeFromOps: merge INTO sender only; recipient sweep is not a reclaim", () => {
  const ACT = "G" + "A".repeat(55), RECIP = "G" + "R".repeat(55);
  const op = (over) => ({ type: "account_merge", account: ACT, into: SENDER,
    transaction_hash: "c".repeat(64), ...over });
  assert.equal(reclaimMergeFromOps([op({})], ACT, SENDER), "c".repeat(64));
  assert.equal(reclaimMergeFromOps([op({ into: RECIP })], ACT, SENDER), null);
  assert.equal(reclaimMergeFromOps([op({ account: RECIP })], ACT, SENDER), null);
  assert.equal(reclaimMergeFromOps([op({ type: "payment" })], ACT, SENDER), null);
  assert.equal(reclaimMergeFromOps(
    [op({}), op({ transaction_hash: "d".repeat(64) })], ACT, SENDER), null);
  assert.equal(reclaimMergeFromOps(null, ACT, SENDER), null);
});

test("mergeCreditFromEffects: sender native credit only; ambiguous amounts = null", () => {
  const ef = (over) => ({ type: "account_credited", account: SENDER,
    asset_type: "native", amount: "2.5999900", ...over });
  assert.equal(mergeCreditFromEffects([ef({})], SENDER), "2.5999900");
  assert.equal(mergeCreditFromEffects(
    [ef({ account: "G" + "R".repeat(55) })], SENDER), null);
  assert.equal(mergeCreditFromEffects(
    [ef({ asset_type: "credit_alphanum4" })], SENDER), null);
  assert.equal(mergeCreditFromEffects(
    [ef({}), ef({ amount: "1.0" })], SENDER), null);
  assert.equal(mergeCreditFromEffects([ef({ type: "account_debited" })], SENDER), null);
});

test("ambiguous-kill drill (pure): refunding+reclaiming, hashes recovered, receipt complete with float", () => {
  let j = journalOf([31], "2026-12-15T01:00:00.000Z");
  j = closeoutJournalCheckpoint(j, 31, "refunding", { amount: "10" });
  const revived = parseCloseoutJournal(JSON.stringify(j)); // died, tx landed unseen
  assert.equal(revived.rows[0].refundTx, "");
  // resume: chain refunded, hash recovered from refund event; sweep
  // also landed unseen, merge+credit recovered from Horizon records
  const refundTx = refundTxFromEvents(
    [{ txHash: "a".repeat(64), contractId: CONTRACT, topicSymbol: "refund",
       topicId: 31, amountStroops: 100_000_000n }],
    { claimId: 31, amountStroops: 100_000_000n, contractId: CONTRACT });
  const reclaimTx = reclaimMergeFromOps(
    [{ type: "account_merge", account: "G" + "H".repeat(55), into: SENDER,
       transaction_hash: "b".repeat(64) }], "G" + "H".repeat(55), SENDER);
  const net = mergeCreditFromEffects(
    [{ type: "account_credited", account: SENDER, asset_type: "native",
       amount: "2.5999900" }], SENDER);
  const done = closeoutJournalApply(revived, { id: 31, refund: "already",
    amount: "10", refundTx, reclaim: "reclaimed",
    netRecoveredXlm: net, reclaimTx });
  const csv = closeoutReceiptCsv(done);
  assert.ok(csv.includes("a".repeat(64)) && csv.includes("b".repeat(64)));
  assert.ok(/complete,10 USDX,2\.59999/.test(csv));
});

test("receipt: gone WITH recovered float counts it; plain gone counts none", () => {
  let j = journalOf([31, 32], "2026-12-15T01:00:00.000Z");
  j = closeoutJournalApply(j, { id: 31, refund: "already", amount: "10",
    reclaim: "gone", netRecoveredXlm: "2.6", reclaimTx: "b".repeat(64) });
  j = closeoutJournalApply(j, { id: 32, refund: "already", amount: "10",
    reclaim: "gone" });
  assert.ok(/complete,20 USDX,2\.6/.test(closeoutReceiptCsv(j)));
});

test("wiring: cross-tab lock, refund-event + merge recovery best-effort in executor", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes("navigator.locks.request('titipklaim-closeout',{ifAvailable:true}"));
  assert.ok(idx.includes("already running in another tab"));
  assert.ok(idx.includes("await runCloseoutImport(ev)"));
  assert.ok(idx.includes("S.findRefundTx(e.id,chain.amountStroops,rowContract(e))"));
  assert.ok(idx.includes("S.findReclaimMerge(activation.address,wallet.address)"));
  // recovery failure must not block reclaim: both lookups catch-swallowed
  assert.ok(idx.includes("try{res.refundTx=await S.findRefundTx"));
  assert.ok(idx.includes("try{merged=await S.findReclaimMerge"));
  const st = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
  assert.ok(st.includes("rpc.getEvents({"));
  assert.ok(st.includes('scvSymbol("refund")'));
  assert.ok(st.includes("refundTxFromEvents(events"));
  assert.ok(st.includes("reclaimMergeFromOps(ops, activationAddress, senderAddress)"));
  assert.ok(st.includes("mergeCreditFromEffects(effects, senderAddress)"));
});
