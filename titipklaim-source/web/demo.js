// Local simulation of the TitipKlaim contract state machine (same hashes,
// same commit window rules as src/claim.js + contract/src/lib.rs).
// Demo ledger ticks 1/second (real Stellar ~5s/ledger). The testnet path
// lives in stellar.js and talks to the deployed Soroban contract.
export const MIN_COMMIT_AGE = 2, COMMIT_WINDOW = 100;
export const ledgerNow = () => Math.floor(Date.now() / 1000);
import { safeGet, safeSet } from "./storage.js";
const KEY = "titipklaim-demo-v2";
// SISIR59: blocked storage / corrupt JSON degrade to empty, never throw
// into render or into the post-lock success path (loadSent/saveSent).
const parseOr = (raw, fallback) => { try { return JSON.parse(raw || ""); } catch { return fallback; } };
export const loadClaims = () => parseOr(safeGet("local", KEY), {});
export const saveClaims = (c) => safeSet("local", KEY, JSON.stringify(c));

// SISIR60: crypto.subtle exists only in a secure context. Opened over
// http:// on a LAN/preview host or in a restricted frame it is undefined:
// commitment/encrypt died with a cryptic TypeError and decryptPayload's
// catch-all reported "Wrong PIN" for the CORRECT PIN (measured), sending
// the recipient into a guessing loop while expiry runs. Guard the
// capability actually used (not isSecureContext alone), refuse BEFORE
// secret generation too (panel: a secret minted where it cannot be
// committed/encrypted, on a page that can be MITM'd, is not a claim),
// and never fall back to weaker crypto. getRandomValues alone working
// insecurely is not a reason to proceed.
export const SECURE_CONTEXT_ERROR =
  "Secure connection needed — this page was opened without HTTPS (or in a " +
  "restricted frame), so PIN encryption is unavailable here. Reopen the " +
  "same link over https:// and try again; your PIN was not checked and " +
  "the funds are untouched. / Butuh koneksi aman (HTTPS) — buka link yang " +
  "sama lewat https://, PIN belum dicek dan dana tidak tersentuh.";
export function requireSubtle() {
  const s = globalThis.crypto?.subtle;
  if (!s || typeof s.digest !== "function" || typeof s.importKey !== "function")
    throw new Error(SECURE_CONTEXT_ERROR);
  return s;
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const unb64u = (s) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
async function sha256hex(parts) {
  const enc = new TextEncoder();
  const chunks = parts.map((p) => typeof p === "string" ? enc.encode(p)
    : p instanceof ArrayBuffer ? new Uint8Array(p) : p);
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0; for (const c of chunks) { buf.set(c, off); off += c.length; }
  return hex(await requireSubtle().digest("SHA-256", buf));
}
export const commitment = (secretHex, nonce) => { // sender-chosen nonce, not predicted claim id
  const idb = new DataView(new ArrayBuffer(8)); idb.setBigUint64(0, BigInt(nonce));
  return sha256hex(["titipklaim/commitment/v2:", unhex(secretHex), ":", idb.buffer]);
};
export const commitHash = (secretHex, recipient) => sha256hex(["titipklaim/commit/v2:", unhex(secretHex), ":", recipient]);
export const newSecret = () => { requireSubtle(); return hex(crypto.getRandomValues(new Uint8Array(16))); };

export function normalizeUnlock(unlock) { // mirrors src/claim.js
  // SISIR62: PIN told over WhatsApp arrives grouped ("482 913",
  // "482-913") or in full-width digits from some phone keyboards;
  // the claim-code path already stripped separators but the PIN path
  // threw the generic error for the CORRECT PIN (measured 5/6 forms).
  // One canonicalisation: NFKC (full-width -> ASCII), strip space/
  // hyphen, then PIN-or-code. Canonical string is unchanged for plain
  // input, so existing blobs decrypt identically; entropy unchanged.
  const code = String(unlock ?? "").normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g,
      (c) => String(c.charCodeAt(0) - (c.charCodeAt(0) < 0x670 ? 0x660 : 0x6F0)))
    .toUpperCase().replace(/[-\s]/g, "");
  if (/^\d{6}$/.test(code)) return code;
  if (/^[A-Z0-9]{8,32}$/.test(code)) return code;
  throw new Error("Enter the 6-digit PIN or the claim code from the sender.");
}
async function pinKey(pin, salt) {
  const base = await requireSubtle().importKey("raw",
    new TextEncoder().encode(normalizeUnlock(pin)), "PBKDF2", false, ["deriveKey"]);
  return requireSubtle().deriveKey({ name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
// Payload v1 = claim secret only (16B -> 80-char blob). Payload v2 =
// secret + activation seed (48B -> 123-char blob, web/activation.js).
// Both ride the same PIN encryption; the PIN still never touches chain.
export async function encryptPayload(payloadHex, pin) {
  requireSubtle();
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await requireSubtle().encrypt({ name: "AES-GCM", iv }, await pinKey(pin, salt), unhex(payloadHex)));
  return b64u(new Uint8Array([...salt, ...iv, ...ct]));
}
export async function decryptPayload(blob, pin) {
  requireSubtle(); // capability first: never mask it as a wrong PIN
  const raw = unb64u(blob);
  try {
    const pt = await requireSubtle().decrypt({ name: "AES-GCM", iv: raw.slice(16, 28) },
      await pinKey(pin, raw.slice(0, 16)), raw.slice(28));
    return hex(pt);
  } catch {
    // AES-GCM cannot tell a wrong PIN from a damaged blob (panel): say both.
    throw new Error("Wrong PIN/code, or this claim link is damaged — " +
      "recheck the PIN with the sender, or ask for the link again.");
  }
}
export const encryptSecret = encryptPayload;
export const decryptSecret = decryptPayload;
export const freshAddress = () =>
  "G" + [...crypto.getRandomValues(new Uint8Array(55))].map((b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[b % 32]).join("");

// --- Shared UI helpers -------------------------------------------------------
// Escape anything user-typed before it reaches innerHTML (recipient label was
// injected raw in v1 — stored XSS on the sender's own page).
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export function parseFragment(hash) { // mirrors src/claim.js parseClaimFragment
  // SISIR61: claimId domain was unbounded here, 10 digits in rescue.js,
  // and src/claim.js rejected the 123-char v2 blob web/rescue accept
  // (measured: #v.99999999999999999999.<80> parsed to claimId 1e20 --
  // Number rounding past u64, cryptic downstream; src mirror null on
  // v2 links). One domain in all three parsers: blob 80|123, claimId
  // VALUE 0..9999999999 via BigInt (0 is the first claim on a fresh
  // contract, next_id starts 0; leading zeros keep their exact value).
  const m = /^#(?:([vtd])\.)?(\d+)\.([A-Za-z0-9_-]{80}|[A-Za-z0-9_-]{123})$/.exec(hash || "");
  if (!m || BigInt(m[2]) > 9999999999n) return null;
  return { mode: m[1] ?? "d", claimId: Number(m[2]), blob: m[3] };
}
export function xlmToStroops(xlm) { // integer stroops only, never floats
  if (!/^\d+(\.\d{1,7})?$/.test(xlm ?? "")) throw new Error("Amount must be a number with at most 7 decimals.");
  const [whole, frac = ""] = xlm.split(".");
  const s = BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
  if (s <= 0n) throw new Error("Amount must be more than 0.");
  return s;
}
const SENT_KEY = "titipklaim-sent-v1"; // metadata only: never PIN, never secret
export const loadSent = () => { const v = parseOr(safeGet("local", SENT_KEY), []); return Array.isArray(v) ? v : []; };
export const saveSent = (list) => safeSet("local", SENT_KEY, JSON.stringify(list));
