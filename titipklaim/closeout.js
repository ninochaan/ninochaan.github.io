// Batch close-out (SISIR12): closing an expired batch used to be
// fragmented — "Refund all expired" returned escrow principal in bulk,
// but every activation float (1.3 XLM/XLM envelope, 2.6 XLM/USDx
// envelope) stayed behind for a row-by-row reclaim, re-typing each
// envelope's code, even though the organizer holds the manifest CSV
// with every code+link. This module plans a one-press close-out from
// that manifest: refund every expired-open envelope AND reclaim its
// activation float, in one run.
//
// Hard rules (pure logic, browser + Node identical):
// - Codes/seeds are TRANSIENT: parsed for this run only, never returned
//   in any structure meant for storage, never written to history.
// - Chain state decides, never the CSV: an envelope is touched only
//   when the chain says refunded (reclaim only) or open AND strictly
//   past expiry (refund, then reclaim). Claimed envelopes are NEVER
//   touched — any leftover there belongs to the recipient. Open and
//   unexpired envelopes are NEVER touched — reclaiming their float
//   would strand a recipient who can still claim walletless.
// - The connected wallet must be the on-chain sender; a manifest in
//   someone else's hands cannot merge activation floats to them.
// - Re-running is idempotent: refunded+gone rows plan as reclaim-only
//   and the executor skips a gone activation wallet by name.
import { parseCsv } from "./recovery.js";
import { xlmToStroopsBatch, stroopsToXlmBatch, guardCsvCell, unguardCsvCell } from "./batch.js";
import { assetByCode } from "./asset.js";

const LINK_RE = /(?:^|\/)claim\.html(?:\?[^#]*)?#([vt])\.(\d+)\.([A-Za-z0-9_-]{20,})$/; // v=v3 cancel contract, t=legacy v2
const ADDR_RE = /^G[A-Z2-7]{55}$/;

// Parse a batch manifest into TRANSIENT close-out entries (codes kept
// in memory for this run only). History CSVs carry no codes and are
// rejected by name. Bad rows are rejected named; good rows still plan.
export function parseManifestCloseout(text) {
  const table = parseCsv(text);
  if (!table.length) return { entries: [], errors: ["file is empty — pick the batch manifest CSV this app exported"] };
  const head = table[0].map((h) => h.trim().toLowerCase());
  if (!head.includes("claim_code") || !head.includes("claim_link"))
    return { entries: [], errors: ["this is not a batch manifest (no claim_code/claim_link columns) — a history CSV has no codes, so it cannot close out activation floats; use Recover history instead"] };
  const col = (name) => head.indexOf(name);
  const get = (cells, name) => { const i = col(name); return i < 0 ? "" : String(cells[i] ?? "").trim(); };
  const entries = [], errors = [], seen = new Set();
  table.slice(1).forEach((cells, n) => {
    const line = n + 2, bad = (why) => errors.push(`line ${line}: ${why}`);
    const idRaw = get(cells, "claim_id");
    if (!/^\d+$/.test(idRaw)) return bad("no claim_id (envelope never funded) — skipped");
    const id = Number(idRaw);
    if (seen.has(id)) return bad(`claim #${id} appears twice in the manifest — duplicate rejected, first row kept`);
    const asset = get(cells, "asset") || "XLM";
    if (!assetByCode(asset)) return bad(`unknown asset "${asset}"`);
    const code = get(cells, "claim_code");
    if (!code) return bad(`claim #${id} has no claim_code — its activation seed cannot be decrypted`);
    const link = get(cells, "claim_link");
    const m = LINK_RE.exec(link);
    if (!m) return bad(`claim #${id}: claim_link is not a claim.html testnet link — rejected`);
    if (Number(m[2]) !== id) return bad(`claim_link is for claim #${m[2]} but the row says #${id} — mismatch, rejected`);
    const actAddr = get(cells, "activation_address");
    if (actAddr && !ADDR_RE.test(actAddr)) return bad(`claim #${id}: activation_address is not a Stellar address`);
    let activationStroops = 0n;
    try { activationStroops = xlmToStroopsBatch(get(cells, "activation_xlm") || "0"); }
    catch { return bad(`claim #${id}: activation_xlm is not a number`); }
    seen.add(id);
    entries.push({ id, label: unguardCsvCell(get(cells, "label")), asset, code, link, contractMode: m[1],
      blob: m[3], activationAddress: actAddr || null, activationStroops });
  });
  return { entries, errors };
}

// Plan against chain truth. chainById: Map id -> {status, sender,
// amountStroops, expiryLedger} | null. nowLedger: latest ledger.
// Returns { actions:[{entry, refund:boolean}], skipped:[{id,reason}],
// principalByAsset, activationCount, activationXlm }.
export function planCloseout(entries, chainById, nowLedger, senderAddress) {
  const actions = [], skipped = [];
  const principal = {}; let activationStroops = 0n;
  for (const entry of entries ?? []) {
    const chain = chainById?.get(entry.id);
    const skip = (reason) => skipped.push({ id: entry.id, label: entry.label, reason });
    if (!chain) { skip("not found on-chain — nothing touched"); continue; }
    if (senderAddress && chain.sender && chain.sender !== senderAddress) {
      skip("on-chain sender is a different wallet — connect the sender wallet; nothing touched"); continue;
    }
    if (chain.status === "claimed") {
      skip("already claimed — any activation leftover belongs to the recipient, never reclaimed"); continue;
    }
    if (chain.status === "open" && !(nowLedger > chain.expiryLedger)) {
      skip(`still open until ledger ${chain.expiryLedger} (now ${nowLedger}) — recipient may still claim, float untouched`); continue;
    }
    if (chain.status !== "open" && chain.status !== "refunded") {
      skip(`on-chain status "${chain.status}" — nothing touched`); continue;
    }
    const refund = chain.status === "open"; // open here = strictly past expiry
    actions.push({ entry, refund, chainStatus: chain.status });
    if (refund) {
      const amt = BigInt(chain.amountStroops ?? 0n);
      principal[entry.asset] = (principal[entry.asset] ?? 0n) + amt;
    }
    activationStroops += entry.activationStroops ?? 0n;
  }
  const principalByAsset = {};
  for (const [code, v] of Object.entries(principal)) principalByAsset[code] = stroopsToXlmBatch(v);
  return { actions, skipped, principalByAsset,
    activationCount: actions.length,
    activationXlm: stroopsToXlmBatch(activationStroops) };
}

// Summarise a finished run. Results: {id, asset, amount?,
// refund:"refunded"|"already"|null, reclaim:"reclaimed"|"gone"|"failed",
// netRecoveredXlm?, error?}. One row failing never hides the rest;
// re-running the same manifest retries only what is still open.
export function closeoutSummary(results) {
  const counts = { refunded: 0, reclaimed: 0, gone: 0, failed: 0 };
  const principal = {}; let recoveredStroops = 0n;
  for (const r of results ?? []) {
    if (r.refund === "refunded") {
      counts.refunded++;
      try {
        const v = xlmToStroopsBatch(String(r.amount ?? "0"));
        principal[r.asset || "XLM"] = (principal[r.asset || "XLM"] ?? 0n) + v;
      } catch { /* chain amount still returned; display only */ }
    }
    if (r.reclaim === "reclaimed") {
      counts.reclaimed++;
      try { recoveredStroops += xlmToStroopsBatch(String(r.netRecoveredXlm ?? "0")); } catch {}
    } else if (r.reclaim === "gone") counts.gone++;
    if (r.error) counts.failed++;
  }
  const principalByAsset = {};
  for (const [code, v] of Object.entries(principal)) principalByAsset[code] = stroopsToXlmBatch(v);
  return { counts, principalByAsset,
    recoveredXlm: stroopsToXlmBatch(recoveredStroops),
    done: counts.failed === 0 };
}

// --- Interruption journal + audit receipt (SISIR13) ---
// If the browser dies mid close-out (battery, tab closed, crash), the
// organizer previously had NO device record of how far the run got.
// The journal is persisted after EVERY row and contains only public
// facts (claim id, label, asset, stage, tx hashes, amounts) — a strict
// whitelist: code/link/blob/seed can never enter it, so storing it in
// localStorage does not weaken the transient-code rule. On reload the
// UI shows a resume banner; re-importing the same manifest re-plans
// against chain truth (journal never decides money movement), and the
// journal exports as an auditable receipt CSV for THR/payroll/aid files.
export const CLOSEOUT_JOURNAL_KEY = "titipklaim-closeout-journal-v1";
// SISIR14: "refunding"/"reclaiming" are write-ahead in-flight stages,
// checkpointed BEFORE each tx is sent and the moment the refund tx
// lands — dying mid-envelope no longer leaves the journal saying
// "planned" with the refund hash lost.
const JOURNAL_STAGES = new Set(["planned", "refunding", "refunded",
  "reclaiming", "reclaimed", "gone", "failed"]);
const cleanText = (v, max = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
const cleanHash = (v) => (/^[0-9a-f]{64}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : "");
const cleanAmount = (v) => (/^\d+(\.\d{1,7})?$/.test(String(v ?? "")) ? String(v) : "");

function journalRow(r) {
  return {
    id: Number(r?.id) || 0,
    label: cleanText(r?.label, 80),
    asset: cleanText(r?.asset || "XLM", 12),
    stage: JOURNAL_STAGES.has(r?.stage) ? r.stage : "planned",
    amount: cleanAmount(r?.amount),
    netRecoveredXlm: cleanAmount(r?.netRecoveredXlm),
    refundTx: cleanHash(r?.refundTx),
    reclaimTx: cleanHash(r?.reclaimTx),
    error: cleanText(r?.error, 200),
  };
}

// Start a journal from a confirmed plan. Only whitelisted fields are
// copied from each action's entry — code/link/blob are dropped here.
export function closeoutJournalStart(actions, senderAddress, startedIso) {
  return {
    v: 1, seq: 1,
    sender: ADDR_RE.test(String(senderAddress ?? "")) ? senderAddress : "",
    started: cleanText(startedIso || new Date().toISOString(), 40),
    rows: (actions ?? []).map((a) => journalRow({
      id: a.entry.id, label: a.entry.label, asset: a.entry.asset,
      stage: a.refund ? "planned" : "refunded",
    })),
  };
}

// Fold one executor result into the journal (returns a new journal).
// Stage derives from what actually landed: reclaim done/gone is final,
// refund-only is resumable, an error with no refund is failed-resumable.
// A row already final (reclaimed/gone) never regresses (SISIR15): a
// resumed run that errors re-processing a settled row must not rewrite
// history — it may only fill in hashes/amounts that were missing.
export function closeoutJournalApply(journal, result) {
  const rows = (journal?.rows ?? []).map((r) => {
    if (r.id !== result?.id) return { ...r };
    if ((r.stage === "reclaimed" || r.stage === "gone")
        && result.reclaim !== "reclaimed" && result.reclaim !== "gone")
      return journalRow({ ...r,
        amount: r.amount || result.amount,
        netRecoveredXlm: r.netRecoveredXlm || result.netRecoveredXlm,
        refundTx: r.refundTx || result.refundTx,
        reclaimTx: r.reclaimTx || result.reclaimTx });
    const stage = result.reclaim === "reclaimed" ? "reclaimed"
      : result.reclaim === "gone" ? "gone"
      : (result.refund === "refunded" || result.refund === "already") ? "refunded"
      : "failed";
    return journalRow({ ...r, stage,
      amount: result.amount ?? r.amount,
      netRecoveredXlm: result.netRecoveredXlm ?? r.netRecoveredXlm,
      refundTx: result.refundTx || r.refundTx,
      reclaimTx: result.reclaimTx || r.reclaimTx,
      error: result.error || "" });
  });
  return { v: 1, seq: (journal?.seq || 0) + 1, sender: journal?.sender || "", started: journal?.started || "", rows };
}

// Write-ahead checkpoint for ONE row mid-envelope (SISIR14). Called
// before the refund tx ("refunding"), the moment it lands
// ("refunded" + hash, before the float reclaim starts) and before the
// reclaim sweep ("reclaiming"). Same whitelist as every journal
// write: only public fields can ride along.
export function closeoutJournalCheckpoint(journal, id, stage, fields = {}) {
  const rows = (journal?.rows ?? []).map((r) => r.id !== id ? { ...r }
    : journalRow({ ...r, stage,
        amount: fields.amount ?? r.amount,
        netRecoveredXlm: fields.netRecoveredXlm ?? r.netRecoveredXlm,
        refundTx: fields.refundTx || r.refundTx,
        reclaimTx: fields.reclaimTx || r.reclaimTx,
        error: "" }));
  return { v: 1, seq: (journal?.seq || 0) + 1, sender: journal?.sender || "", started: journal?.started || "", rows };
}

// Defensive parse of a stored journal: anything malformed, foreign or
// carrying secret-shaped fields is dropped field-by-field (whitelist),
// never trusted. Returns null when there is nothing usable.
export function parseCloseoutJournal(text) {
  let raw;
  try { raw = JSON.parse(String(text ?? "")); } catch { return null; }
  if (!raw || raw.v !== 1 || !Array.isArray(raw.rows) || !raw.rows.length) return null;
  const rows = raw.rows.map(journalRow).filter((r) => r.id > 0);
  if (!rows.length) return null;
  return { v: 1, seq: Number.isInteger(raw.seq) && raw.seq > 0 ? raw.seq : 0,
    sender: ADDR_RE.test(String(raw.sender ?? "")) ? raw.sender : "",
    started: cleanText(raw.started, 40), rows };
}

// The journal lives in TWO stores (SISIR14 live drill): localStorage
// commits asynchronously in Chrome, so a SIGKILL/battery death seconds
// after a checkpoint can lose it — the drill proved exactly that.
// IndexedDB transactions complete durably, so the executor awaits an
// IDB write at every checkpoint and load picks the newer copy by seq.
export function pickCloseoutJournal(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  // SISIR15: seq is only comparable within ONE journal lineage — it
  // resets to 1 for a new batch. A stale IndexedDB copy of an OLD
  // batch (high seq) must never resurrect over a newer batch whose
  // IDB write failed silently: different start times, newer start
  // wins regardless of seq. Same start = same lineage, seq decides.
  const ta = Date.parse(a.started || ""), tb = Date.parse(b.started || "");
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb)
    return tb > ta ? b : a;
  if ((b.seq || 0) !== (a.seq || 0)) return (b.seq || 0) > (a.seq || 0) ? b : a;
  const done = (j) => j.rows.filter((r) => r.stage === "reclaimed" || r.stage === "gone").length;
  return done(b) > done(a) ? b : a;
}

// Resume merge (SISIR14 drill): re-importing the manifest starts a
// fresh journal from the new plan — without merging, the pre-death
// refund tx hash vanished from the final receipt. Carry public facts
// (hashes/amounts) for the same claim ids from the interrupted
// journal into the resumed one; same sender only, fresh stage wins.
// SISIR15: (a) merge ONLY on overlap — a disjoint prev journal is a
// different batch, its rows must not pollute this batch's receipt;
// (b) on overlap, prev rows missing from the fresh plan (envelope
// claimed in the meantime, subset manifest) are KEPT, not dropped —
// their hashes belong in the final receipt; (c) a final prev row
// (reclaimed/gone) never regresses to the fresh plan's stage.
export function mergeCloseoutJournals(prev, fresh) {
  if (!prev || !fresh || (prev.sender && fresh.sender && prev.sender !== fresh.sender))
    return fresh;
  const byId = new Map(prev.rows.map((r) => [r.id, r]));
  if (!fresh.rows.some((r) => byId.has(r.id))) return fresh;
  const freshIds = new Set(fresh.rows.map((r) => r.id));
  const rows = fresh.rows.map((r) => {
    const old = byId.get(r.id);
    if (!old) return { ...r };
    const oldFinal = old.stage === "reclaimed" || old.stage === "gone";
    return journalRow({ ...r,
      stage: oldFinal ? old.stage : r.stage,
      amount: r.amount || old.amount,
      netRecoveredXlm: r.netRecoveredXlm || old.netRecoveredXlm,
      refundTx: r.refundTx || old.refundTx,
      reclaimTx: r.reclaimTx || old.reclaimTx,
      error: oldFinal ? old.error : r.error });
  });
  for (const old of prev.rows)
    if (!freshIds.has(old.id)) rows.push(journalRow(old));
  return { ...fresh, seq: Math.max(fresh.seq || 0, prev.seq || 0) + 1, rows };
}

// --- Ambiguous-kill reconciliation (SISIR15) ---
// Dying AFTER a tx is accepted by the network but BEFORE its result
// is journaled leaves stage "refunding"/"reclaiming" with no hash.
// On resume the chain already moved, so no new tx runs and the hash
// would stay blank in a "complete" receipt forever. These pure
// selectors recover it from public chain records — exactly one
// unambiguous match or null, never a guess.

// Contract events decoded to plain facts by stellar.js:
// {txHash, contractId, topicSymbol, topicId, amountStroops(BigInt)}.
// The contract emits ("refund", id) -> amount exactly once per claim
// (status transition), so a unique hash matching id+amount+contract
// IS the refund tx. Two distinct hashes = ambiguous = null.
export function refundTxFromEvents(events, { claimId, amountStroops, contractId } = {}) {
  const hashes = new Set();
  for (const e of events ?? []) {
    if (!e || e.topicSymbol !== "refund") continue;
    if (Number(e.topicId) !== Number(claimId)) continue;
    if (contractId && e.contractId !== contractId) continue;
    if (amountStroops != null && e.amountStroops != null
        && BigInt(e.amountStroops) !== BigInt(amountStroops)) continue;
    if (/^[0-9a-f]{64}$/i.test(String(e.txHash ?? "")))
      hashes.add(String(e.txHash).toLowerCase());
  }
  return hashes.size === 1 ? [...hashes][0] : null;
}

// Horizon operation records for the activation account. The float
// reclaim ends in account_merge INTO the sender; a merge into anyone
// else (recipient sweep) is not the organizer's reclaim. An account
// merges at most once, but if records disagree, take none.
export function reclaimMergeFromOps(ops, activationAddress, senderAddress) {
  const hits = [];
  for (const op of ops ?? []) {
    if (!op || op.type !== "account_merge") continue;
    if (op.account !== activationAddress) continue;
    if (op.into !== senderAddress) continue;
    const hash = String(op.transaction_hash ?? "").toLowerCase();
    if (/^[0-9a-f]{64}$/.test(hash)) hits.push(hash);
  }
  const uniq = [...new Set(hits)];
  return uniq.length === 1 ? uniq[0] : null;
}

// Horizon effects of the merge tx: the sender's native account_credited
// amount is the float that came back. Multiple distinct credits to
// the sender in one tx = ambiguous amount = null (hash still kept).
export function mergeCreditFromEffects(effects, senderAddress) {
  const amounts = new Set();
  for (const ef of effects ?? []) {
    if (!ef || ef.type !== "account_credited") continue;
    if (ef.account !== senderAddress) continue;
    if (ef.asset_type && ef.asset_type !== "native") continue;
    if (/^\d+(\.\d{1,7})?$/.test(String(ef.amount ?? "")))
      amounts.add(String(ef.amount));
  }
  return amounts.size === 1 ? [...amounts][0] : null;
}

// Resume view: which rows still need the manifest re-imported, and is
// this journal even for the connected wallet?
export function closeoutJournalResume(journal, senderAddress) {
  const rows = journal?.rows ?? [];
  const done = rows.filter((r) => r.stage === "reclaimed" || r.stage === "gone");
  const pending = rows.filter((r) => r.stage !== "reclaimed" && r.stage !== "gone");
  return {
    total: rows.length, doneCount: done.length,
    pendingIds: pending.map((r) => r.id),
    // refunded/reclaiming: principal is back, only the float is left.
    refundedPendingIds: pending
      .filter((r) => r.stage === "refunded" || r.stage === "reclaiming")
      .map((r) => r.id),
    // in-flight when it died: tx may or may not have landed — chain
    // truth decides on re-import, never the journal.
    inFlightIds: pending
      .filter((r) => r.stage === "refunding" || r.stage === "reclaiming")
      .map((r) => r.id),
    complete: rows.length > 0 && pending.length === 0,
    senderMismatch: Boolean(senderAddress && journal?.sender && journal.sender !== senderAddress),
  };
}

const csvCell = guardCsvCell; // SISIR67: shared formula guard (was receipt-only)

// Auditable receipt: one row per envelope, tx hashes + amounts, and
// deliberately NO claim link / code columns (safe to file or share
// with a treasurer). Totals are recomputed from the rows.
export function closeoutReceiptCsv(journal) {
  const rows = (journal?.rows ?? []).map(journalRow);
  const lines = ["claim_id,label,asset,stage,principal_refunded,float_recovered_xlm,refund_tx,reclaim_tx,error"];
  for (const r of rows)
    lines.push([r.id, r.label, r.asset, r.stage, r.amount, r.netRecoveredXlm,
      r.refundTx, r.reclaimTx, r.error].map(csvCell).join(","));
  const sum = closeoutSummary(rows.map((r) => ({
    id: r.id, asset: r.asset, amount: r.amount,
    // "refunding" principal is NOT counted: the tx may never have
    // landed. "reclaiming" means the refund already landed.
    refund: ["refunded", "reclaiming", "reclaimed", "gone"].includes(r.stage) ? "refunded" : null,
    // gone WITH a recovered amount (SISIR15 ambiguous-kill reconcile)
    // counts its float in the total; plain gone counts no float.
    reclaim: r.stage === "reclaimed" || (r.stage === "gone" && r.netRecoveredXlm)
      ? "reclaimed" : r.stage === "gone" ? "gone" : null,
    netRecoveredXlm: r.netRecoveredXlm, error: r.error || undefined,
  })));
  const principal = Object.entries(sum.principalByAsset)
    .map(([c, v]) => `${v} ${c}`).join(" + ") || "0";
  lines.push(["TOTAL", `${sum.counts.reclaimed + sum.counts.gone}/${rows.length} envelopes closed`,
    "", rows.length && rows.every((r) => r.stage === "reclaimed" || r.stage === "gone") ? "complete" : "incomplete", principal, sum.recoveredXlm, "", "", ""]
    .map(csvCell).join(","));
  return lines.join("\n") + "\n";
}
