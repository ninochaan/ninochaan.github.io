// Submit guard (SISIR38): sequence-conflict + ambiguous-timeout
// decisions for classic (Horizon) and Soroban (RPC) submits.
//
// The failure this closes: submitClassic/invoke used to fire one POST
// and throw on any error. Two real phone-network cases broke that:
//  1. Sequence conflict — another tab/tx consumed the account
//     sequence between the account fetch and the submit, so the tx
//     dies tx_bad_seq. That tx provably never landed, so rebuilding
//     with a fresh sequence (and re-signing) is safe and bounded.
//  2. Ambiguous timeout — the POST response is lost (timeout, 5xx,
//     socket drop) AFTER the network may have applied the tx. Blindly
//     rebuilding a second sponsored-create would double-spend float
//     or die op_already_exists with no receipt. The signed tx hash is
//     computable BEFORE sending, so the guard reconciles by hash
//     first: found = landed (return it, never resubmit); not found +
//     sequence consumed by someone else, or timebounds expired with
//     sequence untouched = provably not landed, rebuild is safe;
//     anything else = keep waiting, then fail naming the hash —
//     never a blind second tx.
// Pure decisions, browser+Node, unit-tested; stellar.js wires them.

export const MAX_REBUILDS = 3;
export const GRACE_POLLS = 3;
// Stellar sequence is int64; a tx sequence must fit, so an account
// already at int64 max can never submit again (SISIR39 edge).
export const SEQUENCE_MAX = 9223372036854775807n;
export function sequenceExhausted(accountSeq) {
  try { return BigInt(accountSeq) >= SEQUENCE_MAX; }
  catch { return false; }
}
// Fee ladder for tx_insufficient_fee (surge pricing): each rebuild
// doubles the per-op bid, capped at 8x base. Bounded by the same
// MAX_REBUILDS budget as sequence conflicts — one shared budget, so
// alternating fault types cannot reset the POST count (SISIR39).
export function feeForRebuild(baseFee, rebuildsUsed) {
  const mult = Math.min(2 ** Math.max(0, rebuildsUsed), 8);
  return String(BigInt(baseFee) * BigInt(mult));
}
// Typed submit errors so the UI can tell retry-safe exhaustion
// (provably not landed) from unknown outcome (check hash first).
export function submitError(code, message, hash = null) {
  const e = new Error(message);
  e.code = code; e.hash = hash;
  e.retrySafe = code === "submit-exhausted"
    || code === "sequence-exhausted";
  return e;
}

// Horizon POST /transactions outcome -> next action.
// resultCodes: j.extras.result_codes ({transaction, operations}) or null.
export function classicSubmitDecision({ httpStatus, resultCodes } = {}) {
  if (httpStatus >= 200 && httpStatus < 300) return "landed";
  const txCode = resultCodes?.transaction ?? null;
  // Provably not applied: wrong sequence or expired timebounds.
  // Rebuilding with fresh sequence/timebounds cannot double-apply.
  if (txCode === "tx_bad_seq" || txCode === "tx_too_late"
      || txCode === "tx_too_early")
    return "rebuild";
  // Surge pricing: provably not applied, but rebuilding at the same
  // fee would fail identically — rebuild with an escalated bid.
  if (txCode === "tx_insufficient_fee") return "rebuild-fee";
  // Deterministic rejection (bad auth, insufficient balance, op
  // failure): rebuilding the same ops would fail the same way.
  if (txCode) return "rejected";
  // No result codes: 5xx / gateway / unparseable = the tx may or may
  // not have landed. Reconcile by hash, never blind-rebuild.
  return "ambiguous";
}

// After an ambiguous classic submit, decide from chain reads.
// txFound/txSuccessful: GET /transactions/{hash} (404 = not found).
// accountSeq: current source sequence; txSeq: the submitted tx's
// sequence (accountSeq-at-build + 1). pollsWaited/gracePolls: hash
// lookups can lag ingestion, so a consumed sequence only proves
// "someone else's tx" after a grace window of negative lookups.
export function reconcileDecision({ txFound, txSuccessful, accountSeq,
  txSeq, nowSec, maxTimeSec, pollsWaited = 0, gracePolls = 3,
  competingTxFound = false } = {}) {
  if (txFound) return txSuccessful ? "landed" : "failed-onchain";
  const seq = BigInt(accountSeq), want = BigInt(txSeq);
  if (seq >= want) {
    // Our sequence slot was consumed. SISIR39: a consumed sequence
    // plus a hash miss is NOT proof of a competing tx — Horizon
    // ingestion can lag past any grace window, and rebuilding then
    // collides with our own landed tx (replay caught exactly this).
    // Rebuild only when the competing tx is positively identified
    // in the source account's transaction list (same sequence,
    // different hash); otherwise wait, then fail unknown.
    return competingTxFound ? "rebuild" : "wait";
  }
  // Sequence untouched: our tx has not landed. It still could,
  // until its timebounds expire — after that it provably never will.
  if (maxTimeSec && nowSec > maxTimeSec) return "rebuild";
  return "wait";
}

// Soroban RPC sendTransaction outcome -> next action.
// status: PENDING | DUPLICATE | TRY_AGAIN_LATER | ERROR.
// errorName: TransactionResult switch name when status is ERROR
// (e.g. "txBadSeq"), or null when unparseable.
export function rpcSendDecision({ status, errorName } = {}) {
  if (status === "PENDING" || status === "DUPLICATE") return "poll";
  // Same signed tx, same hash/sequence: resending is idempotent.
  if (status === "TRY_AGAIN_LATER") return "resend-same";
  if (status === "ERROR") {
    if (errorName === "txBadSeq" || errorName === "txTooLate"
        || errorName === "txTooEarly"
        || errorName === "txInsufficientFee")
      return "rebuild";
    return "rejected";
  }
  // Network throw / unknown shape: the tx may have been accepted.
  // Poll by the precomputed hash before doing anything else.
  return "ambiguous";
}
