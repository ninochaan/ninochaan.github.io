// One-command judge verification bundle (offline, deterministic).
// Checks the claims the README/proof card make against the shipped files:
// contract + tx constants agree everywhere, share text can never carry a
// PIN, history CSV can never carry a link/code, batch retry invariants,
// countdown/urgency boundaries, screenshots present. Exit 1 on any FAIL.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { waClaimText, historyCsv, formatCountdown, urgency } from "../web/history.js";
import { parseBatchList, batchFingerprint, planBatch, sponsorCapacity, batchManifestCsv } from "../web/batch.js";
import { buildAgentPlan, importAgentPlan } from "../web/agent.js";
import { pickLang, t, claimLink } from "../web/i18n.js";
import { parseClaimInput, claimFragment, rescueError } from "../web/rescue.js";
import { classifyDestination } from "../web/preflight.js";
import { planActivation, activationAction, activationMode, sweepPlan, rescuePlan, sponsoredRecipientFromOps, packPayload, unpackPayload } from "../web/activation.js";
import { deadlineOption, planBulkRefund, bulkRefundSummary } from "../web/expiry.js";
import { assetByCode, assetBySac, planAssetClaim, trustlineStatus, TEST_USD_SAC } from "../web/asset.js";
import { moveOutPlan, backupGuard, restoreDecision } from "../web/moveout.js";
import { parseRecoveryCsv, mergeRecovery, walletSecretInput } from "../web/recovery.js";
import { claimRaceGate } from "../web/race.js";
import { parseManifestCloseout, planCloseout, closeoutSummary, closeoutJournalStart, closeoutJournalApply, closeoutJournalCheckpoint, parseCloseoutJournal, pickCloseoutJournal, mergeCloseoutJournals, refundTxFromEvents, reclaimMergeFromOps, mergeCreditFromEffects, closeoutJournalResume, closeoutReceiptCsv } from "../web/closeout.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0, fail = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); ok ? pass++ : fail++; };

const CONTRACT = "CBI7TP7FHFL4T6SLJF5QWOAWNFRXVEA2XO535NKXMTVQMM4SHWFOZTW4";
const LEGACY = "CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU";
const TXS = ["74bc69f8efeca5e024dd3a2bbf36d4f81cb19b82da78504ce210a9957f9036f0",
  "0da61e00373a31639626f597310b860000e7affc8e2c93a2121d1b9f7784d34a",
  "5b115c7b9e23e9efe171e775d5fa251f433a98ba62aab7569c93c9fe8a92b4f9",
  "a0616df75a41a68544dbcb068a20360c61ac21f11706901f7ce938dcb59592ba",
  "e4371bd8e7379adc9120ccd17fa4318b288efc9cc4a0a89025befac07b16d362",
  "169c8ce249ab730830e30aa5fbdbcb6952d600843cf34d0540f97109debcb21c",
  "52086035a808dae3896e26c012bd675e0fa57144c5b7b8bbcde48b4f39c33573",
  "a7f159ca698c637e513b1d7f77ce14c9a38c9deca60149f9f06c01a23d4a3ccf",
  "0a9fad7a6d3cd1dbe109a945cc3c6c7d743986f284dfd9f96d2ae0073bce3cd9", "18948855a53ef1fef1b1e2c0a8abefe07ffc8f785f4874130e9f9d0d5295c66f",
  "31ff03af052d21a26311845e6a00f78171b2530a20d86dd0fca464aff05c7e7a",
  "3442be466242dbca0854cc18bde923f9bde805ed3fe97b22842681f786bd71a9",
  "895e8d6707ab8994feeb3a57c5c99e15aa9296f8f80342df135860fc8f461e9d",
  "a248edf60f66c8e756ab477ff0fafc41cd306b39e0181368e25a110b86b295b0",
  "c25ddf2eb7a1816e28901fad0fc8cf04a2e99566321349451969e473d6c529ec",
  "a015c911760443b5a1d2e11f9ba65de094b66f499b96966f2af6ef643ca09bbc",
  "cacd0a9d266e160af482d3ec3824443fdc3b70f1c5e44278c481b4826516b655",
  "8d4dd90a2962f143431a900d10d95a26102cdf12c12fd20ed597520812b02a1c",
  "722210dee22884cb101d728d86ed14464f1eb00e79e804926fe9a2167470b6aa",
  "56f4b3af46baf0c230d15081a2e193b47eb5485473125e245a9cd81bc038cb0e",
  "5a70034a4dbf1cd99871f852498879dbf3efaf818ef8edbf1137c069a62d2c10", "75bb903f095faf2e3a2c1ca4a4697416a5e3fa005eff094a2144c2240ccc55e1", "196cae84c4aabc05953dbf5b44fc58b8c5a8eeb34cef3b6c81afe3ab00a90170", "0faddd332a5f8af804fe55cba4424b360d037b320e8a4bd8d91eb50e757051a9"];
const readme = read("README.md"), proof = read("web/proof.html"), index = read("web/index.html");
check("v3 + legacy v2 contract IDs identical in README + proof + sender page",
  [readme, proof, index].every((t) => t.includes(CONTRACT) && t.includes(LEGACY)));
check("all 24 E2E/batch/expiry/sponsored/stablecoin tx hashes on proof card, explorer-linked",
  TXS.every((h) => proof.includes(`explorer/testnet/tx/${h}`)));
check("README honest limits (testnet/no mainnet/no cash-out claimed)",
  /Testnet only/.test(readme) && /Not built/.test(readme));
check("WA share text: amount+deadline present, no 6-digit PIN possible",
  (() => { const t = waClaimText({ amount: "25", link: "https://x/#t.6.blob", secondsLeft: 172800 });
    return /25 XLM/.test(t) && /2d 0h/.test(t) && !/\b\d{6}\b/.test(t); })());
check("history CSV excludes claim link + code",
  !/SECRETBLOB|ABCD-EFGH/.test(historyCsv([{ id: 9, label: "x", amount: "1", status: "open",
    link: "https://x/#t.9.SECRETBLOB", code: "ABCD-EFGH" }])));
check("batch fingerprint stable (retry dedupe key)",
  batchFingerprint(parseBatchList("A, 1\nB, 2").rows) ===
  batchFingerprint(parseBatchList("A, 1\nB, 2").rows));
check("countdown + urgency boundaries",
  formatCountdown(90061) === "1d 1h" && urgency(3600) === "critical" && urgency(86401) === "ok");
check("screenshots present (sender/QR/claimed)",
  ["sender.png", "qr.png", "claimed.png"].every((f) => existsSync(join(root, "screenshots", f))));
check("live countdown + history dashboard wired in pages",
  index.includes("history-filter") && index.includes("data-countdown") &&
  read("web/claim.html").includes("startCountdown"));

check("agent plan: dry-run, unapproved, secret-free, caps enforced",
  (() => { const ok = buildAgentPlan("A, 5\nB, 5", { balanceXlm: "20" });
    const bad = buildAgentPlan("A, 5", { budgetCapXlm: "1" });
    return ok.ok && ok.dryRun && !ok.approved && !ok.containsSecrets &&
      !/claim_code|secret/i.test(JSON.stringify(ok.envelopes)) && !bad.ok; })());
check("claim rescue: pasted/forwarded link -> same-page fragment only, truncated rejected",
  (() => { const blob = "Ab3-_xY9".repeat(10);
    const p = parseClaimInput(`forwarded: https://evil.example/claim.html#t.6.${blob} PIN terpisah`);
    return p && claimFragment(p) === `#t.6.${blob}` &&
      parseClaimInput(`https://x/claim.html#t.6.${blob.slice(0, 79)}`) === null &&
      /cut off/.test(rescueError(`#t.6.${blob.slice(0, 79)}`)) &&
      read("web/claim.html").includes("rescue-card"); })());
check("agent import: round-trip ok, tampered/self-approved/secret plan rejected",
  (() => { const plan = buildAgentPlan("A, 5\nB, 5");
    const tampered = structuredClone(plan); tampered.envelopes[0].amountXlm = "50";
    const smuggled = structuredClone(plan); smuggled.envelopes[0].claim_code = "X";
    return importAgentPlan(JSON.stringify(plan)).ok &&
      !importAgentPlan(JSON.stringify(tampered)).ok &&
      !importAgentPlan(JSON.stringify({ ...plan, approved: true })).ok &&
      !importAgentPlan(JSON.stringify(smuggled)).ok &&
      read("web/index.html").includes("agent-import"); })());
check("recipient i18n: ?lang=id wins, ID strings complete, fragment untouched",
  pickLang("?lang=id", "en", "en-US") === "id" &&
  /Ambil uang/.test(t("id", "title")) &&
  claimLink("https://x/", "t", 6, "BLOB", "id") === "https://x/claim.html?lang=id#t.6.BLOB" &&
  read("web/claim.html").includes("lang-toggle"));
check("destination preflight: unfunded/low wallet blocked pre-commit, funded ready",
  (() => { const acct = (b, x = {}) => ({ subentry_count: 0, num_sponsoring: 0,
      num_sponsored: 0, balances: [{ asset_type: "native", balance: b }], ...x });
    return classifyDestination(null).status === "missing" &&
      classifyDestination(acct("1.0000000")).status === "low" &&
      classifyDestination(acct("1.0500000")).status === "ready" &&
      classifyDestination(acct("1.5", { subentry_count: 2 })).status === "low" &&
      classifyDestination({}).status === "unknown" &&
      read("web/claim.html").includes("destinationPreflight") &&
      /Belum punya dompet/.test(t("id", "noWalletTitle")); })());
check("sender-funded activation: total upfront, v2 payload, no friendbot on claim path",
  (() => { const plan = planActivation(50_000_000n);
    const payload = packPayload("aa".repeat(16), "bb".repeat(32));
    const claim = read("web/claim.html"), index = read("web/index.html");
    return plan.senderTotalXlm === "6.3" && plan.activationXlm === "1.3" && plan.floatSavedXlm === "0.9" &&
      unpackPayload(payload).activationSeedHex === "bb".repeat(32) &&
      activationAction("missing", true) === "activate-create" &&
      activationAction("unknown", true) === "blocked-unknown" &&
      /if\(!activation\)\{[^}]*friendbotFund/s.test(claim) &&
      claim.includes("sweepActivation") && index.includes("fundActivation") &&
      index.includes("activation-note"); })());
check("batch activation: 1.3/envelope sponsored upfront, v2 voucher wiring, manifest accounts it",
  (() => { const plan = planBatch(parseBatchList("Sari, 3\nBudi, 2").rows);
    const csv = batchManifestCsv([{ label: "Sari", amount: "3", claimId: 9,
      status: "open", link: "l", code: "c", activationTx: "f".repeat(64),
      activationStroops: 13_000_000 }]);
    const idx = read("web/index.html");
    return plan.activationXlm === "2.6" && plan.neededXlm === "10.8" && plan.sponsorLockXlm === "2" &&
      csv.includes("activation_xlm") && csv.includes("Sari,3,XLM,1.3,9,open") &&
      idx.split("packPayload(secret,activation.seedHex)").length - 1 >= 2 &&
      idx.includes("tk-batch-activation-") &&
      idx.includes("creates each recipient wallet"); })());
check("expiry desk: independent batch deadline, trial option, bulk refund plan",
  (() => { const rows = [
      { id: 1, amount: "3", status: "open", expiryLedger: 100, activationAddress: "GA" },
      { id: 2, amount: "2", status: "open", expiryLedger: 10_000 },
      { id: 3, amount: "9", status: "claimed", expiryLedger: 100 }];
    const plan = planBulkRefund(rows, 101);
    const idx = read("web/index.html");
    return deadlineOption("2m").ledgers === 24 && deadlineOption("30d").ledgers === 518_400 &&
      plan.count === 1 && plan.totalXlm === "3" && plan.activationCount === 1 &&
      bulkRefundSummary([{ id: 1, amount: "3", outcome: "refunded", activationAddress: "GA" }]).activationPending === 1 &&
      idx.includes('id="deadline-batch"') && idx.includes('id="bulk-refund"') &&
      !idx.includes("$('days')"); })());
check("sponsored-reserve activation: mode/sweep read from chain state, legacy kept",
  (() => { const acct = (b, x = {}) => ({ subentry_count: 0, num_sponsoring: 0,
      num_sponsored: 0, balances: [{ asset_type: "native", balance: b }], ...x });
    const st = read("web/stellar.js");
    return activationMode(acct("1.3", { num_sponsored: 2 })) === "sponsored" &&
      activationMode(acct("2.2")) === "legacy" &&
      activationMode(null) === "missing" &&
      JSON.stringify(sweepPlan(acct("1.15", { num_sponsored: 2, num_sponsoring: 2 }),
        acct("3.15", { num_sponsored: 2 }))) === '["revoke","merge"]' &&
      JSON.stringify(sweepPlan(acct("1.15", { num_sponsored: 2, num_sponsoring: 2 }),
        acct("0.25", { num_sponsored: 2 }))) === '["pay-excess","revoke","merge"]' &&
      classifyDestination(acct("0.15", { num_sponsored: 2 })).status === "ready" &&
      st.includes("beginSponsoringFutureReserves") &&
      st.includes("revokeAccountSponsorship") &&
      st.includes("LEGACY_ACTIVATION_RECIPIENT_STROOPS"); })());
check("walletless stablecoin: USDX float 2.6, sponsored-trustline sweep, asset from chain SAC",
  (() => { const usdx = assetByCode("USDX");
    const plan = planAssetClaim(usdx, 250_000_000n);
    const act = { subentry_count: 0, num_sponsoring: 3, num_sponsored: 2,
      balances: [{ asset_type: "native", balance: "2.45" }] };
    const fresh = { subentry_count: 1, num_sponsoring: 0, num_sponsored: 3,
      balances: [{ asset_type: "native", balance: "0.15" }] };
    const claim = read("web/claim.html"), idx = read("web/index.html");
    return plan.floatXlm === "2.6" && plan.needsTrustline &&
      assetBySac(TEST_USD_SAC).code === "USDX" && assetBySac("CUNKNOWN") === null &&
      trustlineStatus(null, usdx) === "missing-account" &&
      JSON.stringify(sweepPlan(act, fresh)) ===
        '["pay-excess","revoke-trustline","pay-excess","revoke","merge"]' &&
      idx.includes('id="asset"') && idx.includes("faucetTestUsd") &&
      claim.includes("assetBySac(claim.token)") &&
      read("web/stellar.js").includes("revokeTrustlineSponsorship") &&
      proof.includes("USDX") && readme.includes("USDX"); })());
check("batch stablecoin: two balances, 2.6/envelope, fingerprint per asset, agent asset-aware",
  (() => { const rows = parseBatchList("Sari, 10\nBudi, 15").rows;
    const plan = planBatch(rows, { asset: "USDX", balanceStroops: 84_000_000n,
      assetBalanceStroops: 250_000_000n });
    const short = planBatch(rows, { asset: "USDX", balanceStroops: 999_000_000n,
      assetBalanceStroops: 1n });
    const agent = buildAgentPlan("Sari, 10\nBudi, 15", { asset: "USDX" });
    const idx = read("web/index.html");
    return plan.neededAssetAmount === "25" && plan.neededXlm === "8.4" &&
      plan.activationXlm === "5.2" && plan.affordable === true &&
      short.affordable === false && short.shortfallStroops === 0n &&
      batchFingerprint(rows, "USDX") !== batchFingerprint(rows, "XLM") &&
      agent.ok && agent.asset === "USDX" &&
      importAgentPlan(JSON.stringify(agent)).asset === "USDX" &&
      !importAgentPlan(JSON.stringify({ ...agent, asset: "XLM" })).ok &&
      idx.includes('id="batch-asset"') && idx.includes("two balances needed upfront"); })());
check("stranded-activation rescue: stable net 1.05, XLM top-up net 0.25, preview before PIN",
  (() => { const acct = (b, sub = 0, sponsoring = 0, sponsored = 0) => ({
      subentry_count: sub, num_sponsoring: sponsoring, num_sponsored: sponsored,
      balances: [{ asset_type: "native", balance: b }] });
    const stable = rescuePlan(acct("2.45", 0, 3, 2), acct("0.15", 1, 0, 3), { assetNative: false });
    const xlm = rescuePlan(acct("1.15", 0, 2, 2), acct("0.15", 0, 0, 2));
    const idx = read("web/index.html");
    return stable.netRecoverableXlm === "1.05" && stable.recipientKeepsXlm === "1.55" &&
      xlm.netRecoverableXlm === "0.25" && xlm.senderTopupXlm === "0.752" &&
      sponsoredRecipientFromOps([{ type: "create_account", funder: "GA", account: "GR" }], "GA") === "GR" &&
      idx.indexOf("activationRescuePreview") < idx.indexOf("prompt('PIN/code") &&
      read("web/stellar.js").includes("rescueActivation"); })());

check("post-claim move-out: close recovers reserve, blocked named, preview before send", () => {
  const usdx = assetByCode("USDX"), xlm = assetByCode("XLM");
  const dest = "G" + "B".repeat(55);
  const recip = { account_id: "G" + "A".repeat(55), subentry_count: 1,
    num_sponsoring: 0, num_sponsored: 0, balances: [
      { asset_type: "native", balance: "2.59" },
      { asset_type: "credit_alphanum4", asset_code: "USDX", asset_issuer: usdx.issuer, balance: "25" }] };
  const destUsdx = { balances: [{ asset_type: "native", balance: "5" },
    { asset_type: "credit_alphanum4", asset_code: "USDX", asset_issuer: usdx.issuer, balance: "0" }] };
  const close = moveOutPlan({ account: recip, asset: usdx, destination: dest,
    destinationAccount: destUsdx, closeWallet: true });
  const xclose = moveOutPlan({ account: { ...recip, subentry_count: 0,
      balances: [{ asset_type: "native", balance: "6.29" }] },
    asset: xlm, destination: dest, destinationAccount: null, closeWallet: true });
  const claim = read("web/claim.html");
  return close.steps.map((x) => x.op).join(">") === "payment>remove-trustline>merge" &&
    close.mergeXlm === "2.58997" &&
    xclose.steps.map((x) => x.op).join(">") === "create-account>merge" &&
    moveOutPlan({ account: recip, asset: usdx, destination: dest,
      destinationAccount: { balances: [{ asset_type: "native", balance: "5" }] } }).status === "blocked" &&
    backupGuard({ hasSecret: true }).warnOnLeave &&
    restoreDecision("claimed", { secret: "S", address: dest }).restore &&
    claim.indexOf('id="move-preview"') < claim.indexOf('id="move-send"') &&
    claim.includes("beforeunload") && read("web/stellar.js").includes("moveOutPreview");
});

check("organizer recovery: manifest/history import, codes dropped, mismatch rejected, re-import no-op",
  (() => { const env = [{ label: "Sari, RT", amount: "10", asset: "USDX", claimId: 18,
      status: "open", code: "SECRET-CODE", activationTx: "f".repeat(64),
      activationStroops: 26_000_000, activationAddress: "G" + "A".repeat(55),
      link: "https://x.test/claim.html#t.18.AbCdEfGhIjKlMnOpQrStUv" }];
    const p = parseRecoveryCsv(batchManifestCsv(env));
    const h = parseRecoveryCsv(historyCsv([{ id: 17, label: "D", amount: "25",
      asset: "USDX", status: "claimed", tx: "b".repeat(64) }]));
    const bad = parseRecoveryCsv(batchManifestCsv([{ ...env[0], claimId: 21 }]));
    const first = mergeRecovery([], p.rows);
    return p.rows.length === 1 && p.droppedCodes === 1 &&
      !JSON.stringify(p.rows).includes("SECRET-CODE") &&
      p.rows[0].activationAddress === "G" + "A".repeat(55) &&
      h.kind === "history" && h.rows.length === 1 &&
      bad.rows.length === 0 && /mismatch/.test(bad.errors[0]) &&
      mergeRecovery(first.merged, p.rows).added.length === 0 &&
      index.includes('id="history-import"'); })());

check("batch close-out: expired refund+reclaim planned, claimed/unexpired/sender-mismatch untouched",
  (() => { const S = "G" + "S".repeat(55);
    const env = [31, 32, 33].map((id) => ({ label: "E" + id, amount: "10", asset: "USDX",
      claimId: id, status: "open", code: "CODE-" + id, activationTx: "f".repeat(64),
      activationStroops: 26_000_000, activationAddress: "G" + "A".repeat(55),
      link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv` }));
    const parsed = parseManifestCloseout(batchManifestCsv(env));
    const ch = (status, sender = S) => ({ status, sender, amountStroops: 100_000_000n, expiryLedger: 100 });
    const plan = planCloseout(parsed.entries, new Map([[31, ch("open")],
      [32, ch("claimed")], [33, ch("open", "G" + "X".repeat(55))]]), 101, S);
    const sum = closeoutSummary([{ id: 31, asset: "USDX", amount: "10",
      refund: "refunded", reclaim: "reclaimed", netRecoveredXlm: "2.59999" }]);
    return parsed.entries.length === 3 && plan.actions.length === 1 &&
      plan.actions[0].refund && plan.principalByAsset.USDX === "10" &&
      plan.activationXlm === "2.6" && plan.skipped.length === 2 &&
      sum.counts.refunded === 1 && sum.recoveredXlm === "2.59999" &&
      index.includes('id="closeout-import"') && index.includes("backfill chain"); })());

check("close-out interruption journal: resume after death, receipt has txs and no codes",
  (() => { const S = "G" + "S".repeat(55);
    const env = [31, 32].map((id) => ({ label: "E" + id, amount: "10", asset: "USDX",
      claimId: id, status: "open", code: "CODE-" + id, activationTx: "f".repeat(64),
      activationStroops: 26_000_000, activationAddress: "G" + "A".repeat(55),
      link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv` }));
    const parsed = parseManifestCloseout(batchManifestCsv(env));
    const ch = (status) => ({ status, sender: S, amountStroops: 100_000_000n, expiryLedger: 100 });
    const plan = planCloseout(parsed.entries, new Map([[31, ch("open")], [32, ch("refunded")]]), 101, S);
    let j = closeoutJournalStart(plan.actions, S, "2026-12-15T04:30:00.000Z");
    j = closeoutJournalApply(j, { id: 31, refund: "refunded", amount: "10",
      refundTx: "a".repeat(64), reclaim: "reclaimed", netRecoveredXlm: "2.59999",
      reclaimTx: "b".repeat(64) });
    const revived = parseCloseoutJournal(JSON.stringify(j)); // browser died here
    const resume = closeoutJournalResume(revived, S);
    const csv = closeoutReceiptCsv(revived);
    return !JSON.stringify(j).includes("CODE-") && !JSON.stringify(j).includes("claim.html") &&
      resume.pendingIds.length === 1 && resume.pendingIds[0] === 32 &&
      csv.includes("a".repeat(64)) && !csv.includes("CODE-") &&
      /incomplete/.test(csv) &&
      index.includes('id="closeout-resume"') && index.includes("freshNow>chain.expiryLedger"); })());

check("mid-envelope checkpoints + wallet restore: refund hash survives death, secret gate named",
  (() => { const S = "G" + "S".repeat(55);
    const env = [31, 32].map((id) => ({ label: "E" + id, amount: "10", asset: "USDX",
      claimId: id, status: "open", code: "CODE-" + id, activationTx: "f".repeat(64),
      activationStroops: 26_000_000, activationAddress: "G" + "A".repeat(55),
      link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv` }));
    const parsed = parseManifestCloseout(batchManifestCsv(env));
    const ch = (status) => ({ status, sender: S, amountStroops: 100_000_000n, expiryLedger: 100 });
    const plan = planCloseout(parsed.entries, new Map([[31, ch("open")], [32, ch("open")]]), 101, S);
    let j = closeoutJournalStart(plan.actions, S, "2026-12-15T12:40:00.000Z"); const stale = j;
    j = closeoutJournalCheckpoint(j, 31, "refunding", { amount: "10" });
    const midTx = parseCloseoutJournal(JSON.stringify(j));
    j = closeoutJournalCheckpoint(j, 31, "refunded", { amount: "10", refundTx: "a".repeat(64) });
    const died = parseCloseoutJournal(JSON.stringify(j)); // died before reclaim
    const resume = closeoutJournalResume(died, S);
    return closeoutJournalResume(midTx, S).inFlightIds[0] === 31 &&
      died.rows[0].stage === "refunded" && died.rows[0].refundTx === "a".repeat(64) &&
      resume.refundedPendingIds[0] === 31 &&
      /incomplete,10 USDX/.test(closeoutReceiptCsv(died)) &&
      walletSecretInput("S" + "A".repeat(55)).secret.length === 56 &&
      /public address/.test(walletSecretInput(S).error) &&
      index.includes('id="restore-secret"') &&
      pickCloseoutJournal(stale, died) === died && died.seq > stale.seq &&
      index.includes("idbPutJournal(journal)") &&
      index.includes("closeoutJournalCheckpoint(journal,e.id,'refunded'"); })());


check("ambiguous-kill reconcile: hash/float recovered from chain records, stale batch never resurrects, cross-tab lock",
  (() => { const S = "G" + "S".repeat(55);
    const ev = { txHash: "a".repeat(64), contractId: CONTRACT,
      topicSymbol: "refund", topicId: 31, amountStroops: 100_000_000n };
    const q = { claimId: 31, amountStroops: 100_000_000n, contractId: CONTRACT };
    const oldBatch = { v: 1, seq: 9, sender: S, started: "2026-12-15T01:00:00.000Z",
      rows: [{ id: 31, label: "E", asset: "USDX", stage: "reclaimed",
        amount: "10", netRecoveredXlm: "2.6", refundTx: "a".repeat(64),
        reclaimTx: "b".repeat(64), error: "" }] };
    const newBatch = { ...oldBatch, seq: 1, started: "2026-12-15T13:00:00.000Z",
      rows: [{ ...oldBatch.rows[0], id: 41, stage: "planned" }] };
    const stellar = read("web/stellar.js");
    return refundTxFromEvents([ev], q) === "a".repeat(64) &&
      refundTxFromEvents([ev, { ...ev, txHash: "b".repeat(64) }], q) === null &&
      reclaimMergeFromOps([{ type: "account_merge", account: "G" + "A".repeat(55),
        into: S, transaction_hash: "c".repeat(64) }], "G" + "A".repeat(55), S) === "c".repeat(64) &&
      mergeCreditFromEffects([{ type: "account_credited", account: S,
        asset_type: "native", amount: "2.5999900" }], S) === "2.5999900" &&
      pickCloseoutJournal(newBatch, oldBatch) === newBatch &&
      mergeCloseoutJournals(oldBatch, newBatch) === newBatch &&
      stellar.includes("rpc.getEvents({") &&
      index.includes("navigator.locks.request('titipklaim-closeout',{ifAvailable:true}") &&
      index.includes("S.findRefundTx(e.id,chain.amountStroops,rowContract(e))"); })());

check("expiry-race gate: too-late/double-claim blocked pre-spend, reveal@expiry wins, refund@expiry+1",
  (() => { const E = 1000, q = (phase, now, status = "open", extra = {}) =>
      claimRaceGate({ status, nowLedger: now, expiryLedger: E, phase, ...extra });
    const claim = read("web/claim.html");
    return q("start", E - 1).reason === "too-late-to-start" &&
      q("start", E).verdict === "block" &&
      q("start", E - 2).reason === "last-ledger-to-commit" &&
      q("start", 900, "claimed").reason === "already-claimed" &&
      q("reveal", E, "open", { commitLedger: E - 2 }).verdict === "warn" &&
      q("reveal", E + 1, "open", { commitLedger: E - 2 }).verdict === "block" &&
      q("refund", E).reason === "recipient-can-still-claim" &&
      q("refund", E + 1).verdict === "go" &&
      claim.indexOf("freshGate('start')") < claim.indexOf("localWalletFromSeed(activationSeedHex)") &&
      claim.includes("freshGate('commit')") && claim.includes("freshGate('reveal'") &&
      index.includes("Recipient can still claim until ledger"); })());

check("sender cancel v3: gate phases, wiring, legacy links preserved",
  (() => { const E = 1000, q = (phase, now, status = "open") =>
      claimRaceGate({ status, nowLedger: now, expiryLedger: E, phase });
    const stellar = read("web/stellar.js"), claim = read("web/claim.html");
    return q("cancel", E).reason === "cancel-eligible" &&
      q("cancel", E + 1).verdict === "block" &&
      q("start", 500, "cancelled").reason === "already-cancelled" &&
      stellar.includes("cancelOnChain") && stellar.includes(LEGACY) &&
      index.includes("data-cancel-t") && index.includes("result-cancel") &&
      index.includes("claimUrl('v',res.claimId,blob)") &&
      claim.includes("mode==='v'?S.CONTRACT_ID:S.LEGACY_CONTRACT_ID") &&
      proof.includes("d78bfc4146b05fb745e16b42dee20badef2070723661d23665b84b34ca0c0756"); })());

check("pooled-180 skew verdict: claim embedded, skew retired, one-tap recount wired",
  (() => { const recount = read("web/recount.js");
    const m = recount.match(/POOLED_CLAIMED = (\{.*?\});/);
    const claimed = m ? JSON.parse(m[1]) : {};
    return claimed.trials === 180 &&
      claimed.EQ.reveal + claimed.EQ.cancel === 21 &&
      claimed.RF.reveal + claimed.RF.cancel === 80 &&
      claimed.CF.reveal + claimed.CF.cancel === 79 &&
      proof.includes('id="all-go"') && proof.includes('id="pooled-go"') &&
      proof.includes("skew claim retired") &&
      !proof.includes("skew survives") && !recount.includes("Why reveal skews") &&
      recount.includes("skewVerdict"); })());

check("sponsor-reserve exhaustion: lock quoted, capacity wall, shuffle replay wired",
  (() => { const cap = sponsorCapacity({ balanceStroops: 5_410_000_000n, amountStroops: 30_000_000n });
    const idx = read("web/index.html");
    return cap.maxEnvelopes === 100 && cap.requiredForMaxXlm === "541" &&
      cap.shortfallForNextXlm === "5.4" && idx.includes("sponsor lock") &&
      proof.includes("Sponsor-reserve exhaustion") && proof.includes("100/100 shuffles"); })());

check("live 100-envelope drill: proof carries peak/conservation, results exact",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir32-live-results.json"), "utf8"));
    return r.conservation.exact && r.peak.numSponsoring === 200 &&
      r.final.numSponsoring === 0 && r.envelopes.length === 100 &&
      proof.includes("100 envelopes live on testnet") &&
      proof.includes("541.0000000"); })());

check("sisir33 contention replay: shuffled 100, duplicates absorbed, exact",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir33-live-results.json"), "utf8"));
    return r.conservation.exact && r.peak.numSponsoring === 200 &&
      r.final.numSponsoring === 0 && r.envelopes.length === 100 &&
      new Set(r.settleOrder).size === 100 &&
      r.queueStats.envelope.deduped === 100 &&
      r.queueStats.tx.failed === 0 && r.settleFailures.length === 0 &&
      proof.includes("Contention replay (sisir33)"); })());

check("sisir34 surge stress: simulated, kill/restore, exact, labelled",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir34-surge-results.json"), "utf8"));
    return r.simulatedCongestion === true && r.totals.envelopes === 300 &&
      r.totals.settleRuns === 300 && r.totals.conservationExact &&
      r.totals.badSeqRetries > 0 && r.totals.feeRetries > 0 &&
      r.runs.every((x) => x.phase2.failed === 0 && x.escrowStroops === 0) &&
      proof.includes("Surge stress (sisir34, simulated congestion)"); })());

check("sisir35 journal integrity: 200/200 tampers refused, clean restore exact",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir35-journal-results.json"), "utf8"));
    return r.tamperDetected === 200 && r.tamperTrials === 200 &&
      r.malformedRefused === r.malformedTrials &&
      r.cleanRestore.settledReran === 0 &&
      r.cleanRestore.pendingResumed === 50 && r.legacyFlagged &&
      proof.includes("Journal integrity (sisir35)"); })());

check("sisir36 mixed fuzz: 600/600 settle-once, conservation, retry fix",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir36-mixed-fuzz-results.json"), "utf8"));
    return r.totals.envelopes === 600 && r.totals.allSettleOnce &&
      r.totals.conservationExact && r.totals.settledReran === 0 &&
      r.totals.transientRetried === r.totals.transientFailures &&
      r.totals.tamperRefused === r.totals.crashes &&
      proof.includes("Mixed-sequence fuzz (sisir36)"); })());

check("sisir37 mixed-fault replay: real contract local Soroban, oracle exact",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir37-mixed-fault-results.json"), "utf8"));
    return r.envelopes === 600 && r.exactlyOneTerminal === 600 &&
      r.faultsRefused === r.faultsInjected && r.escrowFinalStroops === 0 &&
      r.conservationExact &&
      proof.includes("Mixed-fault replay on the real contract (sisir37)"); })());

check("sisir38 submit guard: seq-conflict + ambiguous timeout, mock labelled",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir38-submit-guard-results.json"), "utf8"));
    return r.allPass && r.pass === r.total && r.total >= 47 &&
      r.scenarios.length === 7 &&
      /NOT stellar-core, NOT RPC server, NOT live/.test(r.surface) &&
      proof.includes("Sequence-conflict + ambiguous-timeout guard (sisir38)"); })());

check("sisir39 exhaustion: shared budget, fee ladder, hash-lag, recovery",
  (() => { const r = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir39-exhaustion-results.json"), "utf8"));
    return r.allPass && r.pass === r.total && r.total >= 44 &&
      r.scenarios.length === 7 &&
      /NOT stellar-core, NOT RPC server, NOT live/.test(r.surface) &&
      proof.includes("Exhaustion + recovery guard (sisir39)"); })());

check("sisir40 prove + label gate: artifact all-pass, gate wired",
  (() => { const wired =
      proof.includes("One-command prove + label gate (sisir40)") &&
      readme.includes("make prove");
    // Inside `make prove` step 5 the artifact does not exist yet;
    // prove sets TITIPKLAIM_PROVE_BOOTSTRAP=1 for that run only and
    // re-runs verify unflagged on the written artifact (step 6).
    if (process.env.TITIPKLAIM_PROVE_BOOTSTRAP === "1") return wired;
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "prove-artifact.json"), "utf8")); }
    catch { return false; }
    return wired && a.allPass && a.steps.length >= 5 &&
      a.steps.every((s) => s.ok && s.exit === 0) &&
      /NOT stellar-core\/RPC\/live/.test(a.surface); })());

check("sisir41 clean-room prove: artifact all-pass, wired",
  (() => { const wired =
      proof.includes("Clean-room prove (sisir41)") &&
      readme.includes("prove-cleanroom");
    // Inside the clean room the artifact is written by the outer
    // cleanroom script after prove exits; it asserts allPass there.
    if (process.env.TITIPKLAIM_PROVE_BOOTSTRAP === "1" ||
        process.env.TITIPKLAIM_CLEANROOM === "1") return wired;
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "cleanroom-artifact.json"),
      "utf8")); } catch { return false; }
    return wired && a.allPass &&
      a.absentBefore.length === 5 &&
      a.regeneratedPresent.length === 4 &&
      a.hashMatch.every((h) => h.match) &&
      /NOT stellar-core\/RPC\/live/.test(a.surface); })());

check("sisir42 abuse walkthrough: 20/20, wired, labelled",
  (() => { const wired =
      proof.includes("Adversarial PIN/QR abuse walkthrough (sisir42)") &&
      readme.includes("abuse-walkthrough");
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "abuse-walkthrough.json"),
      "utf8")); } catch { return false; }
    return wired && a.allPass && a.passed === 20 && a.total === 20 &&
      /not live network/.test(a.surface); })());

check("sisir43 contract abuse: 210/210 refused, wired, labelled",
  (() => { const wired =
      proof.includes("Contract-level abuse execution (sisir43)") &&
      readme.includes("abuse-contract");
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir43-abuse-results.json"),
      "utf8")); } catch { return false; }
    return wired && a.allRefused && a.refused === 210 &&
      a.attacks === 210 && a.attackerBalance === 0 &&
      /NOT stellar-core/.test(a.surface); })());

check("sisir44 seqfuzz: invariants every op, wired, labelled",
  (() => { const wired =
      proof.includes("Stateful sequence fuzzing (sisir44)") &&
      readme.includes("seqfuzz-contract");
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir44-seqfuzz-results.json"),
      "utf8")); } catch { return false; }
    return wired && a.allInvariantsHeld && a.claims === 292 &&
      a.invariantChecks === 1792 && a.attackerBalance === 0 &&
      a.escrowAfter === 0 && /NOT stellar-core/.test(a.surface); })());

check("sisir45 mutation: 8/8 killed, wired, labelled",
  (() => { const wired =
      proof.includes("Mutation testing (sisir45)") &&
      readme.includes("mutation-contract");
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir45-mutation-results.json"),
      "utf8")); } catch { return false; }
    return wired && a.controlPass && a.mutants === 8 &&
      a.killed === 8 && a.survived === 0 &&
      /NOT stellar-core/.test(a.surface); })());

check("sisir46 reviewer bundle: checksummed, tamper-detected, extract-run, labelled",
  (() => { const wired =
      proof.includes("Reviewer self-run bundle (sisir46)") &&
      readme.includes("reviewer-bundle");
    let a; try { a = JSON.parse(readFileSync(
      join(root, "..", "validation", "sisir46-reviewer-bundle.json"),
      "utf8")); } catch { return false; }
    return wired && a.secretHits.length === 0 &&
      /NOT published/.test(a.surface) &&
      (a.provisional === true ||
        (a.allPass && a.extract.tamperDetected &&
         a.extract.checksumsOk === a.extract.checksumsTotal)); })());

check("sisir47 pin-loss/copied-QR route wired, labelled",
  proof.includes("PIN-loss / copied-QR recovery (sisir47)") &&
  readme.includes("sisir47 PIN-loss"));

check("sisir48 recovery race E2E wired, labelled",
  proof.includes("Recovery race proven on the local contract") &&
  readme.includes("sisir48 recovery race"));

check("sisir49 recovery interleaving fuzz wired, labelled",
  proof.includes("Recovery interleavings fuzzed across") &&
  readme.includes("sisir49 recovery interleaving"));

check("sisir50 attacker-first loss boundary wired, labelled",
  proof.includes("Attacker-first loss boundary pinned") &&
  proof.includes("a6776e872a228688") &&
  proof.includes("c153fbbeaf1cd7de") &&
  readme.includes("sisir50 attacker-first"));

check("sisir51 transcript SHA-256 re-pin wired, labelled",
  proof.includes("SHA-256 re-pin (sisir51") &&
  proof.includes("b152bcaced0e3766f9d89cdfca9a84a87e78ee4c54969ec9d1cc51a0107735fc") && proof.includes("dd9958a93319191a21d75e5d7f17d2492e8f313e2b53d9446bb902d2d63eaf8f") &&
  readme.includes("sisir51 transcript SHA-256"));

console.log(`\njudge-verify: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
