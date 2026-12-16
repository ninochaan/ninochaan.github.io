// Mistake-proof send (SISIR19): the sender-error door. Before this, one
// press locked funds with no read-back, weak PINs (123456/000000) were
// accepted, Indonesian decimal comma "0,5" errored, and "1.000" parsed
// as 1.0 while an Indonesian sender means 1000 (dot = thousand
// separator) — a silent 1000x under-send. Pure logic, browser+Node.
// Cancel exists (v3) but a landed claim is final, so the cheapest safe moment is
// BEFORE locking: parse unambiguously, refuse guessable PINs, and make
// the sender read the envelope back once.

const AMBIGUOUS = (raw) => new Error(
  `"${raw}" is ambiguous: in Indonesia "." groups thousands (1.000 = one thousand), ` +
  `in crypto "." is the decimal point (1.000 = one). Nothing was locked — ` +
  `write it without grouping, e.g. 1000 or 1.5, so there is no guess.`);

// Amount typed by a human -> stroops (BigInt), or a named refusal.
// Accepted: 50 · 50.5 · 0,5 (decimal comma) · 0.500 · 1.000,50 (ID full
// format) · 1,000.50 (US full format). Refused as ambiguous: 1.000 /
// 1,000 / 1.000.000 / 1 000 (grouping that could be a decimal).
// SISIR63: copy-pasted amounts. Measured before: full-width "５０",
// Arabic-Indic "٥٠" and "50 XLM" (pasted from chat/explorer) all
// refused, the last with the WRONG reason (ambiguous grouping).
// Canonicalise first (NFKC + Arabic digit scripts, same as the PIN
// path sisir62), then a trailing ticker is accepted ONLY when the
// caller names the selected asset and it matches -- a mismatched
// ticker ("50 USDC" while XLM selected) is a named refusal, never
// silently stripped into the wrong asset. No asset context (batch)
// keeps ticker forms refused, by name.
export function parseAmountInput(rawInput, assetCode = null) {
  let raw = String(rawInput ?? "").normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g,
      (c) => String(c.charCodeAt(0) - (c.charCodeAt(0) < 0x670 ? 0x660 : 0x6F0)))
    .trim();
  if (!raw) throw new Error("Amount is empty — nothing was locked.");
  const tick = /^(.+?)[\s\u00A0]*([A-Za-z]{2,12})$/.exec(raw);
  if (tick && /\d/.test(tick[1])) {
    if (!assetCode) throw new Error(
      `Amount "${raw}" carries a ticker (${tick[2].toUpperCase()}) but no asset is selected here — write the plain number. Nothing was locked.`);
    if (tick[2].toUpperCase() !== String(assetCode).toUpperCase())
      throw new Error(
        `Amount "${raw}" is in ${tick[2].toUpperCase()} but ${String(assetCode).toUpperCase()} is selected — switch the asset or fix the amount. Nothing was locked.`);
    raw = tick[1].trim();
  }
  if (/\s/.test(raw)) throw AMBIGUOUS(raw);
  let whole = null, frac = "";
  const both = /^(\d{1,3}(?:[.,]\d{3})+)([.,])(\d{1,7})$/.exec(raw);
  if (/^\d{1,3}([.,])\d{3}(?:\1\d{3})+$/.test(raw)) throw AMBIGUOUS(raw);
  if (both && both[1].includes(both[2] === "," ? "." : ",")) {
    // Both separators, last one is the decimal: 1.000,50 / 1,000.50.
    whole = both[1].replace(/[.,]/g, ""); frac = both[3];
  } else if (/^\d+$/.test(raw)) {
    whole = raw;
  } else {
    const m = /^(\d+)([.,])(\d{1,7})$/.exec(raw);
    if (!m) throw new Error(
      `Amount "${raw}" is not a plain number (max 7 decimals, e.g. 50 or 0,5). Nothing was locked.`);
    // Exactly 3 fraction digits after a non-zero whole is the grouping
    // shape in one locale and a decimal in the other: refuse to guess.
    // 0,500 / 0.500 cannot be grouping (leading zero group), so it parses.
    if (m[3].length === 3 && !/^0+$/.test(m[1])) throw AMBIGUOUS(raw);
    whole = m[1]; frac = m[3];
  }
  const stroops = BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0") || "0");
  if (stroops <= 0n) throw new Error("Amount must be more than 0 — nothing was locked.");
  const canonical = frac.replace(/0+$/, "")
    ? `${BigInt(whole)}.${frac.replace(/0+$/, "")}` : `${BigInt(whole)}`;
  return { stroops, canonical };
}

// Guessable-PIN refusal. The PIN encrypts the claim secret in the link;
// if the link leaks, the first guesses an attacker tries are these.
// Returns a named reason, or null when the PIN is not in a known-weak
// shape. (A 6-digit PIN is still only ~20 bits — the strong claim code
// option remains the answer for large amounts; this kills the freebies.)
const COMMON_PINS = new Set([
  "123456", "654321", "123123", "112233", "121212", "111222", "123321",
  "000000", "111111", "222222", "333333", "444444", "555555", "666666",
  "777777", "888888", "999999", "012345", "543210", "102030", "112211",
  "123654", "159753", "147258", "258369", "135790", "246810", "098765",
]);
export function weakPinReason(pin) {
  // SISIR62: judge the canonical PIN the crypto will use -- grouped or
  // full-width "123 456" is the common PIN, not a format error.
  const p = String(pin ?? "").normalize("NFKC")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g,
      (c) => String(c.charCodeAt(0) - (c.charCodeAt(0) < 0x670 ? 0x660 : 0x6F0)))
    .replace(/[-\s]/g, "");
  if (!/^\d{6}$/.test(p)) return "PIN must be exactly 6 digits.";
  if (COMMON_PINS.has(p)) return "That PIN is one of the first anyone guesses if the link leaks.";
  if (/^(\d)\1{5}$/.test(p)) return "Six identical digits is the first guess anyone tries.";
  const d = [...p].map(Number);
  const asc = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  const desc = d.every((x, i) => i === 0 || x === d[i - 1] - 1);
  if (asc || desc) return "A straight number sequence is guessed in the first handful of tries.";
  if (p.slice(0, 3) === p.slice(3)) return "The same three digits twice is a classic first guess.";
  if (p[0] === p[2] && p[2] === p[4] && p[1] === p[3] && p[3] === p[5])
    return "An alternating two-digit pattern is a classic first guess.";
  return null;
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven",
  "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen",
  "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty",
  "seventy", "eighty", "ninety"];
function wordsUnder1000(n) {
  const parts = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
  const rest = n % 100;
  if (rest >= 20) parts.push(TENS[Math.floor(rest / 10)] +
    (rest % 10 ? `-${ONES[rest % 10]}` : ""));
  else if (rest > 0) parts.push(ONES[rest]);
  return parts.join(" ");
}
// "five hundred" next to 500 is what catches the 50-vs-500 typo at
// read-back; digits alone blur. Integer part only, up to billions.
export function amountInWords(canonical) {
  const [wholeRaw, frac = ""] = String(canonical).split(".");
  let n = Number(wholeRaw);
  if (!Number.isSafeInteger(n) || n >= 1e12) return null;
  if (n === 0) return frac ? "zero point " + [...frac].map((c) => ONES[Number(c)]).join(" ") : "zero";
  const scales = [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];
  const parts = [];
  for (const [v, name] of scales) {
    if (n >= v) { parts.push(`${wordsUnder1000(Math.floor(n / v))} ${name}`); n %= v; }
  }
  if (n > 0) parts.push(wordsUnder1000(n));
  return parts.join(" ") + (frac
    ? " point " + [...frac].map((c) => ONES[Number(c)]).join(" ") : "");
}

export function formatGrouped(canonical) {
  const [whole, frac] = String(canonical).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

// The read-back the sender confirms. Throws named refusals for amount
// and weak PIN; warnings (empty label, tiny amount under the activation
// float, large amount on a 6-digit PIN) ride along without blocking.
export function reviewModel({ amountRaw, label, assetCode, deadlineLabel,
  totalText, unlockType, pin }) {
  const { stroops, canonical } = parseAmountInput(amountRaw, assetCode);
  if (unlockType === "pin") {
    const weak = weakPinReason(pin);
    if (weak) throw new Error(
      `${weak} Pick a PIN only you and the recipient would know, or use the strong claim code. Nothing was locked.`);
  }
  const warnings = [];
  if (!String(label ?? "").trim())
    warnings.push("No label — your history row will not say who this was for.");
  if (stroops < 13_000_000n)
    warnings.push("This amount is smaller than the 1.3 XLM activation float that creates their wallet.");
  if (unlockType === "pin" && stroops >= 500_000_000n)
    warnings.push("50+ on a 6-digit PIN: if the link leaks, the PIN is the only lock. The strong claim code is safer for this size.");
  const words = amountInWords(canonical);
  return {
    stroops, canonical,
    headline: `${formatGrouped(canonical)} ${assetCode}` +
      (words ? ` (${words} ${assetCode})` : ""),
    lines: [
      `For: ${String(label ?? "").trim() || "(no label)"}`,
      `They can claim until: ${deadlineLabel}`,
      totalText,
      unlockType === "pin"
        ? "Unlock: your 6-digit PIN, told separately — never inside the link."
        : "Unlock: generated strong claim code, shown once after locking.",
      "You can cancel from Your claims until they claim — once a claim lands it is final, and a fast claim beats a late cancel. Check the amount and the person now.",
    ],
    warnings,
  };
}
