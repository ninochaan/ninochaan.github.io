// TitipKlaim core logic v2 (framework-free, unit-tested). Mirrors contract/src/lib.rs.
//
// Canonical encodings (JS and Rust MUST agree byte-for-byte):
//   secret      = 16 raw random bytes, hex-encoded (32 chars) off-chain
//   commitment  = sha256("titipklaim/commitment/v2:" || secretBytes || ":" || nonce u64be) — nonce sender-chosen, NOT predicted claim id (interleaved create race)
//   commitHash  = sha256("titipklaim/commit/v2:" || secretBytes || ":" || recipient StrKey utf8)
// The PIN never touches the chain. A 4-6 digit PIN inside a public on-chain
// sha256 commitment is brute-forceable offline in seconds by anyone holding the
// link, so instead the PIN encrypts the secret inside the link itself
// (PBKDF2-HMAC-SHA256 600k + AES-256-GCM). Brute-forcing the PIN then costs
// 600k KDF iterations per guess instead of one sha256.
// Anti front-run: commit posts ONLY commitHash (never secret/PIN — v1 posted
// both in plaintext tx args, which let any observer overwrite the commit and
// steal). An active commit cannot be overwritten for COMMIT_WINDOW_LEDGERS;
// after the window a fresh commit may replace it, so a garbage-commit grief
// delays a claim but cannot lock it until expiry.
import { createHash, randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv, timingSafeEqual } from "node:crypto";

export const MIN_COMMIT_AGE_LEDGERS = 2;
export const COMMIT_WINDOW_LEDGERS = 100; // ~8 min at ~5s/ledger: reveal must land inside
export const MAX_DURATION_LEDGERS = 518_400; // ~30 days
export const MIN_DURATION_LEDGERS = 12; // commit age + inclusion slack
export const STATUS = { OPEN: "open", CLAIMED: "claimed", REFUNDED: "refunded", CANCELLED: "cancelled" };
export const PBKDF2_ITERATIONS = 600_000;

const ADDRESS_RE = /^G[A-Z2-7]{55}$/; // StrKey shape; checksum verified by wallet/SDK layer
export const isStellarAddress = (a) => typeof a === "string" && ADDRESS_RE.test(a);

function secretBytes(secretHex) {
  if (typeof secretHex !== "string" || !/^[0-9a-f]{32,64}$/.test(secretHex) || secretHex.length % 2)
    throw new Error("secret must be 16-32 bytes hex");
  return Buffer.from(secretHex, "hex");
}
const sha256 = (buf) => createHash("sha256").update(buf).digest();
export const newSecret = () => randomBytes(16).toString("hex"); // 128-bit

export function commitment(secretHex, nonce) {
  if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error("nonce must be a u64 integer");
  const id = Buffer.alloc(8); id.writeBigUInt64BE(BigInt(nonce));
  return sha256(Buffer.concat([Buffer.from("titipklaim/commitment/v2:"), secretBytes(secretHex), Buffer.from(":"), id])).toString("hex");
}
export const claimCommit = (secretHex, recipient) => {
  if (!isStellarAddress(recipient)) throw new Error("recipient must be a Stellar address");
  return sha256(Buffer.concat([Buffer.from("titipklaim/commit/v2:"), secretBytes(secretHex), Buffer.from(":"), Buffer.from(recipient)])).toString("hex");
};
const eqHex = (a, b) => {
  const ba = Buffer.from(a ?? "", "hex"), bb = Buffer.from(b ?? "", "hex");
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
};

// --- PIN-encrypted secret for the claim link (fragment only, never a server) ---
const b64u = (buf) => buf.toString("base64url");
// Unlock factor: a 6-digit PIN (easy to tell family, ~20 bits — only as safe
// as the separate channel + short expiry) or a generated strong code
// (12 Crockford chars, ~60 bits) for when the link may leak. Panel objection
// 14 Dec: PIN-only is offline-guessable if the link is stolen.
export function normalizeUnlock(unlock) {
  // SISIR62 mirror of web/demo.js: grouped/full-width PIN canonicalises
  // to the same string plain input always produced (old blobs intact).
  const code = String(unlock ?? "").normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g,
      (c) => String(c.charCodeAt(0) - (c.charCodeAt(0) < 0x670 ? 0x660 : 0x6F0)))
    .toUpperCase().replace(/[-\s]/g, "");
  if (/^\d{6}$/.test(code)) return code;
  if (/^[A-Z0-9]{8,32}$/.test(code)) return code;
  throw new Error("unlock must be a 6-digit PIN or a claim code");
}
export function encryptSecret(secretHex, pin, iterations = PBKDF2_ITERATIONS) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = pbkdf2Sync(normalizeUnlock(pin), salt, iterations, 32, "sha256");
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(secretBytes(secretHex)), cipher.final()]);
  return b64u(Buffer.concat([salt, iv, ct, cipher.getAuthTag()]));
}
export function decryptSecret(blob, pin, iterations = PBKDF2_ITERATIONS) {
  const raw = Buffer.from(blob ?? "", "base64url");
  if (raw.length < 16 + 12 + 16 + 16) throw new Error("bad claim link");
  const [salt, iv, tag] = [raw.subarray(0, 16), raw.subarray(16, 28), raw.subarray(raw.length - 16)];
  const key = pbkdf2Sync(normalizeUnlock(pin), salt, iterations, 32, "sha256");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(raw.subarray(28, raw.length - 16)), decipher.final()]).toString("hex");
  } catch { throw new Error("wrong PIN"); }
}

// --- Money: integer stroops only, never floats (1 XLM = 10^7 stroops) ---
export function xlmToStroops(xlm) {
  if (typeof xlm !== "string" || !/^\d+(\.\d{1,7})?$/.test(xlm)) throw new Error("amount must be a decimal string, max 7 dp");
  const [whole, frac = ""] = xlm.split(".");
  const stroops = BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) throw new Error("amount must be > 0");
  return stroops;
}
function toStroops(v) {
  const n = typeof v === "bigint" ? v : (Number.isSafeInteger(v) ? BigInt(v) : null);
  if (n === null || n <= 0n) throw new Error("amountStroops must be a positive integer");
  return n;
}

export function createClaim({ id, sender, amountStroops, asset = "XLM", expiryLedger, currentLedger, secret, nonce = 0 }) {
  if (!isStellarAddress(sender)) throw new Error("sender must be a Stellar address");
  if (!Number.isSafeInteger(expiryLedger) || !Number.isSafeInteger(currentLedger))
    throw new Error("expiryLedger and currentLedger must be integers");
  if (expiryLedger < currentLedger + MIN_DURATION_LEDGERS) throw new Error("expiry too soon to claim");
  if (expiryLedger > currentLedger + MAX_DURATION_LEDGERS) throw new Error("expiry too far (max ~30 days)");
  return { id, sender, amountStroops: toStroops(amountStroops), asset, expiryLedger,
           status: STATUS.OPEN, nonce, commitment: commitment(secret, nonce), commits: {}, recipient: null };
}

export function commitClaim(claim, { commitHash, recipient, ledger }) {
  if (claim.status !== STATUS.OPEN) throw new Error("claim not open");
  if (!isStellarAddress(recipient)) throw new Error("recipient must be a Stellar address");
  if (!/^[0-9a-f]{64}$/.test(commitHash ?? "")) throw new Error("commitHash must be sha256 hex");
  if (ledger + MIN_COMMIT_AGE_LEDGERS > claim.expiryLedger) throw new Error("too close to expiry to commit");
  return { ...claim, commits: { ...claim.commits, [recipient]: { hash: commitHash, ledger } } };
}

export function revealClaim(claim, { secret, recipient, ledger }) {
  if (claim.status !== STATUS.OPEN) throw new Error("claim not open");
  const commit = claim.commits[recipient];
  if (!commit) throw new Error("commit step required first");
  if (ledger > claim.expiryLedger) throw new Error("claim expired");
  if (ledger - commit.ledger < MIN_COMMIT_AGE_LEDGERS) throw new Error("commit too fresh");
  if (ledger > commit.ledger + COMMIT_WINDOW_LEDGERS) throw new Error("commit window passed: re-commit");
  if (!eqHex(commitment(secret, claim.nonce ?? 0), claim.commitment)) throw new Error("wrong secret");
  if (!eqHex(claimCommit(secret, recipient), commit.hash)) throw new Error("commit mismatch");
  return { ...claim, status: STATUS.CLAIMED, recipient };
}

export function refundExpired(claim, { ledger }) {
  if (claim.status !== STATUS.OPEN) throw new Error("claim not open");
  if (ledger <= claim.expiryLedger) throw new Error("not expired yet");
  return { ...claim, status: STATUS.REFUNDED };
}

// Sender cancel (v3 contract, SISIR21): sender-only, Open only, up to
// expiry; after expiry refund owns the return. Not gated on commits —
// a garbage commit must never grief-lock the sender (see lib.rs).
export function cancelClaim(claim, { sender, ledger }) {
  if (claim.status !== STATUS.OPEN) throw new Error("claim not open");
  if (sender !== claim.sender) throw new Error("only the sender can cancel");
  if (ledger > claim.expiryLedger) throw new Error("expired: use refund");
  return { ...claim, status: STATUS.CANCELLED };
}

// Link fragment: #v.<id>.<blob> = v3 contract (cancel-capable),
// #t.<id>.<blob> = legacy v2 contract, #d.<id>.<blob> = Stellar testnet claim, #d.<id>.<blob> =
// local demo claim. Legacy #<id>.<blob> links parse as demo. The blob is the
// PIN-encrypted secret; it lives only in the fragment, never sent to a server.
export const claimLink = (base, claimId, encryptedBlob, mode = "t") => {
  if (!["v", "t", "d"].includes(mode)) throw new Error("mode must be v (v3), t (legacy v2) or d (demo)");
  return `${base.replace(/\/$/, "")}/claim.html#${mode}.${claimId}.${encryptedBlob}`;
};
export function parseClaimFragment(hash) {
  // SISIR61: mirror web/demo.js exactly -- blob 80|123 (v2 payload),
  // claimId value 0..9999999999 via BigInt, never Number-rounded.
  const m = /^#(?:([vtd])\.)?(\d+)\.([A-Za-z0-9_-]{80}|[A-Za-z0-9_-]{123})$/.exec(hash || "");
  if (!m || BigInt(m[2]) > 9999999999n) return null;
  return { mode: m[1] ?? "d", claimId: Number(m[2]), blob: m[3] };
}
