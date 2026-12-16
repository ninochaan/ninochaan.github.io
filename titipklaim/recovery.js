// Organizer recovery (SISIR11): sender history lives in one browser's
// localStorage, so a new phone / cleared site data used to orphan every
// envelope — no status check, refund, WhatsApp resend or activation
// reclaim — even though the organizer kept the manifest/history CSV.
// This module imports BOTH files this app already exports (batch
// manifest + history CSV) back into history rows. Pure logic,
// browser + Node identical.
// Hard rules: claim codes in a manifest are DROPPED, never stored (the
// file stays a bearer secret; this device does not become a second
// copy); a claim link must point at claim.html and its fragment id must
// match the row's claim_id; existing rows always win over imported
// ones; chain state (Check status) stays authoritative for status,
// amount, asset and expiry ledger — the CSV only restores the desk.
import { xlmToStroopsBatch, unguardCsvCell } from "./batch.js";
import { assetByCode } from "./asset.js";

// RFC-4180-ish CSV: quoted cells, doubled quotes, CRLF, BOM, embedded
// newlines inside quotes (labels may contain commas/newlines).
export function parseCsv(text) {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = []; let row = [], cur = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const STATUSES = ["open", "claimed", "refunded", "cancelled"];
const LINK_RE = /(?:^|\/)claim\.html(?:\?[^#]*)?#([vt])\.(\d+)\.([A-Za-z0-9_-]{20,})$/; // v=v3 cancel contract, t=legacy v2
const TX_RE = /^[0-9a-f]{64}$/i;
const ADDR_RE = /^G[A-Z2-7]{55}$/;

// Parse a manifest or history CSV into history rows.
// Returns { kind, rows, errors, droppedCodes } — bad rows are rejected
// with a named reason, never guessed; good rows still import.
export function parseRecoveryCsv(text) {
  const table = parseCsv(text);
  if (!table.length) return { kind: null, rows: [], droppedCodes: 0,
    errors: ["file is empty — pick the manifest or history CSV this app exported"] };
  const head = table[0].map((h) => h.trim().toLowerCase());
  const kind = head.includes("claim_link") || head.includes("claim_code") ? "manifest"
    : head.includes("claim_id") && head.includes("deadline_iso") ? "history" : null;
  if (!kind) return { kind: null, rows: [], droppedCodes: 0,
    errors: [`unrecognised CSV header (${head.join(",")}) — expected a TitipKlaim manifest or history export`] };
  const col = (name) => head.indexOf(name);
  const get = (cells, name) => { const i = col(name); return i < 0 ? "" : String(cells[i] ?? "").trim(); };
  const rows = [], errors = []; let droppedCodes = 0;
  table.slice(1).forEach((cells, n) => {
    const line = n + 2, bad = (why) => errors.push(`line ${line}: ${why}`);
    const idRaw = kind === "manifest" ? get(cells, "claim_id") : get(cells, "claim_id");
    if (!/^\d+$/.test(idRaw)) return bad(
      kind === "manifest" ? "no claim_id (envelope never funded) — skipped"
        : `claim_id "${idRaw}" is not a number`);
    const id = Number(idRaw);
    const label = unguardCsvCell(get(cells, "label")); // SISIR67 guard inverse
    if (label.length > 200) return bad("label too long");
    const amount = get(cells, "amount");
    try { xlmToStroopsBatch(amount); }
    catch { return bad(`amount "${amount}" is not a positive number (max 7 decimals)`); }
    const asset = get(cells, "asset") || "XLM";
    if (!assetByCode(asset)) return bad(`unknown asset "${asset}"`);
    const status = get(cells, "status").toLowerCase();
    if (!STATUSES.includes(status)) return bad(
      `status "${status || "(empty)"}" is not open/claimed/refunded/cancelled — not a funded claim`);
    const row = { id, label, amount, asset, status, recovered: kind };
    if (kind === "manifest") {
      if (get(cells, "claim_code")) droppedCodes++; // never stored
      const link = get(cells, "claim_link");
      if (link) {
        const m = LINK_RE.exec(link);
        if (!m) return bad("claim_link is not a claim.html testnet link — rejected, not stored");
        if (Number(m[2]) !== id) return bad(
          `claim_link is for claim #${m[2]} but the row says #${id} — mismatch, rejected`);
        row.link = link; row.contractMode = m[1];
      }
      const actTx = get(cells, "activation_tx");
      if (actTx) {
        if (!TX_RE.test(actTx)) return bad("activation_tx is not a tx hash");
        row.activationTx = actTx;
      }
      // Newer manifests carry the activation wallet so Reclaim works
      // after recovery; older ones simply restore without it.
      const actAddr = get(cells, "activation_address");
      if (actAddr) {
        if (!ADDR_RE.test(actAddr)) return bad("activation_address is not a Stellar address");
        row.activationAddress = actAddr;
      }
    } else {
      const tx = get(cells, "tx");
      if (tx) {
        if (!TX_RE.test(tx)) return bad("tx is not a tx hash");
        row.tx = tx;
      }
      const created = Date.parse(get(cells, "created_iso"));
      if (Number.isFinite(created)) row.created = created;
      const deadline = Date.parse(get(cells, "deadline_iso"));
      if (Number.isFinite(deadline)) row.deadlineAt = deadline;
    }
    rows.push(row);
  });
  return { kind, rows, errors, droppedCodes };
}

// Merge imported rows into existing history. Existing rows win (they
// may carry link/activation/deadline the CSV lacks); a duplicate whose
// amount/asset disagrees is named as a conflict, never overwritten.
// Re-importing the same file is a no-op (added 0).
export function mergeRecovery(existing, imported) {
  const byId = new Map((existing ?? []).map((r) => [r.id, r]));
  const added = [], duplicates = [], conflicts = [];
  for (const r of imported ?? []) {
    const cur = byId.get(r.id);
    if (!cur) { byId.set(r.id, r); added.push(r); continue; }
    duplicates.push(r.id);
    if (String(cur.amount) !== String(r.amount) || (cur.asset ?? "XLM") !== r.asset)
      conflicts.push(`#${r.id}: this device has ${cur.amount} ${cur.asset ?? "XLM"}, ` +
        `file says ${r.amount} ${r.asset} — kept this device's row, Check status for chain truth`);
  }
  // Newest claim first, matching how the sender page lists history.
  const merged = [...byId.values()].sort((a, b) => b.id - a.id);
  return { merged, added, duplicates, conflicts };
}

// Restore-wallet input (SISIR14): the in-page sender wallet secret
// lives only in sessionStorage, so real browser death used to brick
// close-out resume — the banner said "connect the sender wallet" but
// the UI had no way back in from the backed-up secret. Pure format
// gate here (checksum is the SDK's job in localWallet); the secret is
// never stored by this function and the UI clears the field on use.
export function walletSecretInput(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { error: "Paste the backed-up wallet secret (starts with S) first." };
  if (/^G[A-Z2-7]{55}$/.test(s))
    return { error: "That is a public address (G…), not the secret (S…). Nothing was restored." };
  if (!/^S[A-Z2-7]{55}$/.test(s))
    return { error: "That does not look like a Stellar secret key (S + 55 characters). Check for missing characters or spaces — nothing was restored." };
  return { secret: s };
}
