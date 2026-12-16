// Expiry-race gate (SISIR16): the recipient page used to read chain
// status + ledger ONCE at load, then decrypt, create/fund the wallet
// (spending the sender's activation float), preflight and commit with
// no fresh recheck. Contract boundaries (contract/src/lib.rs):
//   commit: status Open AND now + MIN_COMMIT_AGE <= expiry_ledger
//   reveal: status Open AND now <= expiry_ledger
//           AND commit_ledger + MIN_COMMIT_AGE <= now
//           AND now <= commit_ledger + COMMIT_WINDOW
//   refund: status Open AND now > expiry_ledger
// So starting 1-2 ledgers before expiry, or being the second holder
// of an envelope the first already claimed, burned activation money
// and effort before commit reverted with a generic error. This pure
// gate is consulted with FRESH chain state before any money moves
// (activation spend), again before commit, and before reveal/retry.
// Exactly one principal transfer can ever land: the first of
// reveal/refund flips status out of Open and every later gate blocks.
export const MIN_COMMIT_AGE = 2; // lib.rs MIN_COMMIT_AGE
export const COMMIT_WINDOW = 100; // lib.rs COMMIT_WINDOW
// Starting a fresh claim needs wallet creation + preflight + commit
// tx to land by expiry-2; inside this margin the page warns loudly
// (but still allows the attempt — the gate, not the warning, decides).
export const RACE_WARN_LEDGERS = 24; // ~2 min at ~5s/ledger

const intOrNull = (v) => (Number.isInteger(v) ? v : null);

// phase: "start" (before activation spend / wallet creation),
// "commit" (immediately before commit tx), "reveal" (before reveal
// or its retry; pass commitLedger when known), "refund" (organizer).
// Returns {verdict:"go"|"warn"|"block", reason, ledgersLeft,
// lastCommitLedger, lastRevealLedger, refundFromLedger}.
// reason is a stable key the UI maps to EN/ID copy; unknown or
// malformed chain state blocks — never guess with money.
export function claimRaceGate(input) {
  const { status, nowLedger, expiryLedger,
    phase = "start", commitLedger = null } = input ?? {};
  const now = intOrNull(nowLedger), expiry = intOrNull(expiryLedger);
  const base = { ledgersLeft: null, lastCommitLedger: null,
    lastRevealLedger: null, refundFromLedger: null };
  if (now === null || expiry === null || now < 0 || expiry < 0)
    return { ...base, verdict: "block", reason: "unknown-chain-state" };
  const out = { ...base, ledgersLeft: expiry - now,
    lastCommitLedger: expiry - MIN_COMMIT_AGE,
    lastRevealLedger: expiry, refundFromLedger: expiry + 1 };
  if (status === "claimed")
    return { ...out, verdict: "block", reason: "already-claimed" };
  if (status === "refunded")
    return { ...out, verdict: "block", reason: "already-refunded" };
  if (status === "cancelled")
    return { ...out, verdict: "block", reason: "already-cancelled" };
  if (status !== "open")
    return { ...out, verdict: "block", reason: "unknown-chain-state" };

  if (phase === "cancel") {
    // Sender cancel (v3): Open and not past expiry; past expiry the
    // refund path owns the return. Reveal/cancel race: first wins.
    return now <= expiry
      ? { ...out, verdict: "go", reason: "cancel-eligible" }
      : { ...out, verdict: "block", reason: "expired-refund-to-sender" };
  }
  if (phase === "refund") {
    // Refund wins the race only strictly past expiry; at expiry the
    // recipient can still reveal, so refunding then would revert.
    return now > expiry
      ? { ...out, verdict: "go", reason: "refund-eligible" }
      : { ...out, verdict: "block", reason: "recipient-can-still-claim" };
  }
  if (phase === "reveal") {
    if (now > expiry)
      return { ...out, verdict: "block", reason: "expired-refund-to-sender" };
    const c = intOrNull(commitLedger);
    if (c !== null && now < c + MIN_COMMIT_AGE)
      return { ...out, verdict: "block", reason: "commit-too-fresh",
        waitUntilLedger: c + MIN_COMMIT_AGE };
    if (c !== null && now > c + COMMIT_WINDOW)
      return { ...out, verdict: "block", reason: "commit-window-passed" };
    return now === expiry
      ? { ...out, verdict: "warn", reason: "last-ledger-to-reveal" }
      : { ...out, verdict: "go", reason: "reveal-open" };
  }
  // start / commit: a NEW commit must land by expiry-MIN_COMMIT_AGE,
  // and the reveal it enables by expiry. At expiry-1/expiry the money
  // is still claimable in theory but no new commit can ever land —
  // block BEFORE activation float is spent, say so plainly.
  if (now > expiry)
    return { ...out, verdict: "block", reason: "expired-refund-to-sender" };
  if (now > out.lastCommitLedger)
    return { ...out, verdict: "block", reason: "too-late-to-start" };
  if (now === out.lastCommitLedger)
    return { ...out, verdict: "warn", reason: "last-ledger-to-commit" };
  if (out.ledgersLeft <= RACE_WARN_LEDGERS)
    return { ...out, verdict: "warn", reason: "deadline-very-close" };
  return { ...out, verdict: "go", reason: "claim-open" };
}

// One-line human summary for logs/receipts (English; UI uses i18n keys
// race_<reason>). Never includes secrets — ledger numbers only.
export function raceGateText(gate) {
  if (!gate) return "race gate: unknown";
  const left = gate.ledgersLeft === null ? "?"
    : `${gate.ledgersLeft} ledger(s) to expiry`;
  return `race gate ${gate.verdict}: ${gate.reason} (${left}; ` +
    `last commit ${gate.lastCommitLedger ?? "?"}, ` +
    `last reveal ${gate.lastRevealLedger ?? "?"}, ` +
    `refund from ${gate.refundFromLedger ?? "?"})`;
}
