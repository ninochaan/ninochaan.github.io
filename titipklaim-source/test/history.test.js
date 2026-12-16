import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCountdown, urgency, secondsLeftFromLedgers, summarizeHistory,
  filterHistory, waClaimText, waLink, waReceiptText, historyCsv,
  friendlyError, rowSecondsLeft } from "../web/history.js";

test("countdown formats every scale and expiry", () => {
  assert.equal(formatCountdown(6 * 86400 + 4 * 3600 + 9), "6d 4h");
  assert.equal(formatCountdown(3 * 3600 + 12 * 60), "3h 12m");
  assert.equal(formatCountdown(9 * 60 + 40), "9m 40s");
  assert.equal(formatCountdown(45), "45s");
  assert.equal(formatCountdown(0), "expired");
  assert.equal(formatCountdown(-5), "expired");
  assert.equal(secondsLeftFromLedgers(17280), 86400); // 1 day of ledgers
});

test("urgency tiers at the 1h / 24h boundaries", () => {
  assert.equal(urgency(3600), "critical");
  assert.equal(urgency(3601), "soon");
  assert.equal(urgency(86400), "soon");
  assert.equal(urgency(86401), "ok");
  assert.equal(urgency(0), "expired");
});

const NOW = 1_800_000_000_000;
const rows = [
  { id: 6, label: "Ibu Sari", amount: "25", status: "open", created: NOW - 1000, deadlineAt: NOW + 3600e3, tx: "aa" },
  { id: 7, label: "Pak RT", amount: "10.5", status: "claimed", created: NOW - 2000, deadlineAt: NOW + 86400e3, tx: "bb" },
  { id: 8, label: "Budi", amount: "5", status: "open", created: NOW - 3000, deadlineAt: NOW - 60e3, tx: "cc" },
  { id: 9, label: "Sari <img onerror>", amount: "1.25", status: "refunded", created: NOW - 4000, tx: "dd" },
];

test("history summary totals are integer-stroop exact", () => {
  const s = summarizeHistory(rows);
  assert.deepEqual(s.counts, { open: 2, claimed: 1, refunded: 1, cancelled: 0, other: 0 });
  assert.equal(s.openXlm, "30");
  assert.equal(s.claimedXlm, "10.5");
  assert.equal(s.refundedXlm, "1.25");
  assert.equal(summarizeHistory([]).openXlm, "0");
});

test("history filter: status, expiring (incl. overdue open), search", () => {
  assert.deepEqual(filterHistory(rows, { filter: "open", nowMs: NOW }).map(r => r.id), [6, 8]);
  assert.deepEqual(filterHistory(rows, { filter: "expiring", nowMs: NOW }).map(r => r.id), [6, 8]);
  assert.deepEqual(filterHistory(rows, { query: "sari", nowMs: NOW }).map(r => r.id), [6, 9]);
  assert.deepEqual(filterHistory(rows, { query: "#7", nowMs: NOW }).map(r => r.id), [7]);
  assert.equal(rowSecondsLeft(rows[1], NOW), null); // claimed: no countdown
  assert.equal(rowSecondsLeft({ status: "open" }, NOW), null); // old row, no deadlineAt
});

test("WA claim text carries amount+deadline, never a PIN/code", () => {
  const t = waClaimText({ amount: "25", label: "Ibu Sari",
    link: "https://x/claim.html#t.6.blob", secondsLeft: 2 * 86400 });
  assert.match(t, /25 XLM/);
  assert.match(t, /2d 0h/);
  assert.match(t, /terpisah/);
  assert.doesNotMatch(t, /\b\d{6}\b/); // no 6-digit PIN can sneak in
  assert.ok(waLink(t).startsWith("https://wa.me/?text="));
  assert.match(waReceiptText({ amount: "25", claimId: 6 }), /Sudah kuklaim: 25 XLM/);
});

test("history CSV excludes link and code, quotes labels", () => {
  const csv = historyCsv([{ ...rows[3], link: "https://x/#t.9.SECRETBLOB", code: "ABCD-EFGH" }]);
  assert.doesNotMatch(csv, /SECRETBLOB|ABCD-EFGH|claim_link|claim_code/);
  assert.match(csv, /Sari <img onerror>,1.25,XLM,refunded/);
  assert.match(csv, /^claim_id,label,amount,asset,status/);
});

test("friendly errors name the next action; unknown passes through", () => {
  assert.match(friendlyError("Wrong PIN/code — ask the sender"), /PIN\/kode salah/);
  assert.match(friendlyError("Claim is already claimed."), /sudah selesai/);
  assert.match(friendlyError("This claim has expired"), /sudah lewat/);
  assert.match(friendlyError("Network is slow"), /Jaringan lambat/);
  assert.match(friendlyError("Balance 3 XLM does not cover 5 XLM"), /Saldo tidak cukup/);
  assert.equal(friendlyError("some novel chain error"), "some novel chain error");
});
