// Sender history + deadline UX (pure logic, browser + Node identical).
// Market reality: the organizer/sender lives in WhatsApp and forgets which
// envelopes are still open. This module powers the history dashboard
// (totals, filter, expiring-soon), the live expiry countdown both pages
// show, WhatsApp resend/receipt text, and friendly error states.
// Hard rule: nothing here ever carries a PIN or claim code — share text
// says the code travels separately, history CSV excludes link + code.
import { stroopsToXlmBatch, xlmToStroopsBatch, guardCsvCell } from "./batch.js";

export const LEDGER_SECONDS = 5; // Stellar ~5s/ledger; countdowns say "about"

// Seconds -> "6d 4h", "3h 12m", "9m 40s", "45s", "expired".
export function formatCountdown(seconds) {
  const s = Math.floor(Number(seconds));
  if (!Number.isFinite(s) || s <= 0) return "expired";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return s < 7200 ? `${h}h ${m}m ${sec}s` : `${h}h ${m}m`; // ticking visible under 2h
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

// Urgency tier for styling + the expiring filter. <=1h critical, <=24h soon.
export function urgency(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return "expired";
  if (s <= 3600) return "critical";
  if (s <= 86400) return "soon";
  return "ok";
}

export const secondsLeftFromLedgers = (ledgersLeft, ledgerSeconds = LEDGER_SECONDS) =>
  Math.floor(Number(ledgersLeft) * ledgerSeconds);

// Deadline estimate for a sent row: prefer the wall-clock deadlineAt stored
// at creation; old rows (pre-dashboard) only have expiryLedger, so the UI
// falls back to ledger text instead of inventing a date.
export function rowSecondsLeft(row, nowMs = Date.now()) {
  if (row?.status !== "open" || !row?.deadlineAt) return null;
  return Math.floor((row.deadlineAt - nowMs) / 1000);
}

const STATUSES = ["open", "claimed", "refunded", "cancelled"];
// Totals per status in integer stroops (amounts are decimal strings).
export function summarizeHistory(rows) {
  const counts = { open: 0, claimed: 0, refunded: 0, cancelled: 0, other: 0 };
  const totals = { open: 0n, claimed: 0n, refunded: 0n, cancelled: 0n };
  const assetTotals = {}; // non-XLM rows never pollute the XLM totals
  for (const r of rows ?? []) {
    const st = STATUSES.includes(r.status) ? r.status : "other";
    counts[st]++;
    if (st !== "other") {
      try {
        const v = xlmToStroopsBatch(String(r.amount));
        if (!r.asset || r.asset === "XLM") totals[st] += v;
        else {
          assetTotals[r.asset] ??= { open: 0n, claimed: 0n, refunded: 0n, cancelled: 0n };
          assetTotals[r.asset][st] += v;
        }
      } catch { /* skip malformed */ }
    }
  }
  const byAsset = {};
  for (const [code, t] of Object.entries(assetTotals))
    byAsset[code] = { open: stroopsToXlmBatch(t.open),
      claimed: stroopsToXlmBatch(t.claimed), refunded: stroopsToXlmBatch(t.refunded),
      cancelled: stroopsToXlmBatch(t.cancelled) };
  return { counts, total: (rows ?? []).length,
    openXlm: stroopsToXlmBatch(totals.open),
    claimedXlm: stroopsToXlmBatch(totals.claimed),
    refundedXlm: stroopsToXlmBatch(totals.refunded),
    cancelledXlm: stroopsToXlmBatch(totals.cancelled), byAsset };
}

// filter: all|open|claimed|refunded|expiring (open and <=24h left, incl.
// already-expired-but-unrefunded — those need the sender's attention most).
export function filterHistory(rows, { filter = "all", query = "", nowMs = Date.now() } = {}) {
  const q = String(query).trim().toLowerCase();
  return (rows ?? []).filter((r) => {
    if (filter === "expiring") {
      const left = rowSecondsLeft(r, nowMs);
      if (r.status !== "open" || left === null || left > 86400) return false;
    } else if (filter !== "all" && r.status !== filter) return false;
    if (q && !`${r.label ?? ""} #${r.id}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

// WhatsApp resend for one claim. Amount + deadline make it actionable in
// the family group chat; the PIN/code is NEVER in this text by design.
export function waClaimText({ amount, link, secondsLeft = null, label = "", asset = "XLM" }) {
  const when = secondsLeft === null ? ""
    : secondsLeft > 0 ? ` Klaim sebelum ${formatCountdown(secondsLeft)} lagi ya, lewat itu uangnya balik ke pengirim.`
    : " Batas klaimnya sudah lewat.";
  const who = label ? ` buat ${label}` : "";
  return `Ada titipan uang${who}: ${amount} ${asset}. Buka link ini lalu masukkan ` +
    `PIN/kode yang kukirim terpisah (jangan share PIN ke siapa pun): ${link}.${when}`;
}
export const waLink = (text) => "https://wa.me/?text=" + encodeURIComponent(text);

// Receipt the recipient can forward to the sender as proof (no secret, no PIN).
export function waReceiptText({ amount, claimId = null, txUrl = "", asset = "XLM" }) {
  return `Sudah kuklaim: ${amount} ${asset}${claimId != null ? ` (klaim #${claimId})` : ""}. ` +
    `Terima kasih!${txUrl ? ` Bukti transaksi: ${txUrl}` : ""}`;
}

// History CSV for the organizer's records. Deliberately NO claim link and
// NO code: this file is safe to keep/share, unlike the batch manifest.
const csvCell = guardCsvCell; // SISIR67: formula guard, shared with manifest
export function historyCsv(rows) {
  const head = "claim_id,label,amount,asset,status,created_iso,deadline_iso,tx";
  const iso = (ms) => ms ? new Date(ms).toISOString() : "";
  const lines = (rows ?? []).map((r) => [r.id, r.label ?? "", r.amount, r.asset ?? "XLM", r.status,
    iso(r.created), iso(r.deadlineAt), r.tx ?? ""].map(csvCell).join(","));
  return [head, ...lines].join("\n") + "\n";
}

// Friendly error states: every failure names what happened + the next
// action, in words a first-time recipient understands. Unknown errors
// pass through unchanged (never swallow the real message).
export function friendlyError(message) {
  const m = String(message ?? "");
  if (/secure connection needed|koneksi aman/i.test(m))
    return "Butuh koneksi aman (HTTPS): halaman ini dibuka tanpa HTTPS, jadi enkripsi PIN tidak tersedia. Buka link yang sama lewat https:// lalu coba lagi — PIN belum dicek dan dana tetap aman terkunci.";
  if (/wrong pin|wrong code/i.test(m))
    return "PIN/kode salah. Cek lagi PIN dari pengirim (6 digit, tanpa spasi), lalu coba lagi — uangnya tetap aman terkunci.";
  if (/already (claimed|refunded)/i.test(m))
    return "Klaim ini sudah selesai (sudah diklaim/direfund). Minta pengirim cek statusnya; jangan masukkan PIN lagi.";
  if (/expired|deadline passed/i.test(m))
    return "Batas waktu klaim sudah lewat, uang kembali ke pengirim. Minta pengirim kirim ulang kalau masih mau dititipkan.";
  if (/does not match/i.test(m))
    return "Link ini tidak cocok dengan klaimnya (mungkin terpotong saat dicopy). Minta pengirim kirim ulang link lengkapnya.";
  if (/missing its claim secret|not found|does not exist/i.test(m))
    return "Link klaim tidak lengkap/tidak ditemukan. Minta pengirim kirim ulang link-nya, jangan ketik manual.";
  if (/network|fetch|timeout|slow|connection/i.test(m))
    return "Jaringan lambat/putus. Tunggu sebentar lalu coba lagi — jangan tutup halaman ini kalau proses klaim sudah jalan.";
  if (/not funded|friendbot/i.test(m))
    return "Wallet penerima belum terdanai testnet. Tunggu sebentar lalu coba lagi.";
  if (/balance .* does not cover|insufficient/i.test(m))
    return "Saldo tidak cukup untuk nominal + biaya. Kurangi nominal atau tambah saldo dulu.";
  if (/connect a wallet|freighter/i.test(m))
    return "Wallet belum terhubung. Hubungkan Freighter, atau pakai tombol buat wallet testnet.";
  return m;
}
