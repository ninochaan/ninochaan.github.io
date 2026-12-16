// Agent distribution desk: a machine-readable, policy-checked PLAN for a
// batch distribution, built before any funding happens. An AI agent (or a
// payroll script) can propose a distribution; a human approves the plan;
// only then does the existing batch flow fund envelopes. The plan contains
// NO claim codes, NO secrets, NO links — codes are generated at funding
// time and never enter a plan an agent can leak. Pure logic, browser+Node.
import { parseBatchList, planBatch, batchFingerprint, batchFingerprintLegacy,
  batchFingerprintOrdered, batchRowKey, xlmToStroopsBatch,
  stroopsToXlmBatch } from "./batch.js";
import { assetByCode } from "./asset.js";

export const AGENT_POLICY_DEFAULTS = {
  budgetCapXlm: "1000",        // hard ceiling for one distribution
  perEnvelopeCapXlm: "500",    // no single envelope above this
  expiryHours: 72,
  minExpiryHours: 1,
  maxExpiryHours: 24 * 30,
};

// Build a dry-run plan. Never throws on bad input: violations are data, so
// an agent can read them and fix its proposal instead of crashing a flow.
export function buildAgentPlan(text, opts = {}) {
  const p = { ...AGENT_POLICY_DEFAULTS, ...opts };
  const violations = [];
  const assetObj = assetByCode(opts.asset ?? "XLM");
  if (!assetObj) violations.push({ code: "policy", detail: `unknown asset ${opts.asset}` });
  const asset = assetObj ?? assetByCode("XLM");
  // SISIR64: plan asset is the batch context -- ticker rows matching
  // it parse, mismatched rows are named parse violations.
  const parsed = parseBatchList(text, asset.code);
  for (const e of parsed.errors) violations.push({ code: "parse", detail: e });
  for (const d of parsed.duplicates)
    violations.push({ code: "duplicate-label", detail: `label "${d}" appears more than once — envelopes would be indistinguishable to recipients` });

  let budgetCap = null, perCap = null, balance = null, assetBalance = null;
  try { budgetCap = xlmToStroopsBatch(String(p.budgetCapXlm)); }
  catch { violations.push({ code: "policy", detail: "budgetCapXlm is not a valid XLM amount" }); }
  try { perCap = xlmToStroopsBatch(String(p.perEnvelopeCapXlm)); }
  catch { violations.push({ code: "policy", detail: "perEnvelopeCapXlm is not a valid XLM amount" }); }
  if (opts.balanceXlm != null) {
    try { balance = xlmToStroopsBatch(String(opts.balanceXlm)); }
    catch { violations.push({ code: "policy", detail: "balanceXlm is not a valid XLM amount" }); }
  }
  if (opts.assetBalance != null) {
    try { assetBalance = xlmToStroopsBatch(String(opts.assetBalance)); }
    catch { violations.push({ code: "policy", detail: "assetBalance is not a valid amount" }); }
  }
  if (!(p.expiryHours >= p.minExpiryHours && p.expiryHours <= p.maxExpiryHours))
    violations.push({ code: "expiry", detail: `expiryHours ${p.expiryHours} outside ${p.minExpiryHours}–${p.maxExpiryHours}` });
  const plan0 = planBatch(parsed.rows, { asset });
  // Budget cap applies per balance: XLM needed and (stablecoin) principal
  // are separate balances, each must fit the cap on its own.
  if (budgetCap !== null && (plan0.neededStroops > budgetCap || plan0.neededAssetStroops > budgetCap))
    violations.push({ code: "budget-cap", detail: asset.native
      ? `needed ${plan0.neededXlm} XLM (principal ${parsed.totalXlm} + activation ${plan0.activationXlm} + fee reserve + sponsor lock ${plan0.sponsorLockXlm} + sender reserve ${plan0.senderMinXlm}) exceeds budget cap ${p.budgetCapXlm} XLM`
      : `needed ${plan0.neededAssetAmount} ${asset.code} principal + ${plan0.neededXlm} XLM activation/reserve exceeds budget cap ${p.budgetCapXlm} on one balance` });
  if (perCap !== null)
    for (const r of parsed.rows)
      if (r.stroops > perCap)
        violations.push({ code: "per-envelope-cap", detail: `"${r.label}" ${r.amount} ${asset.code} exceeds per-envelope cap ${p.perEnvelopeCapXlm} ${asset.code}` });

  const plan = planBatch(parsed.rows, { balanceStroops: balance, asset, assetBalanceStroops: assetBalance });
  if (plan.affordable === false)
    violations.push({ code: "unaffordable", detail: asset.native
      ? `needs ${plan.neededXlm} XLM incl. activation ${plan.activationXlm} + fee reserve + sponsor lock ${plan.sponsorLockXlm} + sender reserve ${plan.senderMinXlm}, balance short by ${stroopsToXlmBatch(plan.shortfallStroops)} XLM`
      : `needs ${plan.neededAssetAmount} ${asset.code} + ${plan.neededXlm} XLM activation/reserve; short ${stroopsToXlmBatch(plan.shortfallAssetStroops)} ${asset.code} / ${stroopsToXlmBatch(plan.shortfallStroops)} XLM` });

  const fingerprint = parsed.rows.length ? batchFingerprint(parsed.rows, asset.code) : null;
  return {
    kind: "titipklaim.agent-plan", version: 1, dryRun: true,
    approved: false, // a human flips this by funding; agents never self-approve
    fingerprint, asset: asset.code,
    expiryHours: p.expiryHours,
    envelopes: parsed.rows.map((r, i) => {
      // SISIR69: key is row identity + occurrence, not index -- a
      // reordered retry keeps each envelope's key (index keys remapped
      // to a different recipient after a sort).
      const occurrence = parsed.rows.slice(0, i)
        .filter((x) => batchRowKey(x) === batchRowKey(r)).length;
      return {
      index: i, label: r.label, amountXlm: r.amount, amount: r.amount, asset: asset.code,
      // Idempotency key: retrying an approved plan re-uses the same keys,
      // so a crashed agent can never double-fund an envelope.
      idempotencyKey: fingerprint ? `${fingerprint}:${batchRowKey(r, occurrence)}` : null,
      };
    }),
    totals: { count: plan.count, asset: asset.code,
      principalXlm: stroopsToXlmBatch(plan.totalStroops),
      principalAmount: plan.principalAmount, neededAssetAmount: plan.neededAssetAmount,
      activationXlm: plan.activationXlm,
      feeReserveXlm: stroopsToXlmBatch(plan.reserveStroops), sponsorLockXlm: plan.sponsorLockXlm,
      senderMinXlm: plan.senderMinXlm, spendXlm: plan.spendXlm, neededXlm: plan.neededXlm },
    policy: { budgetCapXlm: String(p.budgetCapXlm),
      perEnvelopeCapXlm: String(p.perEnvelopeCapXlm),
      balanceChecked: balance !== null, affordable: plan.affordable },
    violations,
    ok: violations.length === 0,
    containsSecrets: false,
    nextStep: violations.length
      ? "Fix the violations and re-plan. Nothing was funded."
      : "Human reviews this plan, then funds it in the Batch amplop flow. Claim codes are generated only at funding time.",
  };
}

// After funding, an agent reconciles from envelope statuses (no codes needed).
export function agentReconcile(plan, statuses) {
  const by = { open: 0, claimed: 0, refunded: 0, failed: 0, pending: 0 };
  let claimed = 0n, open = 0n, refunded = 0n;
  (plan?.envelopes ?? []).forEach((e, i) => {
    const st = by[statuses?.[i]] !== undefined ? statuses[i] : "pending";
    by[st]++;
    const s = xlmToStroopsBatch(e.amountXlm);
    if (st === "claimed") claimed += s;
    else if (st === "open") open += s;
    else if (st === "refunded") refunded += s;
  });
  return { fingerprint: plan?.fingerprint ?? null, counts: by, asset: plan?.asset ?? "XLM",
    claimedAmount: stroopsToXlmBatch(claimed), openAmount: stroopsToXlmBatch(open),
    refundedAmount: stroopsToXlmBatch(refunded),
    claimedXlm: stroopsToXlmBatch(claimed), openXlm: stroopsToXlmBatch(open),
    refundedXlm: stroopsToXlmBatch(refunded),
    complete: by.pending === 0 && by.failed === 0 && by.open === 0 };
}

// Human-approval import: close the loop. An agent exports a dry-run plan;
// the human imports it here, the plan is re-derived from its envelopes and
// must match its own fingerprint/totals/idempotency keys exactly, and only
// then is the batch list filled for review. Importing never funds — the
// human still presses Fund. A tampered amount, a self-approved plan, or a
// plan smuggling codes/secrets/links is rejected whole, list untouched.
const SECRET_KEYS = /^(code|claim_?code|secret|pin|link|url|private_?key)$/i;
function findSecretKeys(v, path = "") {
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, val]) => [
    ...(SECRET_KEYS.test(k) ? [`${path}${k}`] : []),
    ...findSecretKeys(val, `${path}${k}.`),
  ]);
}
const quoteLabel = (label) =>
  /[",\n;]/.test(label) ? `"${String(label).replace(/"/g, '""')}"` : String(label);

export function importAgentPlan(jsonText) {
  const reject = (errors) => ({ ok: false, errors, batchText: null });
  let plan;
  try { plan = JSON.parse(String(jsonText)); }
  catch { return reject(["not valid JSON — import the .json file the agent exported"]); }
  if (!plan || typeof plan !== "object" || Array.isArray(plan))
    return reject(["plan must be a JSON object"]);
  const errors = [];
  if (plan.kind !== "titipklaim.agent-plan") errors.push("kind is not titipklaim.agent-plan");
  if (plan.version !== 1) errors.push(`unsupported plan version ${plan.version}`);
  if (plan.dryRun !== true) errors.push("plan is not marked dryRun");
  if (plan.approved !== false)
    errors.push("plan claims approved:true — agents never self-approve; only a human funds");
  if (plan.containsSecrets !== false) errors.push("plan does not declare containsSecrets:false");
  const secretKeys = findSecretKeys(plan);
  if (secretKeys.length)
    errors.push(`plan carries secret-bearing field(s): ${secretKeys.join(", ")} — codes are generated at funding, never imported`);
  if (!Array.isArray(plan.envelopes) || !plan.envelopes.length)
    errors.push("plan has no envelopes");
  if (errors.length) return reject(errors);

  const batchText = plan.envelopes
    .map((e) => `${quoteLabel(e?.label ?? "")}, ${e?.amountXlm ?? ""}`).join("\n");
  // Re-derive under the plan's own stated policy: caps/expiry re-checked,
  // so a plan that was edited after export cannot sneak past either.
  const rebuilt = buildAgentPlan(batchText, {
    asset: plan.asset ?? "XLM", // pre-SISIR8 plans are XLM
    budgetCapXlm: plan.policy?.budgetCapXlm,
    perEnvelopeCapXlm: plan.policy?.perEnvelopeCapXlm,
    expiryHours: plan.expiryHours,
  });
  for (const v of rebuilt.violations) errors.push(v.detail);
  // SISIR66: plans exported before label canonicalisation carry the
  // legacy raw-label fingerprint + idempotency keys; accept exactly
  // that recomputation, nothing looser.
  const legacyFp = batchFingerprintLegacy(plan.envelopes.map((e) => ({
    label: e?.label ?? "", stroops: xlmToStroopsBatch(String(e?.amountXlm ?? "")) })),
    plan.asset ?? "XLM");
  // SISIR69: pre-order-insensitivity plans carry the ordered canonical
  // fingerprint + index keys; accept exactly that recomputation too.
  const orderedFp = batchFingerprintOrdered(plan.envelopes.map((e) => ({
    label: e?.label ?? "", stroops: xlmToStroopsBatch(String(e?.amountXlm ?? "")) })),
    plan.asset ?? "XLM");
  const legacyPlan = rebuilt.fingerprint !== plan.fingerprint
    && (legacyFp === plan.fingerprint || orderedFp === plan.fingerprint);
  if (rebuilt.fingerprint !== plan.fingerprint && !legacyPlan)
    errors.push("fingerprint mismatch — envelopes were changed after the plan was exported");
  if (rebuilt.asset !== (plan.asset ?? "XLM") ||
      rebuilt.totals.principalXlm !== plan.totals?.principalXlm ||
      (plan.totals?.neededAssetAmount !== undefined &&
        rebuilt.totals.neededAssetAmount !== plan.totals.neededAssetAmount) ||
      rebuilt.totals.activationXlm !== plan.totals?.activationXlm ||
      rebuilt.totals.neededXlm !== plan.totals?.neededXlm ||
      rebuilt.totals.count !== plan.totals?.count)
    errors.push("totals mismatch — plan totals do not match its envelopes");
  plan.envelopes.forEach((e, i) => {
    if (e?.index !== i) errors.push(`envelope ${i} has wrong index`);
    if (e?.idempotencyKey !== rebuilt.envelopes[i]?.idempotencyKey &&
        !(legacyPlan && (e?.idempotencyKey === `${legacyFp}:${i}`
          || e?.idempotencyKey === `${orderedFp}:${i}`)))
      errors.push(`envelope ${i} idempotency key mismatch`);
  });
  if (errors.length) return reject(errors);
  return { ok: true, errors: [], batchText, asset: rebuilt.asset, fingerprint: rebuilt.fingerprint,
    expiryHours: rebuilt.expiryHours, totals: rebuilt.totals,
    nextStep: "Imported for human review. Nothing funded — check the list, then press Fund all envelopes." };
}
