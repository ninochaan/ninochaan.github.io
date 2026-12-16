// Batch amplop (distribution desk): one organizer funds many individual
// TitipKlaim envelopes — THR, payroll, aid — for people without wallets.
// Pure logic, browser + Node identical. Each row stays its OWN escrow claim
// on the deployed contract (no pooled accounting, no contract change):
// one recipient's claim/refund can never touch another envelope.
// A printed voucher (QR + code together) is a BEARER instrument — anyone
// holding both can claim. The UI says so; codes are never persisted.
// SISIR8: batch stablecoin envelopes — principal in the asset, activation
// float 2.6 XLM/envelope (sponsors account+trustline, SISIR7 math), two
// balances planned/checked separately, never summed into one number.
// SISIR4: every testnet envelope also carries sender-funded activation
// (1.3 XLM sponsored-reserve, seed code-encrypted in the v2 voucher
// link; pre-SISIR6 envelopes carried 2.2) so batch
// recipients need no friendbot either — the last friendbot path.
import { ACTIVATION_FUND_STROOPS, LEGACY_ACTIVATION_FUND_STROOPS,
  SPONSORED_RESERVE_STROOPS, activationFundStroops } from "./activation.js";
import { assetByCode } from "./asset.js";
import { parseAmountInput } from "./sendguard.js";
export const MAX_BATCH = 10;
export const BATCH_ACTIVATION_STROOPS = ACTIVATION_FUND_STROOPS;

export function xlmToStroopsBatch(xlm, assetCode = null) { // SISIR19 guard; SISIR64 asset context
  return parseAmountInput(xlm, assetCode).stroops;
}
export function stroopsToXlmBatch(stroops) {
  const s = BigInt(stroops), whole = s / 10_000_000n, frac = String(s % 10_000_000n).padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// One recipient per line: "Label, amount" (comma, semicolon or tab).
// Labels may be quoted CSV-style. A header row (label/name, amount) is skipped.
function splitRow(line) {
  // SISIR19: with ; or tab as the delimiter, a comma is a decimal comma
  // ("Ibu Sari; 0,5"), not a cell separator.
  const seps = /[;\t]/.test(line) ? [";", "\t"] : [","];
  const cells = []; let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (seps.includes(c)) { cells.push(cur); cur = ""; }
    else cur += c;
  }
  cells.push(cur);
  return cells.map((x) => x.trim());
}

// SISIR65: enumerated/bulleted paste. Measured before: the natural
// chat form "1. Ibu Sari, 50 XLM\n2. Budi, 25 XLM" (or "- Ibu Sari")
// parsed with the enumeration INSIDE the label -- voucher polluted
// and fingerprint different from the same list unnumbered, so the
// retry/resume double-fund guard (fingerprint+index) was bypassed
// by renumbering. Strip a leading enumeration/bullet only with an
// explicit delimiter (panel: bare "12 Jalan Melati" is a label, not
// an enumeration) and only when the rest carries a letter (a bare
// numeral label stays). Plain labels untouched, so existing
// fingerprints for unnumbered lists are unchanged.
// SISIR66: label canonicalisation for identity. Measured before: the
// same list re-pasted lowercase / double-spaced / NBSP-spaced hashed
// to three different fingerprints (b31ba5fa / bc1bd1bc / b8df184f /
// b2d058c2), so the fingerprint+index retry/resume double-fund guard
// was bypassed by retyping the list with different case or spacing --
// although the duplicate-label check already lowercased. Display label
// keeps its case, whitespace collapsed; identity (fingerprint +
// duplicates + resume match) uses NFKC + collapse + lowercase.
// SISIR68: invisible-format identity. Measured before: "Ibu\u200b Sari"
// / "Ibu Sari\u200d" / soft-hyphen / word-joiner variants render
// identical to "Ibu Sari" but hashed to different fingerprints and
// missed the duplicate check -- the double-fund guard bypassed by
// an invisible character. Identity drops Unicode format chars
// (Cf: ZWSP/ZWNJ/ZWJ/SHY/WJ/BOM/bidi) + variation selectors (same
// rule as the PetFinder pilot identity); display keeps ZWJ/ZWNJ
// (panel: joiners are meaningful in some scripts) and strips only
// the non-joiner invisibles at parse. Honest hole: recipients
// distinguished ONLY by a joiner now collide in identity -- the
// guard errs toward refusing a double-fund, named.
// SISIR77: homoglyph identity (hole named sisir68). Measured before:
// "Ibu Sari" (Latin a) vs "Ibu S\u0430ri" (Cyrillic а) render identical
// but canonical identity differed, duplicates=[] with both in one list,
// fingerprints b1626f846b29eeee8 vs bd80105fd4f5f27bd -- the homoglyph
// twin bypassed duplicate check + resume and double-funded. Identity
// folds a small visual-confusable skeleton (Cyrillic/Greek lookalikes
// of Latin letters) to Latin; display label is untouched. Honest hole:
// recipients distinguished ONLY by a confusable-script letter now
// collide in identity -- same err-toward-refusing rule as sisir68;
// confusables outside this map (e.g. Armenian) stay distinct, named.
const INVISIBLE_IDENTITY = /\p{Cf}|[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
const INVISIBLE_DISPLAY = /[\u00AD\u200B\u2060\uFEFF\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
// Panel agy Carbon panel-sisir77: naive pre-lowercase map breaks
// case-invariance (Greek \u039D->n vs \u03BD->v). Lowercase FIRST, then
// per-token: mixed Latin+Cyrillic/Greek token uses the visual map
// (\u03BD->v in "E\u03BDa"=Eva); single-script token uses case-paired
// folding (\u03BD->n, so \u039D\u0399\u039A\u039F\u03A3 = \u03BD\u03B9\u03BA\u03BF\u03C2 = nikos). NFC re-run
// after mapping recomposes combining marks (Caf\u0435+U+0301 = Caf\u00E9).
const CONFUSABLE_VISUAL = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p",
  "\u0441": "c", "\u0445": "x", "\u0443": "y", "\u0456": "i",
  "\u0458": "j", "\u0455": "s", "\u04BB": "h", "\u043A": "k",
  "\u0457": "i", "\u04CF": "l",
  "\u043C": "m", "\u043D": "h", "\u0442": "t", "\u0432": "b",
  "\u03B1": "a", "\u03B5": "e", "\u03B9": "i", "\u03BA": "k",
  "\u03BD": "v", "\u03BF": "o", "\u03C1": "p", "\u03C4": "t",
  "\u03C5": "u", "\u03C7": "x", "\u03C9": "w", "\u03B2": "b",
  "\u03B7": "h", "\u03BC": "m", "\u03B6": "z", "\u03C3": "s",
  "\u03C2": "s",
};
const CONFUSABLE_SINGLE = { ...CONFUSABLE_VISUAL,
  "\u03BD": "n", "\u03C5": "y" };
export function canonicalBatchLabel(label) {
  const base = String(label ?? "").normalize("NFKC")
    .replace(INVISIBLE_IDENTITY, "").toLowerCase();
  return base.split(/(\s+)/).map((tok) => {
    const map = /[a-z\u00C0-\u024F]/.test(tok)
      ? CONFUSABLE_VISUAL : CONFUSABLE_SINGLE;
    return tok.replace(/[\u0400-\u04FF\u0370-\u03FF]/g,
      (c) => map[c] ?? c);
  }).join("").normalize("NFC").replace(/\s+/g, " ").trim();
}
function stripListMarker(label) {
  const m = /^(?:\d{1,3}\s*[.)\]:]|\[\d{1,3}\]|\d{1,3}\s*[-–]\s|[-*•·]\s+)\s*(.+)$/
    .exec(label);
  return m && /\p{L}/u.test(m[1]) ? m[1].trim() : label;
}

// SISIR64: batch ticker rows. Measured before: "Ibu Sari, 50 XLM"
// refused every row ("no asset is selected here") although the batch
// UI HAS an asset selector and the agent plan HAS an asset field --
// context existed, just never threaded (sisir63 named the hole).
// Matching ticker now accepted, mismatched row refused by name,
// no-context callers keep the refusal. row.amount is canonical plain
// (manifest/agent-reconcile parse it context-free) and row.asset
// rides with it (panel: amount must not travel asset-blind).
// SISIR70: spreadsheet-column paste. Measured before: the natural
// Excel/Sheets copy "No\tNama\tJumlah / 1\tIbu Sari\t50" errored on
// EVERY line (exactly-2-cells rule), as did a unit header ("Nama
// Penerima, Jumlah (XLM)"), a trailing comma, a note column
// ("Ibu Sari, 50, THR 2026") and a phone column. Lever, panel-shaped:
// trailing EMPTY cells dropped (interior empties never — positional
// shift); header skipped only as the FIRST content line, both
// lexicons present, and surfaced via headerSkipped (a data row read
// as header is a silent omission); extra columns accepted only when
// exactly one money-shaped cell exists — leading 1-3 digit index
// before a name-shaped label, phone-shaped middle column, or
// non-numeric trailing note — and every ignored column is echoed in
// ignoredColumns (note text included: "untuk Budi" is a wrong-person
// vector if dropped silently; phone counted, not echoed). Two
// parseable amounts refuse as ambiguous, never pick one.
const HEADER_LABEL = /^(label|name|recipient( name)?|nama( penerima)?|penerima)$/i;
const HEADER_AMOUNT = /^(amount|jumlah|nominal|nilai|xlm|usdx)( \(?[a-z]{2,12}\)?)?$/i;
const HEADER_OTHER = /^(no\.?|nomor|#|catatan|note|keterangan|telepon|phone|no\.? ?hp|whatsapp|wa)$/i;
const PHONE_LIKE = /^(\+?62|0)8[\d\s-]{7,14}$/;
const HEADER_INDEX = /^(no\.?|nomor|#)$/i;
const HEADER_PHONE = /^(telepon|phone|no\.? ?hp|whatsapp|wa)$/i;
const HEADER_NOTE = /^(catatan|note|keterangan)$/i;
// SISIR72: amount-first WITH extra columns + header-bound order +
// WhatsApp dash/colon form. Measured before: "50, Ibu Sari,
// THR 2026" errored, "50, Ibu Sari, 081234567890" funded the
// PHONE as amount (index strip ate the real 50), header
// "No,Jumlah,Nama / 1,50,Ibu Sari" errored although the header
// declares the order, and WA recap "1. Ibu Sari - 50" errored.
// Lever (agy Neon work leg, panel-sisir72): header binds column
// roles when cell count matches; headerless amount-first 3-col
// accepts only sole-money + name + note/phone (two money cells
// keep the index reading, never guess); index+amount-first
// headerless only on a strict 1..N sequence (single "1, 50, X"
// still refuses); dash/colon single-cell form needs spaced
// separator + sole amount, hyphenated names intact. All echoed.
export function parseBatchList(text, assetCode = null) {
  const rows = [], errors = [], ignoredColumns = [];
  let headerSkipped = 0, seenContent = false;
  const amountOk = (c) => { try { parseAmountInput(c, assetCode); return true; }
    catch { return false; } };
  const isPhone = (c) => PHONE_LIKE.test(String(c).replace(/[\s-]/g, ""));
  const lines = String(text ?? "").split(/\r?\n/);
  const contentCells = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const cs = splitRow(line);
    while (cs.length > 2 && cs[cs.length - 1] === "") cs.pop();
    contentCells.push(cs);
  }
  let headerRoles = null;
  if (contentCells.length && contentCells[0].length >= 3
      && contentCells[0].length <= 4
      && contentCells[0].every((c) => HEADER_LABEL.test(c)
        || HEADER_AMOUNT.test(c) || HEADER_OTHER.test(c))) {
    const roles = contentCells[0].map((c) => HEADER_LABEL.test(c) ? "label"
      : HEADER_AMOUNT.test(c) ? "amount" : HEADER_INDEX.test(c) ? "index"
      : HEADER_PHONE.test(c) ? "phone" : "note");
    if (roles.filter((r) => r === "label").length === 1
        && roles.filter((r) => r === "amount").length === 1)
      headerRoles = roles;
  }
  const dataCells = headerRoles || (contentCells.length
    && contentCells[0].length >= 2 && contentCells[0].length <= 4
    && contentCells[0].some((c) => HEADER_LABEL.test(c))
    && contentCells[0].some((c) => HEADER_AMOUNT.test(c))
    && contentCells[0].every((c) => HEADER_LABEL.test(c)
      || HEADER_AMOUNT.test(c) || HEADER_OTHER.test(c)))
    ? contentCells.slice(1) : contentCells;
  const seqIndexAmountFirst = dataCells.length >= 2
    && dataCells.every((cs, k) => cs.length === 3
      && cs[0] === String(k + 1) && amountOk(cs[1])
      && /\p{L}/u.test(cs[2]) && !amountOk(cs[2]))
    && !dataCells.every((cs, k) => k === 0
      || Number(cs[1]) === Number(dataCells[k - 1][1]) + 1);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    let cells = splitRow(line);
    while (cells.length > 2 && cells[cells.length - 1] === "") cells.pop();
    const isFirst = !seenContent; seenContent = true;
    if (isFirst && cells.length >= 2 && cells.length <= 4
        && cells.some((c) => HEADER_LABEL.test(c))
        && cells.some((c) => HEADER_AMOUNT.test(c))
        && cells.every((c) => HEADER_LABEL.test(c) || HEADER_AMOUNT.test(c)
          || HEADER_OTHER.test(c))) { headerSkipped++; return; } // header
    // SISIR74: amount-first decimal comma, space form. Measured
    // before: "50,5 Ibu Sari" parsed amount 50 label "5 Ibu Sari"
    // (comma split first, amount-first swap) -- silent misfund +
    // wrong-person label, mirror of sisir73 dash/colon. Panel agy
    // Carbon (High) panel-sisir74: do NOT reconstruct (label-digit
    // collision "50,2 Karung" = amount 50 + label "2 Karung" is
    // indistinguishable); hard explicit error with the safe forms.
    // SISIR75: separator variants of the same door measured silent:
    // "50,5 - Ibu"/"50,5: Ibu"/en-dash/em-dash/pipe/paren all became
    // amount 50 (comma split first). Panel Carbon High+Medium
    // panel-sisir75: narrow [-:] whitelist rejected - general rule,
    // any amount-first decimal comma (incl. 1.250,5 / Rp prefix)
    // followed by a label token without ;/tab is ambiguous with
    // amount 50 + digit-leading label; hard error, no reconstruction.
    if (!/[;\t]/.test(line) && /^\s*(?:rp\.?\s*)?\d+(?:\.\d{3})*,\d+(?:\s+|\s*[^\d\s,;])/iu.test(line)) {
      errors.push(`line ${i + 1}: ambiguous amount-first decimal comma — write "50.5, Label" or "50,5; Label" so the fraction cannot become part of the label. Nothing was locked.`);
      return;
    }
    // SISIR73: dash/colon form with Indonesian decimal comma.
    // Measured before: "Ibu Sari: 50,5" parsed label "Ibu Sari: 50"
    // amount 5 (comma split first) -- a silent 10x misfund, while
    // the semicolon form "Ibu Sari;50,5" correctly read 50.5.
    // Reconstruct only the unambiguous shape (panel agy Carbon):
    // digit-free label (enumeration stripped), plain integer part,
    // fraction not exactly 3 digits (",500" is thousands-vs-decimal
    // ambiguous), <=7 fraction digits (stroop precision). Every
    // other dash/colon decimal-comma shape is an explicit error,
    // never amount=fraction: digit labels ("Shift 08:30,50" could
    // be label+50 or amount 30.50), thousand-dot "1.000,5", ",000".
    const dc = !/[;\t]/.test(line) && /^(.+?)(?:\s+[-–—=]\s+|\s*:\s*)(\d[\d.]*),(\s*)(\d+)(?:\s*([A-Za-z]{2,12}))?$/
      .exec(line);
    if (dc) {
      const [, dcLabel, dcInt, dcSpace, dcFrac, dcTicker] = dc;
      const dcAmount = `${dcInt}.${dcFrac}${dcTicker ? " " + dcTicker : ""}`;
      if (!dcSpace && !/\d/.test(stripListMarker(dcLabel)) && !dcInt.includes(".")
          && dcFrac.length !== 3 && dcFrac.length <= 7
          && amountOk(dcAmount)) {
        ignoredColumns.push(`line ${i + 1}: decimal-comma amount`);
        cells = [dcLabel.trim(), dcAmount];
      } else {
        errors.push(`line ${i + 1}: ambiguous decimal comma — use a decimal point ("50.5") or semicolon form ("Label;50,5")`);
        return;
      }
    }
    // SISIR76: label-first space decimal comma. Measured before:
    // "Ibu Sari 50,5" parsed label "Ibu Sari 50" amount 5 (comma
    // split first) -- silent 10x misfund, mirror of sisir73-75.
    // Panel agy Carbon (High) panel-sisir76 REJECTED reconstruction
    // (unlike dash/colon sisir73): no field delimiter, so the comma
    // is structurally ambiguous with CSV "Peserta 1,50" = label
    // "Peserta 1" amount 50; reconstructing would misfund that as
    // label "Peserta" amount 1.50. Hard error every space-form
    // decimal comma (incl. Rp-attached, thousand-dot, ,500, ticker,
    // list-marker lines); dash/colon form above already handled.
    // Attached-digit labels ("user12,50", "Blok A2,50") and
    // space-after-comma CSV ("Peserta 1, 50") stay valid: the
    // amount token must stand alone after whitespace. Currency /
    // thousand-dot left of a space-after-comma ("Rp 50, 5",
    // "1.250, 5") is decimal-comma shaped, not CSV -- error too.
    if (!/[;\t]/.test(line) && !dc && (
        /(?:^|\s)(?:(?:rp|idr|xlm|usdc)\.?\s*)?[+-]?\d[\d.]*,\d+(?:\s+[A-Za-z]{2,12})?$/iu.test(line)
        || /(?:^|\s)(?:(?:rp|idr)\.?\s*\d[\d.]*|\d{1,3}(?:\.\d{3})+),\s+\d+(?:\s+[A-Za-z]{2,12})?$/iu.test(line))) {
      errors.push(`line ${i + 1}: ambiguous decimal comma — write "Label - 50,5" or "Label;50,5" (space form cannot be told from "Label 50, 5"). Nothing was locked.`);
      return;
    }
    if (cells.some((c) => c === "")) {
      errors.push(`line ${i + 1}: empty column — expected "Label, amount"`); return; }
    // SISIR72 header-bound order: the sheet declared its columns.
    if (headerRoles && cells.length === headerRoles.length) {
      const at = (role) => cells[headerRoles.indexOf(role)];
      headerRoles.forEach((role, k) => {
        if (role === "index")
          ignoredColumns.push(`line ${i + 1}: index column "${cells[k]}" ignored`);
        else if (role === "phone")
          ignoredColumns.push(`line ${i + 1}: phone column ignored`);
        else if (role === "note")
          ignoredColumns.push(`line ${i + 1}: note column "${cells[k]}" ignored`);
      });
      if (headerRoles.indexOf("amount") < headerRoles.indexOf("label"))
        ignoredColumns.push(`line ${i + 1}: amount-first column order`);
      cells = [at("label"), at("amount")];
    } else if (cells.length === 3 && seqIndexAmountFirst
        && /^\d+$/.test(cells[0]) && amountOk(cells[1])
        && /\p{L}/u.test(cells[2]) && !amountOk(cells[2])) {
      ignoredColumns.push(`line ${i + 1}: index column "${cells[0]}" ignored`);
      ignoredColumns.push(`line ${i + 1}: amount-first column order`);
      cells = [cells[2], cells[1]];
    } else if (cells.length === 3 && amountOk(cells[0])
        && !/^0\d/.test(cells[0])) {
      // Headerless amount-first + note/phone: sole money cell.
      const [a, b, c] = cells;
      // Address-shaped label stays an honest error (agy-work leg01
      // pin): amount+address+note is not a name batch we guess at.
      const addrLike = (x) => /^G[A-Z2-7]{55}$/.test(x);
      if (/\p{L}/u.test(b) && !amountOk(b) && !addrLike(b)
          && (isPhone(c) || !amountOk(c))) {
        ignoredColumns.push(`line ${i + 1}: amount-first column order`);
        ignoredColumns.push(isPhone(c)
          ? `line ${i + 1}: phone column ignored`
          : `line ${i + 1}: note column "${c}" ignored`);
        cells = [b, a];
      } else if (isPhone(b) && /\p{L}/u.test(c) && !amountOk(c)
          && !addrLike(c)) {
        ignoredColumns.push(`line ${i + 1}: amount-first column order`);
        ignoredColumns.push(`line ${i + 1}: phone column ignored`);
        cells = [c, a];
      }
    } else if (cells.length === 1) {
      // WhatsApp recap: "1. Ibu Sari - 50" / "Ibu Sari: 50 XLM".
      const m = /^(.+?)(?:\s+[-–—=]\s+|\s*:\s*)([\d.,]+(?:\s*[A-Za-z]{2,12})?)$/
        .exec(cells[0]);
      if (m && /\p{L}/u.test(m[1]) && !/\s[-–—=]\s/.test(m[1])
          && amountOk(m[2])) {
        ignoredColumns.push(`line ${i + 1}: dash/colon separator`);
        cells = [m[1].trim(), m[2].trim()];
      }
    }
    // Strip a leading spreadsheet index column (panel: only before a
    // name-shaped label, so a numeric identity label is not eaten).
    if (cells.length >= 3 && /^\d{1,3}$/.test(cells[0])
        && /\p{L}/u.test(cells[1]) && cells[1].length >= 3
        // agy-work leg01: amount-first 3-col ("500, Addr, Juara 1")
        // had its amount eaten as a spreadsheet index, then errored
        // misleadingly on the note. Only strip an index when what
        // remains can still end in a real amount.
        && (cells.length > 3 || amountOk(cells[2]))) {
      ignoredColumns.push(`line ${i + 1}: index column "${cells[0]}" ignored`);
      cells = cells.slice(1);
    }
    if (cells.length === 3) {
      const [a, b, c] = cells;
      if (/\p{L}/u.test(a) && PHONE_LIKE.test(b.replace(/[\s-]/g, ""))
          && amountOk(c)) {
        ignoredColumns.push(`line ${i + 1}: phone column ignored`);
        cells = [a, c];
      } else if (/\p{L}/u.test(a) && amountOk(b) && !amountOk(c)) {
        ignoredColumns.push(`line ${i + 1}: note column "${c}" ignored`);
        cells = [a, b];
      } else if (amountOk(b) && amountOk(c)) {
        errors.push(`line ${i + 1}: two amounts ("${b}" and "${c}") — ambiguous, keep one amount column`);
        return;
      }
    }
    // SISIR71: amount-first column order. Measured before: header
    // "Jumlah,Nama" was skipped as a header but every data row
    // "50, Ibu Sari" errored (50 read as label) -- a spreadsheet
    // with the amount column first was a dead batch. Swap only
    // when unambiguous: first cell parses as money, second is
    // name-shaped and does NOT parse as money; echoed, never
    // silent, rows/fingerprint identical to normal order.
    if (cells.length === 2 && amountOk(cells[0])
        && !/^0\d/.test(cells[0]) // panel: "007" is a roster code, not money
        && /\p{L}/u.test(cells[1]) && !amountOk(cells[1])) {
      ignoredColumns.push(`line ${i + 1}: amount-first column order`);
      cells = [cells[1], cells[0]];
    }
    if (cells.length !== 2) { errors.push(`line ${i + 1}: expected "Label, amount"`); return; }
    const [rawLabel, amount] = cells;
    const label = stripListMarker(rawLabel).replace(INVISIBLE_DISPLAY, "")
      .replace(/\s+/g, " ").trim();
    if (!label || label.length > 60) { errors.push(`line ${i + 1}: label must be 1-60 characters`); return; }
    let parsed;
    try { parsed = parseAmountInput(amount, assetCode); }
    catch (e) { errors.push(`line ${i + 1} (${label}): ${e.message}`); return; }
    rows.push({ label, amount: parsed.canonical, stroops: parsed.stroops,
      ...(assetCode ? { asset: String(assetCode).toUpperCase() } : {}) });
  });
  if (!rows.length && !errors.length) errors.push("list is empty — one recipient per line: Label, amount");
  if (rows.length > MAX_BATCH) errors.push(`batch is capped at ${MAX_BATCH} envelopes (got ${rows.length}) — split larger distributions`);
  const seen = new Map(), duplicates = [];
  for (const r of rows) {
    const k = canonicalBatchLabel(r.label);
    if (seen.has(k) && !duplicates.includes(r.label)) duplicates.push(r.label);
    seen.set(k, true);
  }
  const totalStroops = rows.reduce((n, r) => n + r.stroops, 0n);
  return { rows, errors, duplicates, totalStroops, totalXlm: stroopsToXlmBatch(totalStroops),
    ignoredColumns, headerSkipped };
}

// Affordability before any funding starts: principal + per-envelope
// activation (1.3 XLM sponsored-reserve, lands with recipient) + a
// per-claim reserve for fees. SISIR31 sponsor-reserve exhaustion: the
// sender ALSO sponsors each activation wallet's reserve, so the
// sender's own minimum balance rises 1 XLM per open envelope
// (2 entries x 0.5) until that envelope settles and the activation
// merges away. The old plan ignored that lock: an organizer holding
// exactly the quoted total failed partway through the batch with
// op_low_reserve. needed = spend + sponsor lock + sender minimum;
// the lock is released envelope-by-envelope as claims settle.
// Partial funding is a state the UI must show, never discover.
export const SPONSOR_LOCK_PER_CLAIM_STROOPS = SPONSORED_RESERVE_STROOPS; // 1 XLM
export const SENDER_MIN_DEFAULT_STROOPS = 10_000_000n; // own 2 entries
export function planBatch(rows, { balanceStroops = null, reservePerClaimStroops = 1_000_000n,
    activationPerClaimStroops = null, asset = null, assetBalanceStroops = null,
    senderMinStroops = SENDER_MIN_DEFAULT_STROOPS } = {}) {
  const assetObj = typeof asset === "string" ? assetByCode(asset) : (asset ?? assetByCode("XLM"));
  if (!assetObj) throw new Error(`unknown batch asset ${asset}`);
  const totalStroops = rows.reduce((n, r) => n + r.stroops, 0n); // principal, in asset units
  const reserveStroops = reservePerClaimStroops * BigInt(rows.length);
  // Per-envelope sponsored float: XLM flat 1.3 (more for tiny envelopes so
  // their sweep can always revoke+merge); stablecoin flat 2.6 (activation
  // sponsors account+trustline, recipient ends holding 1.5 reserve).
  const activationStroops = activationPerClaimStroops === null
    ? (assetObj.native
        ? rows.reduce((n, r) => n + activationFundStroops(r.stroops), 0n)
        : assetObj.floatStroops * BigInt(rows.length))
    : BigInt(activationPerClaimStroops) * BigInt(rows.length);
  // XLM needed upfront: native principal+activation+reserve; stablecoin
  // activation+reserve only — principal is a SECOND balance, never added.
  const spendStroops = (assetObj.native ? totalStroops : 0n) + activationStroops + reserveStroops;
  const sponsorLockStroops = activationStroops > 0n
    ? SPONSOR_LOCK_PER_CLAIM_STROOPS * BigInt(rows.length) : 0n;
  const senderMin = BigInt(senderMinStroops);
  const neededStroops = spendStroops + sponsorLockStroops + senderMin;
  const neededAssetStroops = assetObj.native ? 0n : totalStroops;
  const xlmOk = balanceStroops === null ? null : BigInt(balanceStroops) >= neededStroops;
  const assetOk = assetObj.native ? true
    : assetBalanceStroops === null ? null : BigInt(assetBalanceStroops) >= neededAssetStroops;
  const affordable = (xlmOk === null || assetOk === null) ? null : (xlmOk && assetOk);
  return { count: rows.length, asset: assetObj.code, native: assetObj.native,
    totalStroops, principalStroops: totalStroops,
    principalAmount: stroopsToXlmBatch(totalStroops),
    reserveStroops, activationStroops,
    activationXlm: stroopsToXlmBatch(activationStroops),
    activationPerClaimXlm: stroopsToXlmBatch(activationPerClaimStroops === null
      ? (assetObj.native ? BATCH_ACTIVATION_STROOPS : assetObj.floatStroops)
      : BigInt(activationPerClaimStroops)),
    spendStroops, spendXlm: stroopsToXlmBatch(spendStroops),
    sponsorLockStroops, sponsorLockXlm: stroopsToXlmBatch(sponsorLockStroops),
    sponsorLockPerClaimXlm: stroopsToXlmBatch(SPONSOR_LOCK_PER_CLAIM_STROOPS),
    senderMinStroops: senderMin, senderMinXlm: stroopsToXlmBatch(senderMin),
    neededStroops, neededXlm: stroopsToXlmBatch(neededStroops),
    neededAssetStroops, neededAssetAmount: stroopsToXlmBatch(neededAssetStroops),
    affordable,
    shortfallStroops: xlmOk === false ? neededStroops - BigInt(balanceStroops) : 0n,
    shortfallAssetStroops: assetOk === false ? neededAssetStroops - BigInt(assetBalanceStroops) : 0n };
}

// Sponsor capacity (SISIR31): how many concurrent envelopes of a given
// amount can this sender actually carry? Per open envelope the sender
// spends principal+activation+fee reserve AND locks 1 XLM of sponsor
// reserve in their own minimum balance. Exhaustion is a hard wall
// mid-batch if unplanned; here it is a number before the first tx:
// maxEnvelopes fits, maxEnvelopes+1 is refused with its shortfall.
// Stablecoin: XLM side and asset side capacities computed separately,
// the smaller binds (two balances, never summed).
export function sponsorCapacity({ balanceStroops, senderMinStroops = SENDER_MIN_DEFAULT_STROOPS,
    amountStroops, asset = null, assetBalanceStroops = null,
    reservePerClaimStroops = 1_000_000n } = {}) {
  const assetObj = typeof asset === "string" ? assetByCode(asset) : (asset ?? assetByCode("XLM"));
  if (!assetObj) throw new Error(`unknown batch asset ${asset}`);
  const amount = BigInt(amountStroops);
  const activation = assetObj.native ? activationFundStroops(amount) : assetObj.floatStroops;
  const perEnvelopeXlm = (assetObj.native ? amount : 0n) + activation
    + BigInt(reservePerClaimStroops) + SPONSOR_LOCK_PER_CLAIM_STROOPS;
  const balance = BigInt(balanceStroops), senderMin = BigInt(senderMinStroops);
  const available = balance > senderMin ? balance - senderMin : 0n;
  let maxEnvelopes = perEnvelopeXlm > 0n ? Number(available / perEnvelopeXlm) : 0;
  let binding = "xlm";
  if (!assetObj.native && assetBalanceStroops !== null && amount > 0n) {
    const byAsset = Number(BigInt(assetBalanceStroops) / amount);
    if (byAsset < maxEnvelopes) { maxEnvelopes = byAsset; binding = "asset"; }
  }
  const requiredFor = (n) => senderMin + perEnvelopeXlm * BigInt(n);
  return { asset: assetObj.code, native: assetObj.native, maxEnvelopes, binding,
    amountXlm: stroopsToXlmBatch(amount),
    activationPerClaimXlm: stroopsToXlmBatch(activation),
    sponsorLockPerClaimXlm: stroopsToXlmBatch(SPONSOR_LOCK_PER_CLAIM_STROOPS),
    perEnvelopeXlm: stroopsToXlmBatch(perEnvelopeXlm),
    senderMinXlm: stroopsToXlmBatch(senderMin),
    requiredForMaxStroops: requiredFor(maxEnvelopes),
    requiredForMaxXlm: stroopsToXlmBatch(requiredFor(maxEnvelopes)),
    requiredForNextStroops: requiredFor(maxEnvelopes + 1),
    requiredForNextXlm: stroopsToXlmBatch(requiredFor(maxEnvelopes + 1)),
    shortfallForNextStroops: requiredFor(maxEnvelopes + 1) > balance
      ? requiredFor(maxEnvelopes + 1) - balance : 0n,
    shortfallForNextXlm: stroopsToXlmBatch(requiredFor(maxEnvelopes + 1) > balance
      ? requiredFor(maxEnvelopes + 1) - balance : 0n) };
}

// Canonical fingerprint of a batch list. The UI keys funded rows by
// fingerprint+index in local storage, so retrying after a partial failure
// (or a page reload) can never silently fund the same envelope twice.
function fingerprintOf(canon) {
  let h1 = 0x811c9dc5, h2 = 0x01000193; // FNV-1a pair, sync + identical everywhere
  for (let i = 0; i < canon.length; i++) {
    h1 = Math.imul(h1 ^ canon.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (canon.charCodeAt(i) + i), 0x811c9dc5) >>> 0;
  }
  return `b${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
export function batchFingerprint(rows, assetCode = "XLM") {
  // Same list in a different asset is a DIFFERENT batch: retry/resume must
  // never reuse XLM envelopes for a USDX batch (or vice versa).
  // SISIR66: label identity is canonical (case/whitespace/NFKC), so a
  // retyped list resumes instead of double-funding.
  // SISIR69: row ORDER is not identity. Measured before: the same list
  // sorted differently before a retry (spreadsheet sort by name/amount)
  // hashed bc1bd1bcc7f0a723e vs b1626f846b29eeee8, resume missed every
  // funded envelope and the whole batch re-funded. Fingerprint is over
  // the SORTED canonical row strings (a multiset: duplicate identical
  // rows still count twice, panel).
  const canon = (assetCode && assetCode !== "XLM" ? `asset:${assetCode}\n` : "") +
    rows.map((r) => `${canonicalBatchLabel(r.label)}\u0000${r.stroops}`)
      .sort().join("\n");
  return fingerprintOf(canon);
}
// Pre-SISIR69 ordered canonical fingerprint, kept ONLY so resume/import
// can recognise batches funded/exported before order-insensitivity.
// Never mint new keys with it.
export function batchFingerprintOrdered(rows, assetCode = "XLM") {
  const canon = (assetCode && assetCode !== "XLM" ? `asset:${assetCode}\n` : "") +
    rows.map((r) => `${canonicalBatchLabel(r.label)}\u0000${r.stroops}`).join("\n");
  return fingerprintOf(canon);
}
// Row-identity key for agent-plan idempotency (SISIR69): index keys
// remapped to a different envelope when the list was reordered;
// identity + occurrence count is stable under permutation and still
// distinguishes duplicate identical rows (panel).
export function batchRowKey(row, occurrence = 0) {
  return `${fingerprintOf(`${canonicalBatchLabel(row.label)}\u0000${row.stroops}`)}:${occurrence}`;
}
// Resume matching (SISIR69): which already-funded sent rows belong to
// THIS list, aligned per row, each sent row consumed at most once
// (multiset). A sent row qualifies when its batch is this list under
// the sorted / ordered / raw-legacy fingerprint, OR (panel: a legacy
// ordered hash alone cannot find a reordered retry) when its whole
// stored batch group reconstructs to this list's sorted fingerprint
// -- complete groups only; a partial pre-SISIR69 batch retried
// reordered stays a named hole rather than guessing subset reuse.
export function matchBatchResume(rows, sentRows, assetCode = "XLM") {
  const fps = new Set([batchFingerprint(rows, assetCode),
    batchFingerprintOrdered(rows, assetCode),
    batchFingerprintLegacy(rows, assetCode)]);
  const sent = Array.isArray(sentRows) ? sentRows : [];
  let pool = sent.filter((x) => x && fps.has(x.batch)
    && (!x.asset || String(x.asset).toUpperCase() === String(assetCode).toUpperCase()));
  if (!pool.length) {
    const groups = new Map();
    for (const x of sent) {
      if (!x || !x.batch) continue;
      if (!groups.has(x.batch)) groups.set(x.batch, []);
      groups.get(x.batch).push(x);
    }
    for (const group of groups.values()) {
      if (group.length !== rows.length) continue;
      try {
        const rebuilt = group.map((x) => ({ label: x.label,
          stroops: parseAmountInput(String(x.amount)).stroops }));
        if (batchFingerprint(rebuilt, assetCode) === batchFingerprint(rows, assetCode)
            && group.every((x) => !x.asset
              || String(x.asset).toUpperCase() === String(assetCode).toUpperCase())) {
          pool = group; break;
        }
      } catch { /* unparseable stored amount: not this batch */ }
    }
  }
  const used = new Set();
  return rows.map((row) => {
    const hit = pool.find((x) => !used.has(x)
      && canonicalBatchLabel(x.label) === canonicalBatchLabel(row.label)
      && (() => { try {
          return parseAmountInput(String(x.amount)).canonical === row.amount;
        } catch { return String(x.amount) === String(row.amount); } })());
    if (hit) used.add(hit);
    return hit ?? null;
  });
}
// Pre-SISIR66 raw-label fingerprint, kept ONLY so resume/import can
// recognise batches funded/exported before canonicalisation and reuse
// them instead of double-funding. Never mint new keys with it.
export function batchFingerprintLegacy(rows, assetCode = "XLM") {
  const canon = (assetCode && assetCode !== "XLM" ? `asset:${assetCode}\n` : "") +
    rows.map((r) => `${r.label}\u0000${r.stroops}`).join("\n");
  return fingerprintOf(canon);
}

// Reconcile: where did the distribution actually land?
export function reconcileBatch(envelopes) {
  const by = { open: 0, claimed: 0, refunded: 0, failed: 0, pending: 0 };
  const totals = { open: 0n, claimed: 0n, refunded: 0n };
  let activationStroops = 0n;
  for (const e of envelopes) {
    const st = by[e.status] !== undefined ? e.status : "pending";
    by[st]++;
    if (totals[st] !== undefined) totals[st] += BigInt(e.stroops ?? 0);
    // Activation actually funded for this envelope (tx present), so the
    // reconcile line accounts for every stroop the organizer sent.
    if (e.activationTx || e.activationFunded) activationStroops += BigInt(e.activationStroops ?? LEGACY_ACTIVATION_FUND_STROOPS);
  }
  const asset = envelopes.find((e) => e.asset)?.asset ?? "XLM";
  return { counts: by, asset,
    claimedAmount: stroopsToXlmBatch(totals.claimed),
    openAmount: stroopsToXlmBatch(totals.open),
    refundedAmount: stroopsToXlmBatch(totals.refunded),
    claimedXlm: stroopsToXlmBatch(totals.claimed),
    openXlm: stroopsToXlmBatch(totals.open),
    refundedXlm: stroopsToXlmBatch(totals.refunded),
    activationXlm: stroopsToXlmBatch(activationStroops),
    done: by.pending === 0 && by.failed === 0 };
}

// SISIR67: spreadsheet formula guard, ONE shared pair for every CSV
// export (manifest/history/closeout receipt). Measured before: the
// closeout receipt guarded labels since sisir13, but the batch
// manifest -- the file carrying bearer claim codes -- and the
// history CSV wrote a label like "=2+5" / "+2+5" / "@SUM(1+1)" /
// tab+"=2+5" raw, so opening the manifest in a spreadsheet ran it
// as a formula next to the code column. Guard prefixes one
// apostrophe (also before a genuine apostrophe+formula label, so
// unguardCsvCell stripping exactly one restores it byte-for-byte);
// leading whitespace before a formula char is guarded too.
const FORMULA_START = /^'*\s*[=+\-@\t\r]/;
export function guardCsvCell(v) {
  let s = String(v ?? "");
  if (FORMULA_START.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
// Inverse for re-import (recovery/closeout label only): strip the
// one guard apostrophe; an unguarded pre-sisir67 label is untouched.
export function unguardCsvCell(s) {
  const t = String(s ?? "");
  return /^''*\s*[=+\-@\t\r]/.test(t) ? t.slice(1) : t;
}
const csvCell = guardCsvCell;
// Manifest for the organizer's records. Contains claim codes => bearer
// secrets. The UI warns before download; never upload this file anywhere.
export function batchManifestCsv(envelopes) {
  const head = "label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address";
  const lines = envelopes.map((e) => [e.label, e.amount, e.asset ?? "XLM",
    (e.activationTx || e.activationFunded) ? stroopsToXlmBatch(BigInt(e.activationStroops ?? LEGACY_ACTIVATION_FUND_STROOPS)) : "0",
    e.claimId ?? "", e.status,
    e.link ?? "", e.code ?? "", e.activationTx ?? "", e.activationAddress ?? ""].map(csvCell).join(","));
  return [head, ...lines].join("\n") + "\n";
}
