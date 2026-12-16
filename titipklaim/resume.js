// Resumable sponsored claim (SISIR22): tab/browser death after the
// activation float was spent (or after commit) used to orphan the
// claim — the fresh wallet secret lived only in sessionStorage, so a
// reopen generated a NEW wallet while activation already sponsored
// the old one, and the pending commit stage/ledger was never stored.
// Journal: localStorage, but the wallet secret inside is encrypted
// with the 128-bit claim secret (not the 6-digit PIN — a journal-only
// attacker cannot brute it; opening it needs link+PIN exactly like
// claiming). Plaintext fields are stage metadata only: no PIN, no
// claim secret, no wallet secret. Journal is deleted once the claim
// is claimed AND the backup is confirmed, or on terminal
// refunded/cancelled — it never becomes a permanent key store.
import { encryptPayload, decryptPayload } from "./demo.js";

export const RESUME_STAGES = ["wallet", "activated", "commit-submitted",
  "committed", "reveal-submitted"];
export const resumeKey = (mode, claimId) => `tk-resume-${mode}-${claimId}`;
const ADDR_RE = /^G[A-Z2-7]{55}$/;
const SECRET_RE = /^S[A-Z2-7]{55}$/;

const toHex = (s) => [...new TextEncoder().encode(s)]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => new TextDecoder().decode(
  Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16)));

// Build the stored journal. walletSecret goes in ONLY encrypted.
export async function makeJournal({ mode, claimId, address, walletSecret,
  claimSecretHex, stage, commitLedger = null, activationTx = null }) {
  if (!ADDR_RE.test(address ?? "") || !SECRET_RE.test(walletSecret ?? ""))
    throw new Error("resume journal needs a real wallet address + secret");
  if (!RESUME_STAGES.includes(stage)) throw new Error(`bad resume stage ${stage}`);
  if (!/^[0-9a-f]{32,64}$/i.test(claimSecretHex ?? ""))
    throw new Error("resume journal key must be the claim secret");
  const blob = await encryptPayload(toHex(walletSecret), claimSecretHex);
  return { v: 1, mode, claimId, address, stage,
    commitLedger: Number.isInteger(commitLedger) ? commitLedger : null,
    activationTx: /^[0-9a-f]{64}$/i.test(activationTx ?? "") ? activationTx : null,
    blob, savedAt: Date.now() };
}

// Validate a stored journal's plaintext shape before trusting any of
// it. Corrupt/foreign entries read as absent, never as a wallet.
export function parseJournal(raw, mode, claimId) {
  try {
    const j = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!j || j.v !== 1 || j.mode !== mode || j.claimId !== claimId) return null;
    if (!ADDR_RE.test(j.address ?? "") || !RESUME_STAGES.includes(j.stage)) return null;
    if (typeof j.blob !== "string" || j.blob.length < 40) return null;
    return { ...j,
      commitLedger: Number.isInteger(j.commitLedger) ? j.commitLedger : null,
      activationTx: /^[0-9a-f]{64}$/i.test(j.activationTx ?? "") ? j.activationTx : null };
  } catch { return null; }
}

export async function openJournal(journal, claimSecretHex) {
  const walletSecret = fromHex(await decryptPayload(journal.blob, claimSecretHex));
  if (!SECRET_RE.test(walletSecret))
    throw new Error("resume journal did not open to a wallet secret");
  return walletSecret;
}

// What reopening should do, from chain status + journal stage +
// ledger clock. Pure decision, pinned by tests:
// - terminal refunded/cancelled: journal is dead weight, delete.
// - claimed: restore backup/move-out from the journal wallet (PIN
//   first — the secret only opens with the claim secret).
// - open + committed inside window: skip activation AND commit,
//   wait for min age if needed, reveal from the same wallet.
// - open + committed past window / commit-submitted (response lost,
//   landing unknown): re-commit the SAME wallet (safe overwrite,
//   never reveal blind — a reveal without a landed commit would
//   expose the secret), no second activation spend.
// - open + wallet/activated/reveal-submitted: same wallet, normal
//   preflight (already-funded reads ready), then commit/reveal.
export function resumeDecision({ status, journal, nowLedger,
  expiryLedger, minCommitAge = 2, commitWindow = 100 }) {
  if (!journal) return { action: "fresh" };
  if (status === "refunded" || status === "cancelled")
    return { action: "delete-journal", reason: status };
  if (status === "claimed")
    return { action: "restore-claimed", address: journal.address };
  if (status !== "open") return { action: "fresh" };
  const base = { address: journal.address, stage: journal.stage,
    activationTx: journal.activationTx, skipActivation: true };
  if (journal.stage === "committed" && journal.commitLedger !== null
      && Number.isInteger(nowLedger)) {
    const age = nowLedger - journal.commitLedger;
    if (age >= 0 && age <= commitWindow
        && nowLedger <= expiryLedger)
      return { ...base, action: "reveal-only",
        commitLedger: journal.commitLedger,
        waitUntilLedger: journal.commitLedger + minCommitAge };
    return { ...base, action: "recommit-same-wallet",
      reason: age > commitWindow ? "commit-window-passed" : "commit-ledger-unusable" };
  }
  if (journal.stage === "commit-submitted")
    return { ...base, action: "recommit-same-wallet", reason: "commit-landing-unknown" };
  return { ...base, action: "resume-same-wallet" };
}
