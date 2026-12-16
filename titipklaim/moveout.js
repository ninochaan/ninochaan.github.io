// Post-claim move-out (SISIR10): the recipient cliff. A walletless
// recipient claims into a fresh in-page wallet, then used to be stuck:
// balance + secret on screen, no way to spend from this page, and a
// refresh after claiming never restored the backup panel (secret lives
// in sessionStorage, claim reads already-claimed). Move-out lets them
// send some, or everything-and-close: stablecoin payment + trustline
// removal + accountMerge recovers even the reserve XLM that normally
// stays locked; XLM close to a brand-new address is createAccount +
// merge in one tx. Every shape is previewed from Horizon state before
// anything is signed; blocked shapes are named, nothing moves.
// Pure logic, browser+Node, unit-tested. No secret passes through here.
import { stroopsToXlm, xlmToStroopsExact, minBalanceStroops } from "./preflight.js";
import { assetBalanceStroops, trustlineStatus } from "./asset.js";

export const MOVEOUT_FEE_PER_OP_STROOPS = 100n; // BASE_FEE, as submitClassic sets it
export const MOVEOUT_FEE_MARGIN_STROOPS = 10_000n; // legacy export, solvency cushion
const ADDR = /^G[A-Z2-7]{55}$/;
export const isAddressFormat = (a) => ADDR.test(String(a ?? "").trim());

const countOf = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

// account/destinationAccount: Horizon JSON or null (404 = not created).
// amountStroops: null = all spendable (partial) / all (close).
export function moveOutPlan({ account, asset, destination,
    destinationAccount, amountStroops = null, closeWallet = false }) {
  const blocked = (reason) => ({ status: "blocked", reason, steps: [],
    assetCode: asset?.code ?? null, closeWallet });
  const dest = String(destination ?? "").trim();
  if (!asset?.code) return blocked("Claim asset is unknown; move-out stopped before moving anything.");
  if (!isAddressFormat(dest))
    return blocked("Destination is not a Stellar address (G…, 56 characters). Check it and try again — nothing was moved.");
  const nativeBal = xlmToStroopsExact(
    account?.balances?.find((b) => b?.asset_type === "native")?.balance);
  const sub = countOf(account?.subentry_count);
  const sponsoring = countOf(account?.num_sponsoring);
  if (nativeBal === null || sub === null || sponsoring === null)
    return blocked("Your wallet could not be read from Horizon; nothing was moved.");
  if (account.account_id && dest === account.account_id)
    return blocked("Destination is this same wallet. Paste the other wallet's address — nothing was moved.");
  const destExists = destinationAccount !== null && destinationAccount !== undefined;
  if (destExists && !Array.isArray(destinationAccount.balances))
    return blocked("Destination account could not be read from Horizon; nothing was moved.");
  const min = minBalanceStroops(account);
  const amount = amountStroops === null ? null : BigInt(amountStroops);
  if (amount !== null && amount <= 0n)
    return blocked("Amount must be above zero — nothing was moved.");
  const base = { status: "ready", assetCode: asset.code, destination: dest,
    destinationStatus: destExists ? "exists" : "missing", closeWallet,
    balanceXlm: stroopsToXlm(nativeBal), minXlm: stroopsToXlm(min) };

  if (!asset.native) {
    const assetBal = assetBalanceStroops(account, asset);
    if (assetBal === null)
      return blocked(`This wallet has no ${asset.code} balance line; nothing was moved.`);
    if (!destExists)
      return blocked(`Destination wallet does not exist yet, so ${asset.code} cannot land there (it needs an account + ${asset.code} trustline first). Send XLM to create it, or use an existing wallet — nothing was moved.`);
    if (trustlineStatus(destinationAccount, asset) !== "has-trustline")
      return blocked(`Destination wallet has no ${asset.code} trustline, so the payment would bounce. Ask them to add the trustline, or pick another wallet — nothing was moved.`);
    if (nativeBal < min + MOVEOUT_FEE_MARGIN_STROOPS)
      return blocked(`Wallet XLM (${stroopsToXlm(nativeBal)}) is below its reserve + fee margin; top up a little XLM first — nothing was moved.`);
    const send = amount ?? assetBal;
    if (send > assetBal)
      return blocked(`Amount is above the ${asset.code} balance (${stroopsToXlm(assetBal)}); nothing was moved.`);
    if (!closeWallet) {
      if (send <= 0n) return blocked(`No ${asset.code} left to send; nothing was moved.`);
      return { ...base, steps: [{ op: "payment", amountStroops: send }],
        sendStroops: send, sendAmount: stroopsToXlm(send),
        keepsXlm: stroopsToXlm(nativeBal), keepsAsset: stroopsToXlm(assetBal - send),
        mergeXlm: null };
    }
    // Close: trustline must end empty, and no other subentry may block
    // the merge (other trustlines/offers/signers are named, not guessed).
    if (send !== assetBal)
      return blocked(`Closing the wallet must send the full ${asset.code} balance (${stroopsToXlm(assetBal)}) so the trustline can be removed; clear the amount or send it all — nothing was moved.`);
    if (sub > 1 || sponsoring > 0)
      return blocked(`Wallet still has ${sub} subentries / sponsors ${sponsoring} entries, so it cannot close yet. Remove other trustlines first — nothing was moved.`);
    const steps = [];
    if (assetBal > 0n) steps.push({ op: "payment", amountStroops: assetBal });
    steps.push({ op: "remove-trustline" }, { op: "merge" });
    // Exact-fee preview (panel sol): merge lands balance - ops*BASE_FEE,
    // observed live 2.59991 -> 2.59988 (3 ops). No padded margin.
    const fee = BigInt(steps.length) * MOVEOUT_FEE_PER_OP_STROOPS;
    return { ...base, steps, sendStroops: assetBal,
      sendAmount: stroopsToXlm(assetBal), keepsXlm: "0", keepsAsset: "0",
      feeStroops: fee, mergeStroops: nativeBal - fee,
      mergeXlm: stroopsToXlm(nativeBal - fee) };
  }

  // Native XLM.
  const spendable = nativeBal - min - MOVEOUT_FEE_PER_OP_STROOPS;
  if (!closeWallet) {
    const send = amount ?? spendable;
    if (send <= 0n || spendable <= 0n)
      return blocked(`Nothing spendable above the ${stroopsToXlm(min)} XLM reserve yet; the reserve itself only moves by closing the wallet — nothing was moved.`);
    if (send > spendable)
      return blocked(`Amount is above spendable (${stroopsToXlm(spendable)} XLM above the ${stroopsToXlm(min)} reserve). Clear the amount to send all spendable, or close the wallet to also recover the reserve — nothing was moved.`);
    if (!destExists && send < 10_000_000n)
      return blocked("Destination wallet does not exist yet; creating it needs at least 1 XLM. Send 1 XLM or more, or use an existing wallet — nothing was moved.");
    return { ...base,
      steps: [{ op: destExists ? "payment" : "create-account", amountStroops: send }],
      sendStroops: send, sendAmount: stroopsToXlm(send),
      keepsXlm: stroopsToXlm(nativeBal - send), keepsAsset: null, mergeXlm: null };
  }
  if (sub > 0 || sponsoring > 0)
    return blocked(`Wallet still has ${sub} subentries (trustlines/offers) / sponsors ${sponsoring} entries, so it cannot close yet. Move the stablecoin out first (that removes its trustline) — nothing was moved.`);
  if (amount !== null && amount !== nativeBal)
    return blocked("Closing sends everything by merge, reserve included; clear the amount field — nothing was moved.");
  // Missing destination: create it with the spendable part, then merge
  // the reserve remainder into it, same tx. Existing: merge only.
  const steps = destExists ? [{ op: "merge" }]
    : [{ op: "create-account", amountStroops: spendable }, { op: "merge" }];
  if (!destExists && spendable < 10_000_000n)
    return blocked("Destination wallet does not exist yet and this wallet cannot spare the 1 XLM to create it before closing. Use an existing wallet — nothing was moved.");
  const fee = BigInt(steps.length) * MOVEOUT_FEE_PER_OP_STROOPS;
  return { ...base, steps, sendStroops: nativeBal - fee,
    sendAmount: stroopsToXlm(nativeBal - fee),
    keepsXlm: "0", keepsAsset: null, feeStroops: fee,
    mergeXlm: stroopsToXlm(nativeBal - fee) };
}

// Backup guard: warn on leaving while the only key is unconfirmed and
// money still sits in the in-page wallet. Moving everything out (or
// confirming the backup) disarms it. Freighter claims hold no secret.
export function backupGuard({ hasSecret = false, backupConfirmed = false,
    movedOut = false } = {}) {
  return { warnOnLeave: !!hasSecret && !backupConfirmed && !movedOut };
}

// Refresh-after-claim restore: claim already claimed + this tab still
// holds the wallet secret -> restore done/backup/move-out panel instead
// of the dead "already claimed" wall. Anything else: no restore.
export function restoreDecision(claimStatus, saved) {
  if (claimStatus !== "claimed") return { restore: false };
  if (!saved?.secret || !isAddressFormat(saved?.address)) return { restore: false };
  return { restore: true, address: saved.address };
}
