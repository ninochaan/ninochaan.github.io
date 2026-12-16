// SISIR33 contention-safe settle queue (organizer desk at scale).
// SISIR34: fee-pressure retry + journal snapshot/restore (restart
// mid-settlement: settled keys dedupe after restore, pending resume).
// SISIR36: failed-key retry. A transient failure (RPC timeout, not
// bad-seq/fee) used to POISON its key for the whole session: byKey
// kept the rejected promise, so every resubmit deduped to the same
// rejection and run() never re-ran - only a restart/journal restore
// recovered the envelope. Found by mixed-sequence fuzz design
// (claim/cancel/refund/crash interleaved with transient failures).
// Fix: dedupe covers in-flight + settled only; on failure the key is
// evicted from byKey (stays pending in the journal), so a resubmit
// retries for real. Settled keys still dedupe forever.
// SISIR35: journal integrity. The sisir34 journal was a plain
// {settled,pending} blob: a corrupted/tampered restore (truncated
// storage write, another tab, hand-edited localStorage) could DROP a
// settled key and resurrect its envelope for a second payout, or
// inject a pending key. snapshot() now emits {v:2, settled, pending,
// checksum} (FNV-1a over the canonical sorted form - tamper-evidence
// against corruption/casual edits, NOT a signature, stated plainly).
// Restore REFUSES a v2 journal whose checksum mismatches (named
// error, nothing runs) instead of silently trusting it; malformed
// shapes are rejected by name; duplicate keys dedupe; a key in both
// settled and pending resolves settled-wins (never re-runs). Legacy
// v1 journals (no v/checksum, pre-sisir35 storage) still restore but
// are flagged legacy in stats so the gap is visible, not hidden.
// Problem: settling many envelopes at once fires many txs from the
// SAME source account (sender cancels/refunds). Fired naively in
// parallel they collide on sequence number (tx_bad_seq) and a
// double-click / resume race can submit the same envelope twice.
// This queue is the product fix, used by batch close-out in
// index.html and by the live 100-envelope shuffled-contention drill:
//  - same-source work is serialised (one in flight per source),
//  - distinct sources run in parallel up to maxParallel,
//  - duplicate key submissions are deduped to the SAME promise
//    (the envelope settles once, however many times it is fired),
//  - a bad-seq rejection (sequence moved under us: another tab /
//    wallet tx landed first) retries with a fresh sequence read
//    inside run(), bounded, with backoff - never a blind resend of
//    a tx that may have landed (run() must re-read chain state),
//  - a fee-pressure rejection (tx_insufficient_fee under surge)
//    retries bounded; run(attempt) must raise its fee bid,
//  - snapshot() exports {settled, pending} journal; a new queue
//    built with that journal dedupes settled keys WITHOUT re-running
//    (no double payout after browser/process death) and lets pending
//    keys resume. Failed keys stay pending in the journal and are
//    retryable in-session by resubmitting (sisir36).
export function isBadSeqError(err) {
  const m = String((err && err.message) || err || "");
  return /tx_bad_seq|bad_seq|sequence.*(mismatch|too (low|high))|invalid sequence/i.test(m);
}
export function isFeePressureError(err) {
  const m = String((err && err.message) || err || "");
  return /tx_insufficient_fee|insufficient fee|fee.*too low|surge.*fee/i.test(m);
}

// Canonical form: settled sorted, pending sorted by key. Any change
// to membership changes the checksum; key order does not.
function canonicalJournal(settled, pending) {
  return JSON.stringify({
    s: [...settled].sort(),
    p: pending.map((e) => [e.key, e.source]).sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  });
}
export function journalChecksum(settled, pending) {
  const s = canonicalJournal(settled, pending);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

// Validate + normalise a restore journal. Throws a NAMED error on
// anything untrustworthy - restore must fail closed (nothing runs)
// rather than guess which envelopes already paid out.
export function validateJournal(journal) {
  if (journal == null) return { settled: [], pending: [], legacy: false };
  if (typeof journal !== "object" || Array.isArray(journal))
    throw new Error("settle journal malformed: not an object - refusing restore");
  const { settled, pending } = journal;
  if (!Array.isArray(settled) || settled.some((k) => typeof k !== "string" || !k))
    throw new Error("settle journal malformed: settled must be non-empty strings - refusing restore");
  if (!Array.isArray(pending) || pending.some((e) =>
    !e || typeof e.key !== "string" || !e.key || typeof e.source !== "string"))
    throw new Error("settle journal malformed: pending entries need {key,source} strings - refusing restore");
  const settledSet = new Set(settled);
  const pendingByKey = new Map();
  for (const e of pending)
    if (!settledSet.has(e.key) && !pendingByKey.has(e.key))
      pendingByKey.set(e.key, { key: e.key, source: e.source });
  const norm = { settled: [...settledSet], pending: [...pendingByKey.values()] };
  if (journal.v === 2) {
    // Checksum is over the journal AS STORED (pre-normalisation), so
    // even a duplicate-injection edit is detected.
    if (journal.checksum !== journalChecksum(settled, pending))
      throw new Error("settle journal checksum mismatch: stored journal was corrupted or edited - refusing restore, no envelope will re-run from it");
    return { ...norm, legacy: false };
  }
  if (journal.v != null)
    throw new Error(`settle journal version ${journal.v} unknown - refusing restore`);
  return { ...norm, legacy: true }; // v1 pre-sisir35: accepted, flagged
}

export function createSettleQueue({ maxParallel = 8, maxBadSeqRetries = 12,
  maxFeeRetries = 8, backoffMs = 400, journal = null,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const restored = validateJournal(journal); // throws named, fail-closed
  const byKey = new Map();       // key -> promise (dedupe, incl. settled)
  const sourceChain = new Map(); // source -> tail promise (serial per source)
  const settledKeys = new Set(restored.settled);
  const pendingKeys = new Map(); // key -> source (submitted, not settled)
  let running = 0;
  const waiters = [];
  const stats = { submitted: 0, deduped: 0, retries: 0, feeRetries: 0,
    restoredDeduped: 0, completed: 0, failed: 0, retriedAfterFailure: 0, maxConcurrent: 0,
    journalLegacy: restored.legacy ? 1 : 0,
    journalSettled: restored.settled.length,
    journalPending: restored.pending.length };
  for (const key of settledKeys)
    byKey.set(key, Promise.resolve({ restored: true, key }));

  const acquire = () => running < maxParallel
    ? (running++, stats.maxConcurrent = Math.max(stats.maxConcurrent, running),
       Promise.resolve())
    : new Promise((res) => waiters.push(res));
  const release = () => {
    const next = waiters.shift();
    if (next) next(); // slot handed over, running unchanged
    else running--;
  };

  async function runWithRetry(run) {
    let badSeq = 0, fee = 0;
    for (let attempt = 0; ; attempt++) {
      try { return await run(attempt); }
      catch (err) {
        if (isBadSeqError(err) && badSeq < maxBadSeqRetries) {
          badSeq++; stats.retries++;
        } else if (isFeePressureError(err) && fee < maxFeeRetries) {
          fee++; stats.feeRetries++;
        } else throw err;
        await sleep(backoffMs * (attempt + 1));
      }
    }
  }

  // submit({key, source, run}) -> promise for run()'s result.
  // key: envelope identity (claim id + action). source: tx source
  // account address. run(attempt): performs ONE attempt, re-reading
  // chain state + sequence each time, raising fee bid on retry.
  function submit({ key, source, run }) {
    stats.submitted++;
    if (key != null && byKey.has(key)) {
      stats.deduped++;
      if (restored.settled.includes(key) && pendingKeys.get(key) === undefined)
        stats.restoredDeduped++;
      return byKey.get(key);
    }
    if (key != null && pendingKeys.has(key) && !byKey.has(key))
      stats.retriedAfterFailure++; // resubmit of a failed key: real retry
    if (key != null) pendingKeys.set(key, source);
    const prev = sourceChain.get(source) || Promise.resolve();
    const p = prev.catch(() => {}).then(async () => {
      await acquire();
      try {
        const out = await runWithRetry(run);
        stats.completed++;
        if (key != null) { settledKeys.add(key); pendingKeys.delete(key); }
        return out;
      } catch (err) { stats.failed++;
        // Evict the rejected promise: dedupe is for in-flight/settled,
        // a failed envelope must be retryable in-session (sisir36).
        if (key != null && byKey.get(key) === p) byKey.delete(key);
        throw err; }
      finally { release(); }
    });
    sourceChain.set(source, p);
    if (key != null) byKey.set(key, p);
    return p;
  }

  function snapshot() {
    const settled = [...settledKeys];
    const pending = [...pendingKeys].map(([key, source]) => ({ key, source }));
    return { v: 2, settled, pending,
      checksum: journalChecksum(settled, pending) };
  }

  return { submit, snapshot, stats: () => ({ ...stats }) };
}
