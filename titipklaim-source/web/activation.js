// Sender-funded recipient activation, sponsored-reserve edition (SISIR6).
// A walletless recipient's fresh G... does not exist until its reserve is
// covered. The old flow funded a one-claim "activation wallet" with
// 2.2 XLM: 1.15 to createAccount the recipient + 1.05 because the
// activation wallet itself had to keep a 1 XLM reserve while paying out.
// Sponsored reserves remove that double-reserve float:
//   send:  sender sponsors the activation wallet's reserve and funds it
//          1.3 XLM (beginSponsoring + createAccount + endSponsoring, one tx)
//   claim: activation sponsors the recipient's reserve and creates them
//          with 0.15 XLM fee headroom (recipient minimum balance = 0
//          while sponsored, num_sponsored = 2)
//   after: activation revokes the recipient sponsorship once the claimed
//          balance covers the reserve itself, then merges its leftover
//          (~1.15) into the recipient; the sender's sponsorship of the
//          deleted activation account is released by the merge.
// Upfront float per envelope: 2.2 -> 1.3 XLM (-41%). Nothing is burned:
// the recipient ends with claim + ~1.3 XLM activation money (1 XLM of it
// locked as their own reserve after the revoke). The activation seed
// rides PIN-encrypted in the claim link next to the claim secret (link
// alone still cannot claim or drain: both are behind the PIN, and whoever
// holds link+PIN could claim the escrow anyway).
// Legacy links (pre-SISIR6, activation funded 2.2 unsponsored) keep
// working: the claim page reads the activation account from Horizon and
// picks sponsored vs legacy by num_sponsored, never by guessing.
// Pure logic, browser+Node, unit-tested.
import { stroopsToXlm, xlmToStroopsExact, minBalanceStroops } from "./preflight.js";

export const ACTIVATION_FUND_STROOPS = 13_000_000n; // 1.3 XLM sender -> activation (sponsored)
export const ACTIVATION_RECIPIENT_STROOPS = 1_500_000n; // 0.15 XLM fee headroom, reserve sponsored
export const SPONSORED_RESERVE_STROOPS = 10_000_000n; // 2 entries x 0.5 base reserve
export const TOPUP_HEADROOM_STROOPS = 1_000_000n; // 0.1 XLM above shortfall
// Pre-SISIR6 links: activation funded 2.2 unsponsored, recipient created
// with 1.15, activation kept its own 1 XLM reserve while paying out.
export const LEGACY_ACTIVATION_FUND_STROOPS = 22_000_000n;
export const LEGACY_ACTIVATION_RECIPIENT_STROOPS = 11_500_000n;
export const LEGACY_ACTIVATION_RESERVE_STROOPS = 10_000_000n;

// Full sender cost upfront, and where the activation money ends up.
// Fees (classic ops + Soroban commit/reveal, ~0.01 XLM measured) are the
// only burn; they come out of the headroom, never the claim amount.
// Tiny claims need a bigger float so the sweep can always finish:
// after pay-excess the recipient must hold >= 1 XLM to revoke the
// sponsorship (merge while sponsoring fails op_is_sponsor, proven live
// SISIR6). fund >= 2.02 - amount guarantees that; >= 0.72 XLM claims
// use the flat 1.3.
export function activationFundStroops(amountStroops) {
  const need = 20_200_000n - BigInt(amountStroops);
  return need > ACTIVATION_FUND_STROOPS ? need : ACTIVATION_FUND_STROOPS;
}
export function planActivation(amountStroops) {
  const amount = BigInt(amountStroops);
  const fund = activationFundStroops(amount);
  return {
    amountXlm: stroopsToXlm(amount),
    activationStroops: fund,
    activationXlm: stroopsToXlm(fund),
    legacyActivationXlm: stroopsToXlm(LEGACY_ACTIVATION_FUND_STROOPS),
    floatSavedXlm: stroopsToXlm(LEGACY_ACTIVATION_FUND_STROOPS - fund),
    senderTotalStroops: amount + fund,
    senderTotalXlm: stroopsToXlm(amount + fund),
    recipientCreateXlm: stroopsToXlm(ACTIVATION_RECIPIENT_STROOPS),
    sponsoredReserveXlm: stroopsToXlm(SPONSORED_RESERVE_STROOPS),
    recipientLockedReserveXlm: "1",
  };
}

// Which activation flavour is this on-chain? Horizon account JSON in,
// verdict out. Sponsored = sender sponsored its reserve at fund time
// (num_sponsored >= 2 for the account entries). Anything else that exists
// is a legacy 2.2 wallet. Missing/malformed never reads as sponsored.
export function activationMode(account) {
  if (!account || typeof account !== "object") return "missing";
  const native = Array.isArray(account.balances)
    ? account.balances.find((b) => b?.asset_type === "native") : null;
  if (!native || xlmToStroopsExact(native.balance) === null) return "unknown";
  return (account.num_sponsored ?? 0) >= 2 ? "sponsored" : "legacy";
}

// Decision table for the claim page, from the SISIR2 preflight verdict.
// hasActivation: link carried an activation seed (v2 payload).
//   ready   -> proceed (activation leftover still sweeps after reveal)
//   missing -> activation createAccount, else friendbot (new wallet) /
//              blocked (own Freighter, named next action)
//   low     -> activation top-up, else blocked/friendbot as above
//   unknown -> never proceed, never spend activation money on a guess
export function activationAction(status, hasActivation) {
  if (status === "ready") return "proceed";
  if (status === "unknown") return "blocked-unknown";
  if (hasActivation) return status === "missing" ? "activate-create" : "activate-topup";
  return "no-activation";
}

// Top-up for a low destination: shortfall + headroom, capped at what the
// activation wallet can pay while keeping its own minimum balance
// (sponsored activation: minimum 0 before it sponsors anyone; legacy:
// 1 XLM reserve). Returns null when the cap cannot cover the shortfall
// (fail named, never partial-doom).
export function topupStroops(preflight, activationBalanceStroops = ACTIVATION_FUND_STROOPS,
    activationMinStroops = 0n) {
  const needed = preflight?.neededStroops, balance = preflight?.balanceStroops;
  if (typeof needed !== "bigint" || typeof balance !== "bigint") return null;
  const shortfall = needed - balance;
  if (shortfall <= 0n) return 0n;
  const cap = BigInt(activationBalanceStroops) - BigInt(activationMinStroops);
  const want = shortfall + TOPUP_HEADROOM_STROOPS;
  if (cap < shortfall) return null;
  return want < cap ? want : cap;
}

// Sweep plan after reveal (or reclaim): ordered classic ops the
// activation wallet runs into the destination. Sponsored recipient:
// pay-excess first when their balance is below their own reserve
// (activationFundStroops sizing guarantees the excess lifts them over
// it), then revoke, then merge — merge while still sponsoring fails
// op_is_sponsor and revoke below reserve fails op_low_reserve, both
// proven live on testnet (SISIR6 experiment). Activation sponsoring
// somebody else (recipient created but claim never revealed): blocked,
// named — reclaim waits until that wallet claims or tops up. Legacy
// activation / expiry reclaim before recipient creation: merge only.
export function sweepPlan(activationAccount, destinationAccount) {
  const sponsoring = activationAccount?.num_sponsoring ?? 0;
  const destSponsoredN = destinationAccount?.num_sponsored ?? 0;
  const destSponsored = destSponsoredN >= 2;
  const bal = xlmToStroopsExact(
    destinationAccount?.balances?.find((b) => b?.asset_type === "native")?.balance);
  const ownReserve = SPONSORED_RESERVE_STROOPS
    + BigInt(destinationAccount?.subentry_count ?? 0) * 5_000_000n;
  // Stablecoin claim (SISIR7): activation sponsors account (2) +
  // trustline (1). Revoking in the wrong order traps the float:
  // pay-excess first (activation can only pay down to its own minimum
  // while sponsoring), revoke the trustline, pay-excess again once its
  // minimum drops, then revoke the account and merge. Proven live on
  // claim #16 with a 2.6 XLM float; recipient ends sponsored=0.
  if (sponsoring >= 3 && destSponsoredN >= 3) {
    if (bal !== null && bal >= ownReserve)
      return ["revoke-trustline", "revoke", "merge"];
    return ["pay-excess", "revoke-trustline", "pay-excess", "revoke", "merge"];
  }
  // Partial-sweep retry: account already revoked, trustline still
  // sponsored by the activation wallet.
  if (sponsoring === 1 && destSponsoredN === 1) {
    if (bal !== null && bal >= ownReserve) return ["revoke-trustline", "merge"];
    return ["pay-excess", "revoke-trustline", "merge"];
  }
  if (sponsoring > destSponsoredN) return ["blocked-sponsoring"];
  if (sponsoring >= 2 && destSponsored) {
    if (bal !== null && bal >= ownReserve) return ["revoke", "merge"];
    return ["pay-excess", "revoke", "merge"];
  }
  return ["merge"];
}

export { minBalanceStroops };

// --- Link payload v2: claim secret (16B) + activation seed (32B) --------
// v1 payloads (secret only, batch vouchers + old links) still unpack with
// activationSeedHex=null and keep the friendbot/preflight-block behaviour.
const HEX = /^[0-9a-f]+$/;
export function packPayload(secretHex, activationSeedHex = null) {
  if (!HEX.test(secretHex ?? "") || secretHex.length !== 32)
    throw new Error("claim secret must be 16 bytes hex");
  if (activationSeedHex === null) return secretHex;
  if (!HEX.test(activationSeedHex) || activationSeedHex.length !== 64)
    throw new Error("activation seed must be 32 bytes hex");
  return secretHex + activationSeedHex;
}
export function unpackPayload(payloadHex) {
  if (!HEX.test(payloadHex ?? "")) throw new Error("claim payload is malformed");
  if (payloadHex.length === 32)
    return { secretHex: payloadHex, activationSeedHex: null };
  if (payloadHex.length === 96)
    return { secretHex: payloadHex.slice(0, 32), activationSeedHex: payloadHex.slice(32) };
  throw new Error("claim payload is malformed");
}
export { stroopsToXlm, xlmToStroopsExact };

// --- Stranded-activation rescue (SISIR9) --------------------------------
// Trap named since SISIR6: the recipient wallet was created (activation
// sponsors its account, +trustline for stablecoin) but the claim was
// never revealed — recipient abandoned the page, lost the tab, or the
// envelope expired unclaimed. sweepPlan to the SENDER then reads
// blocked-sponsoring forever: merge while sponsoring fails op_is_sponsor
// and revoke below the recipient reserve fails op_low_reserve, so the
// whole float (1.15 of 1.3 XLM, ~2.45 of 2.6) was stranded.
// Rescue: lift the recipient to their OWN reserve + 0.05 fee buffer
// (so a still-open claim stays claimable — preflight needs reserve +
// buffer), revoke the sponsorship(s), merge the rest back to the sender.
// Two shapes need care, both from the activation wallet's own minimum
// balance while sponsoring:
//  - stablecoin (sponsoring 3): pay-excess down to the 1.5 minimum,
//    revoke the trustline (minimum drops to 1.0), pay the rest of the
//    shortfall, revoke the account, merge. Net back ~1.05 of 2.6,
//    recipient keeps 1.55. No sender money needed.
//  - XLM (sponsoring 2): activation holds ~1.15 with a 1.0 minimum, so
//    it can only pay 0.15 toward the recipient's 0.90 shortfall — a
//    genuine deadlock. The sender temporarily tops the activation
//    wallet up (~0.75), it pays the recipient to 1.05, revokes, and
//    merges ~1.0 back: net recovery ~0.25 of 1.3, recipient keeps 1.05.
//    The top-up is named in the preview before any PIN is asked.
// Pure simulation over Horizon account JSON; every step is re-read from
// chain state at execution time in stellar.js. Blocked shapes are named,
// never guessed: malformed accounts, unknown sponsoring shape, or a
// float so drained that recipient reserve eats all of it.
export const RESCUE_FEE_BUFFER_STROOPS = 500_000n; // 0.05, = preflight buffer
const RESCUE_MARGIN_STROOPS = 10_000n; // 0.001 fee/min-balance cushion
const nativeStroops = (acct) => xlmToStroopsExact(
  acct?.balances?.find((b) => b?.asset_type === "native")?.balance);
const countOf = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

export function rescuePlan(actAcct, recipAcct, { assetNative = true } = {}) {
  const blocked = (reason) => ({ status: "blocked", reason, steps: [] });
  const actBal0 = nativeStroops(actAcct);
  const sponsoring = countOf(actAcct?.num_sponsoring);
  if (actBal0 === null || sponsoring === null)
    return blocked("Activation account could not be read from Horizon; nothing was moved.");
  if (sponsoring === 0)
    return { status: "merge-only", steps: [{ op: "merge-sender" }],
      senderTopupStroops: 0n, senderTopupXlm: "0",
      netRecoverableStroops: actBal0, netRecoverableXlm: stroopsToXlm(actBal0),
      recipientKeepsStroops: null, recipientKeepsXlm: null };
  const shape = sponsoring >= 3 ? "account+trustline"
    : sponsoring === 2 ? "account" : "trustline";
  if (sponsoring > 3 || (shape === "trustline" && assetNative)
      || (shape !== "account" && assetNative))
    return blocked(`Activation sponsors ${sponsoring} entries, which does not match this claim's asset; rescue stopped before moving anything.`);
  const recipBal0 = nativeStroops(recipAcct);
  const recipSub = countOf(recipAcct?.subentry_count);
  const recipSponsoring = countOf(recipAcct?.num_sponsoring);
  const recipSponsored = countOf(recipAcct?.num_sponsored);
  if (recipBal0 === null || recipSub === null || recipSponsoring === null
      || recipSponsored === null)
    return blocked("The sponsored recipient wallet could not be read from Horizon; nothing was moved.");
  if (recipSponsored < sponsoring)
    return blocked("Recipient sponsorship on-chain does not match the activation wallet; rescue stopped before moving anything.");
  const ownReserve = BigInt(2 + recipSub + recipSponsoring) * 5_000_000n;
  const target = ownReserve + RESCUE_FEE_BUFFER_STROOPS;
  // Everything above the recipient target is recoverable in theory; if
  // the float was drained below that, say so instead of burning fees.
  if (actBal0 + recipBal0 - target <= RESCUE_MARGIN_STROOPS * 2n)
    return blocked(`Activation float is too drained to rescue: recipient reserve + fees (${stroopsToXlm(target)} XLM) eats the ${stroopsToXlm(actBal0 + recipBal0)} XLM left across both wallets.`);
  let actBal = actBal0, recipBal = recipBal0, topup = 0n;
  let sponsorAccount = shape !== "trustline";
  let sponsorTrustline = shape !== "account";
  const actSponsored = countOf(actAcct?.num_sponsored) ?? 0;
  const actSub = countOf(actAcct?.subentry_count) ?? 0;
  const actMin = () => BigInt(Math.max(0, 2 + actSub
    + (sponsorAccount ? 2 : 0) + (sponsorTrustline ? 1 : 0) - actSponsored))
    * 5_000_000n;
  const steps = [];
  for (let guard = 0; guard < 10; guard++) {
    if (!sponsorAccount && !sponsorTrustline) break;
    const shortfall = target - recipBal;
    if (shortfall <= 0n) {
      if (sponsorTrustline) { steps.push({ op: "revoke-trustline" }); sponsorTrustline = false; }
      if (sponsorAccount) { steps.push({ op: "revoke-account" }); sponsorAccount = false; }
      break;
    }
    const payable = actBal - actMin() - RESCUE_MARGIN_STROOPS;
    // Account-only deadlock: top up first so one payment finishes it.
    if (!sponsorTrustline && payable < shortfall) {
      const amount = shortfall - payable + RESCUE_MARGIN_STROOPS;
      steps.push({ op: "sender-topup", amountStroops: amount });
      topup += amount; actBal += amount; continue;
    }
    if (payable > 0n) {
      const amount = payable < shortfall ? payable : shortfall;
      steps.push({ op: "pay-recipient", amountStroops: amount });
      actBal -= amount; recipBal += amount; continue;
    }
    if (sponsorTrustline) {
      // Revoking the trustline drops the activation minimum by 0.5,
      // unlocking the rest of the shortfall (stablecoin shape).
      const recipMinAfter = BigInt(Math.max(0, 2 + recipSub + recipSponsoring
        - (recipSponsored - 1))) * 5_000_000n;
      if (recipBal < recipMinAfter)
        return blocked("Recipient balance is below even the post-trustline-revoke reserve; rescue stopped before moving anything.");
      steps.push({ op: "revoke-trustline" }); sponsorTrustline = false; continue;
    }
    return blocked("Rescue simulation could not unlock the sponsorship; nothing was moved.");
  }
  if (sponsorAccount || sponsorTrustline)
    return blocked("Rescue simulation did not finish; nothing was moved.");
  steps.push({ op: "merge-sender" });
  const net = actBal - topup;
  if (net <= 0n)
    return blocked("Nothing net-recoverable after the recipient reserve; nothing was moved.");
  return { status: "rescue", shape, steps,
    senderTopupStroops: topup, senderTopupXlm: stroopsToXlm(topup),
    netRecoverableStroops: net, netRecoverableXlm: stroopsToXlm(net),
    recipientKeepsStroops: recipBal, recipientKeepsXlm: stroopsToXlm(recipBal),
    recipientTargetXlm: stroopsToXlm(target) };
}

// Which wallet did this activation wallet sponsor? The sender page never
// learns the recipient address (created on the recipient's device), but
// Horizon operations for the activation account name it: the
// begin_sponsoring_future_reserves it sourced, or the create_account it
// funded. The sender sponsoring the ACTIVATION wallet is a different op
// (source = sender) and never matches. Two distinct recipients = not a
// one-claim activation wallet: return null, caller blocks named.
export function sponsoredRecipientFromOps(ops, activationAddress) {
  if (!Array.isArray(ops) || !activationAddress) return null;
  const found = new Set();
  for (const op of ops) {
    if (op?.type === "begin_sponsoring_future_reserves"
        && op.source_account === activationAddress
        && op.sponsored_id && op.sponsored_id !== activationAddress)
      found.add(op.sponsored_id);
    if (op?.type === "create_account" && op.funder === activationAddress
        && op.account && op.account !== activationAddress)
      found.add(op.account);
  }
  return found.size === 1 ? [...found][0] : null;
}
