// Claim-link rescue: recipients arrive with a forwarded WhatsApp message, a
// truncated copy, or a printed voucher whose QR will not scan. The claim
// page used to dead-end ("link missing its secret") with no way forward.
// This parses whatever they paste — full URL, surrounding chat text, bare
// fragment — and extracts ONLY the fragment. Callers navigate by setting
// location.hash on this same page, never to a pasted host, so a hostile
// pasted link cannot redirect the recipient anywhere.
// Blob is exactly 80 b64url chars (v1: 16 salt + 12 IV + 16 secret + 16
// GCM tag = 60 bytes) or 123 (v2: + 32-byte activation seed = 92 bytes),
// so a copy truncated by even one character is detected as cut off
// instead of surfacing later as a wrong-PIN error.
// Pure module: identical in browser and Node tests.
const FRAG = /(?:^|[\s#(/])([vtd])\.(\d+)\.([A-Za-z0-9_-]{80}|[A-Za-z0-9_-]{123})(?![A-Za-z0-9_-])/;
const TRUNCATED = /(?:^|[\s#(/])[vtd]\.\d+\.([A-Za-z0-9_-]{1,79}|[A-Za-z0-9_-]{81,122})(?![A-Za-z0-9_-])/;

export function parseClaimInput(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const m = FRAG.exec(text);
  // SISIR61: same claimId value domain as demo/src parsers (0..9999999999
  // via BigInt) -- digit-count cap rejected leading-zero transcriptions
  // of a valid id while the fragment parser rounded huge ids to 1e20.
  if (!m || BigInt(m[2]) > 9999999999n) return null;
  return { mode: m[1], claimId: Number(m[2]), blob: m[3] };
}

export function claimFragment(parsed) {
  return `#${parsed.mode}.${parsed.claimId}.${parsed.blob}`;
}

// Friendly, next-action error for input parseClaimInput rejected. A short
// blob means the copy was cut off mid-link (the common WhatsApp/QR failure);
// anything else means it was never a claim link.
export function rescueError(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "Paste the claim link the sender sent you, or scan the voucher QR.";
  if (TRUNCATED.test(text))
    return "That link looks cut off — the secret part is too short. Copy the whole link again, or ask the sender to resend it.";
  return "That does not look like a TitipKlaim claim link. Paste the full link (it contains #v., #t. or #d.), or scan the voucher QR.";
}
