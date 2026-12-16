// Stellar testnet wiring for TitipKlaim (Soroban escrow).
// SDK + Freighter API are vendored pinned builds (web/vendor/, see NOTICE)
// loaded on first use; the local demo flow never depends on them, and the
// testnet flow has no CDN dependency. No secret key is ever sent anywhere:
// local-wallet signing happens in this page, Freighter signing in the
// extension. Testnet only — no real funds.
import { classifyDestination, xlmToStroopsExact } from "./preflight.js";
import { ASSETS, assetByCode, trustlineStatus } from "./asset.js";
import { offsetFromDateHeader, correctedNowSec, applyTimebounds }
  from "./clock.js";
import { classicSubmitDecision, reconcileDecision, rpcSendDecision,
  MAX_REBUILDS, GRACE_POLLS, sequenceExhausted, feeForRebuild,
  submitError } from "./submitguard.js";
export const CONTRACT_ID = "CBI7TP7FHFL4T6SLJF5QWOAWNFRXVEA2XO535NKXMTVQMM4SHWFOZTW4"; // v3 escrow with sender cancel (SISIR21)
export const LEGACY_CONTRACT_ID = "CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU"; // v2: pre-cancel links/rows/manifests
export const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export { ASSETS, assetByCode };
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const EXPLORER_TX = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
// Funded testnet account used only as the simulation source for read calls.
const SIM_SOURCE = "GC6N44DBOJGYVE6KLYZHHEQBMGA7HZ5FK6APG3THJFOSKEP4B4K2WCVN";

// @stellar/stellar-sdk 17.5.0 UMD bundle (vendor/, see NOTICE). The older
// 13.3.0 bundle died on current testnet XDR ("Bad union switch: 4") when
// parsing the create transaction; 17.5.0 matches the live protocol.
const SDK_URL = new URL("./vendor/stellar-sdk.min.js", import.meta.url).href;
const FREIGHTER_URL = new URL("./vendor/freighter-api.mjs", import.meta.url).href;

// Sisir56: a stalled (not 404) vendor script or Horizon fetch used to
// hang forever — onload/onerror never fire, retry() only acts after a
// rejection. Every network wait is now bounded: SDK load 25s/attempt
// (838,978B on slow mobile), reads 15s, classic-submit POST 30s (its
// timeout lands in the existing ambiguous -> reconcile-by-hash path,
// never a blind rebuild). Timeout errors say "timeout" so retry()'s
// regex catches them.
export const SDK_LOAD_TIMEOUT_MS = 25_000;
export const FETCH_TIMEOUT_MS = 15_000;
export const SUBMIT_TIMEOUT_MS = 30_000;
export async function fetchWithTimeout(url, opts = {}, ms = FETCH_TIMEOUT_MS,
    fetchImpl = fetch) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetchImpl(url, { ...opts, signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted)
      throw new Error(`fetch timeout after ${ms}ms (network stall)`);
    throw e;
  } finally { clearTimeout(timer); }
}

// SISIR57: device-clock skew vs ledger time (web/clock.js). Offset
// captured free from any Horizon response's Date header; the Soroban
// path (no Horizon fetch before build) probes Horizon root once,
// bounded, failure = offset 0 (pre-sisir57 behaviour, no regression).
let clockOffsetMs = 0, clockProbed = false;
export const currentClockOffsetMs = () => clockOffsetMs;
function captureClockOffset(res) {
  const off = offsetFromDateHeader(
    res?.headers?.get?.("date"), Date.now());
  if (off) { clockOffsetMs = off; clockProbed = true; }
  return clockOffsetMs;
}
async function ensureClockOffset(fetchImpl = fetch, horizon = HORIZON_URL) {
  if (clockProbed) return clockOffsetMs;
  clockProbed = true; // one probe per session, success or not
  try {
    captureClockOffset(await fetchWithTimeout(
      `${horizon}/`, {}, FETCH_TIMEOUT_MS, fetchImpl));
  } catch { /* offset stays 0 */ }
  return clockOffsetMs;
}

let sdkPromise = null;
export function loadSdk() {
  sdkPromise ??= (async () => {
    // Validation harness (Node) pre-loads the same vendored bundle.
    if (globalThis.StellarSdk?.rpc) return globalThis.StellarSdk;
    for (let attempt = 0; ; attempt++) {
      try {
        if (!globalThis.StellarSdk) {
          await new Promise((resolve, reject) => {
            const s = document.createElement("script");
            s.src = attempt ? `${SDK_URL}?retry=${attempt}` : SDK_URL;
            const timer = setTimeout(() => {
              s.remove();
              reject(new Error(
                `SDK script load timeout after ${SDK_LOAD_TIMEOUT_MS}ms`));
            }, SDK_LOAD_TIMEOUT_MS);
            s.onload = () => { clearTimeout(timer); resolve(); };
            s.onerror = () => { clearTimeout(timer); s.remove();
              reject(new Error("SDK script failed to load")); };
            document.head.append(s);
          });
        }
        if (!globalThis.StellarSdk?.rpc) throw new Error("SDK bundle did not initialise");
        return globalThis.StellarSdk;
      } catch (e) {
        if (attempt >= 2) {
          sdkPromise = null;
          throw new Error("Could not load the bundled Stellar SDK. Demo mode still works offline.");
        }
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  })();
  return sdkPromise;
}
async function server() {
  const sdk = await loadSdk();
  return { sdk, rpc: new sdk.rpc.Server(RPC_URL, { timeout: 60000 }) };
}
// Public RPC + mobile networks drop requests; retry idempotent reads and
// simulations (never a signed send) a few times before surfacing an error.
async function retry(fn, label) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (attempt >= 3 || !/timeout|fetch|network|ECONN|socket/i.test(e.message ?? "")) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}
export async function latestLedger() {
  const { rpc } = await server();
  return (await retry(() => rpc.getLatestLedger())).sequence;
}
export async function xlmBalance(address) {
  const r = await retry(() => fetchWithTimeout(`${HORIZON_URL}/accounts/${address}`));
  if (r.status === 404) return null; // account not created yet
  if (!r.ok) throw new Error(`Horizon error ${r.status}`);
  const j = await r.json();
  return j.balances.find((b) => b.asset_type === "native")?.balance ?? "0";
}
// Destination preflight (web/preflight.js): a fresh G... does not exist
// until it holds the base reserve. Check BEFORE commit so an unfunded or
// near-empty destination is blocked with a named next action instead of
// burning fees on a doomed claim. 404 = missing; other Horizon errors
// throw (network), they never read as "ready".
export async function destinationPreflight(address) {
  const r = await retry(() => fetchWithTimeout(`${HORIZON_URL}/accounts/${address}`));
  if (r.status === 404) return classifyDestination(null);
  if (!r.ok) throw new Error(`Horizon error ${r.status}`);
  return classifyDestination(await r.json());
}
export async function friendbotFund(address) {
  const r = await retry(() => fetchWithTimeout(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`));
  if (!r.ok && (await xlmBalance(address)) === null)
    throw new Error("Friendbot could not fund the new wallet. Try again in a minute.");
}

// --- Wallets: { kind, address, secret?, sign(xdr) -> signedXdr } -----------
export async function freighterWallet() {
  let api;
  try { const m = await import(FREIGHTER_URL); api = m.default ?? m.freighterApi ?? m; }
  catch { throw new Error("Freighter API failed to load."); }
  const conn = await api.isConnected().catch(() => null);
  if (!conn?.isConnected)
    throw new Error("Freighter extension not found. Install Freighter, or use a testnet wallet created in this page.");
  const access = await api.requestAccess();
  const address = access?.address ?? access;
  if (!address || access?.error) throw new Error(access?.error?.message || "Freighter access was declined.");
  const { sdk } = await server();
  return {
    kind: "freighter", address,
    async sign(xdr) {
      const res = await api.signTransaction(xdr, {
        networkPassphrase: sdk.Networks.TESTNET, address,
      });
      const signed = res?.signedTxXdr ?? res;
      if (!signed || res?.error) throw new Error(res?.error?.message || "Freighter signing was declined.");
      return signed;
    },
  };
}
// In-page testnet wallet: for phones without an extension and for the
// recipient's fresh wallet. Secret lives in sessionStorage only (tab-scoped)
// and is shown once for backup. Testnet only — never put real funds on it.
const seedHexOf = (kp) =>
  [...kp.rawSecretKey()].map((b) => b.toString(16).padStart(2, "0")).join("");
function walletFromKeypair(sdk, kp) {
  return {
    kind: "local", address: kp.publicKey(), secret: kp.secret(), seedHex: seedHexOf(kp),
    async sign(xdr) {
      const tx = sdk.TransactionBuilder.fromXDR(xdr, sdk.Networks.TESTNET);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}
export async function localWallet(secret) {
  const { sdk } = await server();
  return walletFromKeypair(sdk, secret ? sdk.Keypair.fromSecret(secret) : sdk.Keypair.random());
}
// Activation wallet from the seed carried PIN-encrypted in the claim link.
export async function localWalletFromSeed(seedHex) {
  const { sdk } = await server();
  const seed = Uint8Array.from(seedHex.match(/../g), (h) => parseInt(h, 16));
  return walletFromKeypair(sdk, sdk.Keypair.fromRawEd25519Seed(seed));
}

// --- Classic ops: sponsored-reserve activation (web/activation.js) ------
// beginSponsoring/createAccount/endSponsoring + revoke + accountMerge via
// Horizon. This is what removes friendbot from the recipient path AND the
// double-reserve float: sender sponsors activation, activation sponsors
// recipient, leftover merges into the recipient after the reveal.
import { ACTIVATION_FUND_STROOPS, ACTIVATION_RECIPIENT_STROOPS,
  LEGACY_ACTIVATION_RECIPIENT_STROOPS, activationMode, sweepPlan,
  rescuePlan, sponsoredRecipientFromOps,
  minBalanceStroops, topupStroops } from "./activation.js";
export async function accountJson(address, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const horizon = deps.horizonUrl ?? HORIZON_URL;
  const r = await retry(() => fetchWithTimeout(`${horizon}/accounts/${address}`, {}, FETCH_TIMEOUT_MS, fetchImpl));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Horizon error ${r.status}`);
  return r.json();
}
// Classic submit with the SISIR38 submit guard (web/submitguard.js):
// tx_bad_seq / expired timebounds rebuild bounded (the tx provably
// never landed; a Freighter wallet re-prompts, a local wallet
// re-signs silently). An ambiguous POST (timeout/5xx/socket drop
// after the network may have applied it) NEVER blind-rebuilds: the
// hash was computed before sending, so reconcile by hash first and
// only rebuild when chain reads prove the tx did not land.
// deps is the local-mock replay seam (validation/sisir38-*): fetch,
// horizon base, sleep, poll budget and clock are injectable; the
// shipped defaults are the real testnet Horizon values.
export async function submitClassic(wallet, buildOps, extraSigners = [], deps = {}) {
  const { sdk } = await server();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const horizon = deps.horizonUrl ?? HORIZON_URL;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pollAttempts = Math.max(deps.pollAttempts ?? 12, GRACE_POLLS + 1); // grace window must be completable (sisir39)
  const pollMs = deps.pollMs ?? 1500;
  const nowSec = deps.nowSec ?? (() => correctedNowSec(clockOffsetMs));
  let rebuilds = 0;
  for (;;) {
    const acctRes = await retry(() => fetchWithTimeout(`${horizon}/accounts/${wallet.address}`, {}, FETCH_TIMEOUT_MS, fetchImpl));
    if (acctRes.status === 404)
      throw new Error("Wallet account not found on testnet yet — fund it first.");
    if (!acctRes.ok) throw new Error(`Horizon error ${acctRes.status}`);
    captureClockOffset(acctRes); // before build: bounds use ledger time
    const acct = await acctRes.json();
    if (sequenceExhausted(acct.sequence))
      throw submitError("sequence-exhausted",
        "Wallet sequence is at the int64 maximum — this account can never submit again; use a fresh wallet. Nothing was sent.");
    const source = new sdk.Account(wallet.address, acct.sequence);
    const txb = new sdk.TransactionBuilder(source, {
      fee: feeForRebuild(sdk.BASE_FEE, rebuilds),
      networkPassphrase: sdk.Networks.TESTNET,
    });
    for (const op of [].concat(buildOps(sdk))) txb.addOperation(op);
    const built = applyTimebounds(txb, clockOffsetMs).build();
    let signedXdr = await wallet.sign(built.toXDR());
    // Sponsored-reserve txs need the sponsored account's signature too
    // (endSponsoringFutureReserves source). Local co-signers sign after
    // the main wallet (Freighter first, so its prompt shows the full tx).
    for (const extra of extraSigners) signedXdr = await extra.sign(signedXdr);
    const signed = sdk.TransactionBuilder.fromXDR(signedXdr, sdk.Networks.TESTNET);
    const hash = [...signed.hash()].map((b) => b.toString(16).padStart(2, "0")).join(""); // SDK17 hash() is Uint8Array: toString("hex") would comma-join (sisir38 replay caught it)
    const txSeq = BigInt(acct.sequence) + 1n;
    const maxTimeSec = Number(signed.timeBounds?.maxTime ?? 0) || null;
    let decision, j = {};
    try {
      const r = await fetchWithTimeout(`${horizon}/transactions`, {
        method: "POST", body: new URLSearchParams({ tx: signedXdr }) },
        SUBMIT_TIMEOUT_MS, fetchImpl);
      j = await r.json().catch(() => ({}));
      decision = classicSubmitDecision({ httpStatus: r.status,
        resultCodes: j?.extras?.result_codes ?? null });
      if (decision === "landed") return { hash: j.hash ?? hash, ledger: j.ledger, rebuilds };
      if (decision === "rejected")
        throw new Error(`Activation transaction rejected: ${j?.extras?.result_codes?.operations?.join(",") || j?.extras?.result_codes?.transaction || j?.title || r.status}`);
    } catch (e) {
      if (/^Activation transaction rejected/.test(e.message)) throw e;
      decision = "ambiguous"; // response lost; tx may have landed
    }
    if (decision === "rebuild" || decision === "rebuild-fee") {
      if (++rebuilds > MAX_REBUILDS)
        throw submitError("submit-exhausted",
          `Submit kept not landing (${hash}); stopped after ${MAX_REBUILDS} rebuilds — every attempt provably did not land, nothing was double-submitted, retry the step.`, hash);
      continue;
    }
    // Ambiguous: reconcile by hash before any rebuild.
    let verdict = "wait";
    for (let poll = 0; poll < pollAttempts && verdict === "wait"; poll++) {
      if (poll) await sleep(pollMs);
      let txFound = false, txSuccessful = false, ledger = null;
      try {
        const tr = await fetchWithTimeout(`${horizon}/transactions/${hash}`, {}, FETCH_TIMEOUT_MS, fetchImpl);
        if (tr.ok) {
          const tj = await tr.json().catch(() => ({}));
          txFound = true; txSuccessful = tj.successful !== false;
          ledger = tj.ledger ?? null;
        }
      } catch { /* read failed too; keep waiting within budget */ }
      if (txFound && txSuccessful)
        return { hash, ledger, rebuilds, reconciled: true };
      let accountSeq = acct.sequence, competingTxFound = false;
      if (!txFound) {
        const fresh = await accountJson(wallet.address, deps).catch(() => null);
        if (fresh?.sequence != null) accountSeq = fresh.sequence;
        if (BigInt(accountSeq) >= txSeq) {
          // Sequence slot consumed but hash unseen: identify WHOSE
          // tx consumed it from the source account's tx list
          // (sisir39). Ours = landed despite hash-index lag;
          // a different hash at our sequence = competing tx proven;
          // neither visible = index lag, keep waiting.
          try {
            const lr = await fetchWithTimeout(
              `${horizon}/accounts/${wallet.address}/transactions?order=desc&limit=20}`,
              {}, FETCH_TIMEOUT_MS, fetchImpl);
            if (lr.ok) {
              const recs = (await lr.json().catch(() => ({})))
                ?._embedded?.records ?? [];
              const slot = recs.find((r) =>
                String(r.sequence) === String(txSeq));
              if (slot?.hash === hash) {
                if (slot.successful === false) txFound = true;
                else return { hash, ledger: slot.ledger ?? null,
                  rebuilds, reconciled: true };
              } else if (slot) competingTxFound = true;
            }
          } catch { /* list read failed; keep waiting */ }
        }
      }
      verdict = reconcileDecision({ txFound, txSuccessful, accountSeq,
        txSeq, nowSec: nowSec(), maxTimeSec, pollsWaited: poll,
        gracePolls: GRACE_POLLS, competingTxFound });
      if (verdict === "failed-onchain")
        throw submitError("failed-onchain",
          `Transaction landed but failed on-chain (${hash}); not retried automatically.`, hash);
    }
    if (verdict === "rebuild") {
      if (++rebuilds > MAX_REBUILDS)
        throw submitError("submit-exhausted",
          `Ambiguous submit kept not landing (${hash}); stopped after ${MAX_REBUILDS} rebuilds — each attempt was proven not landed before rebuilding, retry the step.`, hash);
      continue;
    }
    throw submitError("submit-unknown",
      `Submit outcome unknown after polling — transaction ${hash} may still land; check it before retrying this step. Nothing was resubmitted.`, hash);
  }
}
// Sender -> activation wallet (1.3 XLM, reserve sponsored by sender),
// before the escrow create. One tx, co-signed by the activation wallet.
export async function fundActivation(wallet, activationWallet, fundStroops = ACTIVATION_FUND_STROOPS, deps = {}) {
  // Idempotent step recovery (sisir39): a prior attempt may have
  // landed while its response was lost (submit-unknown). The
  // activation keypair is fresh per claim, so an existing sponsored
  // account at this address is that landed tx — return, never
  // re-create (op_already_exists dead-end) or double-fund.
  const existing = await accountJson(activationWallet.address, deps); // read error propagates: never guess existence
  if (existing) {
    if ((existing.num_sponsored ?? 0) >= 2)
      return { hash: null, alreadyFunded: true, rebuilds: 0 };
    throw submitError("activation-exists-unsponsored",
      "Activation wallet already exists without sponsorship — not re-funding it; check the claim state before retrying.");
  }
  return submitClassic(wallet, (sdk) => [
    sdk.Operation.beginSponsoringFutureReserves({ sponsoredId: activationWallet.address }),
    sdk.Operation.createAccount({
      destination: activationWallet.address,
      startingBalance: stroopsToXlm(fundStroops) }),
    sdk.Operation.endSponsoringFutureReserves({ source: activationWallet.address }),
  ], [activationWallet], deps);
}
// Activation wallet -> recipient. Sponsored activation (SISIR6) sponsors
// the recipient reserve and creates them with 0.15 XLM fee headroom
// (co-signed by the recipient wallet); legacy 2.2 activation creates
// with 1.15. Low existing wallet: payment top-up capped by the
// activation wallet's own minimum balance. Mode is read from Horizon,
// never guessed from the link.
export async function activateRecipient(activationWallet, recipientWallet, preflight, asset = null, deps = {}) {
  const recipientAddress = recipientWallet.address;
  const actAcct = await accountJson(activationWallet.address, deps);
  const mode = activationMode(actAcct);
  if (mode === "missing" || mode === "unknown")
    throw new Error("Activation wallet not found on testnet — it may already be swept.");
  const classicAsset = (sdk) => new sdk.Asset(asset.code, asset.issuer);
  if (preflight.status === "missing") {
    // Stale-preflight recovery (sisir39): the recipient may already
    // have been created by a prior attempt whose response was lost.
    // Re-read before spending: sponsored = our landed tx, return;
    // exists unsponsored = state changed, re-preflight by name
    // instead of burning a fee on op_already_exists.
    const destNow = await accountJson(recipientAddress, deps);
    if (destNow) {
      if ((destNow.num_sponsored ?? 0) >= 2)
        return { hash: null, alreadyActivated: true, rebuilds: 0 };
      throw submitError("recipient-appeared",
        "Recipient wallet appeared since preflight — re-check its balance/trustline before claiming; nothing was sent.");
    }
    if (mode === "sponsored")
      // Stablecoin (SISIR7): sponsor account + trustline in the SAME tx
      // that creates the wallet — the SAC reveal transfer can then land
      // with zero friendbot and zero recipient XLM (claim #16 live).
      return submitClassic(activationWallet, (sdk) => [
        sdk.Operation.beginSponsoringFutureReserves({ sponsoredId: recipientAddress }),
        sdk.Operation.createAccount({
          destination: recipientAddress,
          startingBalance: stroopsToXlm(ACTIVATION_RECIPIENT_STROOPS) }),
        ...(asset && !asset.native
          ? [sdk.Operation.changeTrust({ asset: classicAsset(sdk), source: recipientAddress })]
          : []),
        sdk.Operation.endSponsoringFutureReserves({ source: recipientAddress }),
      ], [recipientWallet], deps);
    return submitClassic(activationWallet, (sdk) => sdk.Operation.createAccount({
      destination: recipientAddress,
      startingBalance: stroopsToXlm(LEGACY_ACTIVATION_RECIPIENT_STROOPS),
    }), [], deps);
  }
  if (preflight.status === "low" && (!asset || asset.native)) {
    const bal = actAcct.balances.find((b) => b.asset_type === "native")?.balance;
    const amount = topupStroops(preflight,
      bal ? (xlmToStroopsExact(bal) ?? 0n) : 0n, minBalanceStroops(actAcct));
    if (amount === null || amount <= 0n)
      throw new Error("Activation wallet cannot cover this wallet's reserve shortfall.");
    return submitClassic(activationWallet, (sdk) => sdk.Operation.payment({
      destination: recipientAddress, asset: sdk.Asset.native(),
      amount: stroopsToXlm(amount),
    }), [], deps);
  }
  if (asset && !asset.native && (preflight.status === "low" || preflight.status === "ready")) {
    // Existing wallet (e.g. Freighter) without the trustline: the
    // activation sponsors it so the reveal cannot fail on a missing
    // trustline after the secret is exposed. Low wallets also get
    // their reserve top-up in the same tx.
    const destAcct = await accountJson(recipientAddress, deps);
    if (trustlineStatus(destAcct, asset) === "has-trustline") {
      if (preflight.status === "ready") return { hash: null, alreadyReady: true };
      const bal0 = actAcct.balances.find((b) => b.asset_type === "native")?.balance;
      const amt = topupStroops(preflight,
        bal0 ? (xlmToStroopsExact(bal0) ?? 0n) : 0n, minBalanceStroops(actAcct));
      if (amt === null || amt <= 0n)
        throw new Error("Activation wallet cannot cover this wallet's reserve shortfall.");
      return submitClassic(activationWallet, (sdk) => sdk.Operation.payment({
        destination: recipientAddress, asset: sdk.Asset.native(),
        amount: stroopsToXlm(amt) }), [], deps);
    }
    if (mode !== "sponsored")
      throw new Error("This claim link's activation cannot sponsor a trustline; add the " +
        asset.code + " trustline in your wallet first, then claim again — nothing was committed.");
    let topup = null;
    if (preflight.status === "low") {
      const bal = actAcct.balances.find((b) => b.asset_type === "native")?.balance;
      topup = topupStroops(preflight,
        bal ? (xlmToStroopsExact(bal) ?? 0n) : 0n, minBalanceStroops(actAcct));
      if (topup === null || topup <= 0n)
        throw new Error("Activation wallet cannot cover this wallet's reserve shortfall.");
    }
    return submitClassic(activationWallet, (sdk) => [
      sdk.Operation.beginSponsoringFutureReserves({ sponsoredId: recipientAddress }),
      ...(topup ? [sdk.Operation.payment({
        destination: recipientAddress, asset: sdk.Asset.native(),
        amount: stroopsToXlm(topup) })] : []),
      sdk.Operation.changeTrust({ asset: classicAsset(sdk), source: recipientAddress }),
      sdk.Operation.endSponsoringFutureReserves({ source: recipientAddress }),
    ], [recipientWallet], deps);
  }
  throw new Error(`Cannot activate a destination in state ${preflight.status}.`);
}
// After reveal (or expiry reclaim): revoke the recipient sponsorship when
// their balance covers the reserve itself, then merge the activation
// leftover into the destination (activation account deleted, sender
// sponsorship released). Legacy activation: merge only.
export async function sweepActivation(activationWallet, destinationAddress, asset = null) {
  const [actAcct, destAcct] = await Promise.all([
    accountJson(activationWallet.address), accountJson(destinationAddress)]);
  if (!actAcct) throw new Error("Activation wallet is already gone (swept or reclaimed).");
  const plan = sweepPlan(actAcct, destAcct);
  if (plan[0] === "blocked-sponsoring")
    throw new Error("Activation wallet sponsors the recipient wallet created for this claim; use Reclaim activation on the sender page — stranded-activation rescue lifts that wallet to its reserve, revokes, and merges the rest back.");
  const hashes = [];
  for (const step of plan) {
    if (step === "pay-excess") {
      // Pay everything above the 1 XLM sponsoring reserve to the
      // recipient so their balance covers their own reserve, then
      // revoke + merge can land. Fee margin kept back.
      const fresh = await accountJson(activationWallet.address);
      const bal = xlmToStroopsExact(
        fresh.balances.find((b) => b.asset_type === "native")?.balance) ?? 0n;
      // Pay down to the activation wallet's CURRENT minimum (1.0 XLM
      // sponsoring an account, 1.5 also sponsoring a trustline).
      const excess = bal - minBalanceStroops(fresh) - 100_000n;
      if (excess <= 0n) throw new Error("Activation leftover cannot lift the recipient over its reserve yet.");
      const res = await submitClassic(activationWallet, (sdk) => sdk.Operation.payment({
        destination: destinationAddress, asset: sdk.Asset.native(),
        amount: stroopsToXlm(excess) }));
      hashes.push(res.hash);
      continue;
    }
    if (step === "revoke-trustline" && (!asset || asset.native))
      throw new Error("Activation sponsors a trustline but this claim's asset is unknown; sweep stopped before merge.");
    const res = step === "revoke"
      ? await submitClassic(activationWallet, (sdk) =>
          sdk.Operation.revokeAccountSponsorship({ account: destinationAddress }))
      : step === "revoke-trustline"
      ? await submitClassic(activationWallet, (sdk) =>
          sdk.Operation.revokeTrustlineSponsorship({
            account: destinationAddress,
            asset: new sdk.Asset(asset.code, asset.issuer) }))
      : await submitClassic(activationWallet, (sdk) =>
          sdk.Operation.accountMerge({ destination: destinationAddress }));
    hashes.push(res.hash);
  }
  return { hash: hashes[hashes.length - 1], hashes };
}

// --- Stranded-activation rescue (SISIR9, web/activation.js rescuePlan) ---
// Recipient created but never revealed: the sender page discovers the
// sponsored recipient from the activation wallet's Horizon operations
// (it never learned the address), previews exact numbers BEFORE the PIN
// is asked, then executes: [sender top-up if XLM deadlock] -> pay
// recipient to reserve+buffer -> revoke trustline/account -> merge rest
// to sender. Principal escrow is untouched; a still-open claim stays
// claimable (recipient keeps reserve + 0.05 fee buffer).
export async function activationRescuePreview(activationAddress, asset = null) {
  const actAcct = await accountJson(activationAddress);
  if (!actAcct) return { status: "gone", activationAddress };
  if ((actAcct.num_sponsoring ?? 0) === 0)
    return { ...rescuePlan(actAcct, null, { assetNative: !asset || asset.native }),
      activationAddress, recipientAddress: null };
  const r = await retry(() => fetchWithTimeout(
    `${HORIZON_URL}/accounts/${activationAddress}/operations?order=asc&limit=200`));
  if (!r.ok) throw new Error(`Horizon error ${r.status} reading activation operations`);
  const ops = (await r.json())?._embedded?.records ?? [];
  const recipientAddress = sponsoredRecipientFromOps(ops, activationAddress);
  if (!recipientAddress)
    return { status: "blocked", activationAddress, recipientAddress: null, steps: [],
      reason: "Could not identify one sponsored recipient wallet from the activation wallet's on-chain operations; nothing was moved." };
  const recipAcct = await accountJson(recipientAddress);
  return { ...rescuePlan(actAcct, recipAcct, { assetNative: !asset || asset.native }),
    activationAddress, recipientAddress };
}
export async function rescueActivation(activationWallet, senderWallet, asset = null) {
  const preview = await activationRescuePreview(activationWallet.address, asset);
  if (preview.status === "gone")
    throw new Error("Activation wallet is already gone (swept to the recipient or reclaimed).");
  if (preview.status === "blocked") throw new Error(preview.reason);
  if (preview.status === "merge-only") {
    const res = await sweepActivation(activationWallet, senderWallet.address, asset);
    return { ...res, preview, netRecoveredXlm: preview.netRecoverableXlm,
      senderTopupXlm: "0", recipientKeepsXlm: null };
  }
  if (preview.senderTopupStroops > 0n) {
    const senderAcct = await accountJson(senderWallet.address);
    const senderBal = senderAcct?.balances?.find((b) => b.asset_type === "native")?.balance;
    const senderStroops = senderBal ? xlmToStroopsExact(senderBal) : null;
    if (senderStroops === null
        || senderStroops - minBalanceStroops(senderAcct) <= preview.senderTopupStroops)
      throw new Error(`Rescue needs a temporary ${preview.senderTopupXlm} XLM top-up from your wallet (it merges back with the recovered float, net +${preview.netRecoverableXlm} XLM); your balance above its reserve does not cover it. Nothing was moved.`);
  }
  const hashes = [];
  for (const step of preview.steps) {
    let res;
    if (step.op === "sender-topup")
      res = await submitClassic(senderWallet, (sdk) => sdk.Operation.payment({
        destination: activationWallet.address, asset: sdk.Asset.native(),
        amount: stroopsToXlm(step.amountStroops) }));
    else if (step.op === "pay-recipient")
      res = await submitClassic(activationWallet, (sdk) => sdk.Operation.payment({
        destination: preview.recipientAddress, asset: sdk.Asset.native(),
        amount: stroopsToXlm(step.amountStroops) }));
    else if (step.op === "revoke-trustline") {
      if (!asset || asset.native)
        throw new Error("Activation sponsors a trustline but this claim's asset is unknown; rescue stopped before merge.");
      res = await submitClassic(activationWallet, (sdk) =>
        sdk.Operation.revokeTrustlineSponsorship({
          account: preview.recipientAddress,
          asset: new sdk.Asset(asset.code, asset.issuer) }));
    } else if (step.op === "revoke-account")
      res = await submitClassic(activationWallet, (sdk) =>
        sdk.Operation.revokeAccountSponsorship({ account: preview.recipientAddress }));
    else if (step.op === "merge-sender")
      res = await submitClassic(activationWallet, (sdk) =>
        sdk.Operation.accountMerge({ destination: senderWallet.address }));
    else throw new Error(`Unknown rescue step ${step.op}; stopped.`);
    hashes.push(res.hash);
  }
  return { hash: hashes[hashes.length - 1], hashes, preview,
    netRecoveredXlm: preview.netRecoverableXlm,
    senderTopupXlm: preview.senderTopupXlm,
    recipientKeepsXlm: preview.recipientKeepsXlm,
    recipientAddress: preview.recipientAddress };
}

// --- Post-claim move-out (SISIR10, web/moveout.js) -----------------------
// Recipient sends some, or everything-and-close (stablecoin payment +
// trustline removal + merge recovers the reserve XLM; XLM close to a
// new address = createAccount + merge). Preview reads both accounts
// from Horizon and validates the destination checksum with the SDK
// before anything is signed; execution re-previews fresh, then runs
// the planned ops in ONE classic tx.
import { moveOutPlan } from "./moveout.js";
export async function moveOutPreview(walletAddress, asset, destination, opts = {}) {
  const { sdk } = await server();
  const dest = String(destination ?? "").trim();
  if (!sdk.StrKey.isValidEd25519PublicKey(dest))
    return { status: "blocked", steps: [], assetCode: asset?.code ?? null,
      reason: "Destination address checksum does not validate — a typo would send the money nowhere recoverable. Check it character by character; nothing was moved." };
  const [account, destinationAccount] = await Promise.all([
    accountJson(walletAddress), accountJson(dest)]);
  if (!account)
    return { status: "blocked", steps: [], assetCode: asset?.code ?? null,
      reason: "Your wallet is not on testnet (already closed and merged?); nothing was moved." };
  return moveOutPlan({ account: { ...account, account_id: walletAddress },
    asset, destination: dest, destinationAccount,
    amountStroops: opts.amountStroops ?? null,
    closeWallet: !!opts.closeWallet });
}
export async function moveOut(wallet, asset, destination, opts = {}) {
  const preview = await moveOutPreview(wallet.address, asset, destination, opts);
  if (preview.status !== "ready") throw new Error(preview.reason);
  const res = await submitClassic(wallet, (sdk) => preview.steps.map((step) => {
    if (step.op === "payment")
      return sdk.Operation.payment({ destination: preview.destination,
        asset: asset.native ? sdk.Asset.native()
          : new sdk.Asset(asset.code, asset.issuer),
        amount: stroopsToXlm(step.amountStroops) });
    if (step.op === "create-account")
      return sdk.Operation.createAccount({ destination: preview.destination,
        startingBalance: stroopsToXlm(step.amountStroops) });
    if (step.op === "remove-trustline")
      return sdk.Operation.changeTrust({
        asset: new sdk.Asset(asset.code, asset.issuer), limit: "0" });
    if (step.op === "merge")
      return sdk.Operation.accountMerge({ destination: preview.destination });
    throw new Error(`Unknown move-out step ${step.op}; stopped.`);
  }));
  return { ...res, preview };
}

// --- Contract calls ---------------------------------------------------------
const bytes32 = (sdk, hex) =>
  sdk.xdr.ScVal.scvBytes(Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16)));

async function invoke(wallet, fn, args, { readOnly = false, contractId = CONTRACT_ID } = {}) {
  const { sdk, rpc } = await server();
  // SISIR38 submit guard, RPC side (web/submitguard.js): a txBadSeq
  // ERROR provably never landed -> rebuild bounded with a fresh
  // account sequence; TRY_AGAIN_LATER resends the SAME signed tx
  // (same hash/sequence, idempotent); a lost send response is
  // ambiguous -> poll the precomputed hash, never blind-rebuild.
  for (let rebuild = 0; ; rebuild++) {
    const source = await retry(() => rpc.getAccount(readOnly ? SIM_SOURCE : wallet.address))
      .catch(() => { throw new Error("Wallet account not found on testnet yet — fund it first (friendbot)."); });
    const contract = new sdk.Contract(contractId);
    let tx = applyTimebounds(new sdk.TransactionBuilder(source, {
      fee: feeForRebuild(sdk.BASE_FEE, rebuild),
      networkPassphrase: sdk.Networks.TESTNET,
    }).addOperation(contract.call(fn, ...args)),
      await ensureClockOffset()).build();
    const sim = await retry(() => rpc.simulateTransaction(tx))
      .catch((e) => { throw new Error(`simulate ${fn} failed: ${e.message}`); });
    if (sdk.rpc.Api.isSimulationError(sim))
      throw new Error(`Contract rejected ${fn}: ${String(sim.error).slice(0, 220)}`);
    if (readOnly) return sdk.scValToNative(sim.result.retval);
    tx = await retry(() => rpc.prepareTransaction(tx))
      .catch((e) => { throw new Error(`prepare ${fn} failed: ${e.message}`); });
    const signedXdr = await wallet.sign(tx.toXDR());
    const signed = sdk.TransactionBuilder.fromXDR(signedXdr, sdk.Networks.TESTNET);
    const hash = [...signed.hash()].map((b) => b.toString(16).padStart(2, "0")).join(""); // SDK17 hash() is Uint8Array: toString("hex") would comma-join (sisir38 replay caught it)
    let decision = "poll";
    for (let resend = 0; ; resend++) {
      let sent = null;
      try { sent = await rpc.sendTransaction(signed); }
      catch { decision = "ambiguous"; break; }
      let errorName = null;
      try { errorName = sent.errorResult?.result?.()?.switch?.()?.name ?? null; }
      catch { /* unparseable errorResult reads as rejected below */ }
      decision = rpcSendDecision({ status: sent.status, errorName });
      if (decision === "resend-same" && resend < 5) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (decision === "rejected" || decision === "resend-same")
        throw new Error(`Transaction rejected: ${sent.status} ${errorName ?? ""} (${hash})`.trim());
      break;
    }
    if (decision === "rebuild") {
      if (rebuild >= MAX_REBUILDS)
        throw submitError("submit-exhausted",
          `Sequence kept moving under ${fn} (${hash}); stopped after ${MAX_REBUILDS} rebuilds — nothing was double-submitted, retry the step.`, hash);
      continue;
    }
    // poll | ambiguous: outcome is read from the chain by hash.
    for (let i = 0; i < 40; i++) {
      const got = await retry(() => rpc.getTransaction(hash)).catch(() => ({ status: "NOT_FOUND" }));
      if (got.status === "SUCCESS")
        return { hash, value: got.returnValue ? sdk.scValToNative(got.returnValue) : null, ledger: got.ledger, rebuilds: rebuild };
      if (got.status === "FAILED")
        throw new Error(`Transaction failed on-chain (${hash}). If this was a reveal, retry it immediately inside the commit window.`);
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw submitError("submit-unknown", decision === "ambiguous"
      ? `Send outcome unknown and ${hash} not found after 60s of polling; check it before retrying ${fn}. Nothing was resubmitted.`
      : `Transaction still pending after 60s: ${hash}`, hash);
  }
}

export async function createOnChain(wallet, { amountStroops, expiryLedger, nonce, commitmentHex, tokenSac = NATIVE_SAC }) {
  const { sdk } = await server();
  const res = await invoke(wallet, "create", [
    new sdk.Address(wallet.address).toScVal(),
    new sdk.Address(tokenSac).toScVal(),
    sdk.nativeToScVal(amountStroops, { type: "i128" }),
    sdk.nativeToScVal(expiryLedger, { type: "u32" }),
    sdk.nativeToScVal(BigInt(nonce), { type: "u64" }),
    bytes32(sdk, commitmentHex),
  ]);
  return { ...res, claimId: Number(res.value) };
}
export async function getOnChain(claimId, contractId = CONTRACT_ID) {
  const { sdk } = await server();
  const v = await invoke(null, "get",
    [sdk.nativeToScVal(BigInt(claimId), { type: "u64" })], { readOnly: true, contractId });
  if (!v) return null;
  // scValToNative: struct -> object, unit enum -> [tag] or {tag}; normalise.
  const status = Array.isArray(v.status) ? v.status[0] : (v.status?.tag ?? v.status);
  return {
    sender: String(v.sender), token: String(v.token),
    amountStroops: BigInt(v.amount), expiryLedger: Number(v.expiry_ledger),
    nonce: Number(v.nonce),
    commitmentHex: [...new Uint8Array(v.commitment)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    status: String(status).toLowerCase(),
  };
}
export async function commitOnChain(wallet, claimId, commitHashHex, contractId = CONTRACT_ID) {
  const { sdk } = await server();
  return invoke(wallet, "commit", [
    sdk.nativeToScVal(BigInt(claimId), { type: "u64" }),
    new sdk.Address(wallet.address).toScVal(),
    bytes32(sdk, commitHashHex),
  ], { contractId });
}
export async function revealOnChain(wallet, claimId, secretHex, contractId = CONTRACT_ID) {
  const { sdk } = await server();
  return invoke(wallet, "reveal", [
    sdk.nativeToScVal(BigInt(claimId), { type: "u64" }),
    new sdk.Address(wallet.address).toScVal(),
    bytes32(sdk, secretHex),
  ], { contractId });
}
export async function refundOnChain(wallet, claimId, contractId = CONTRACT_ID) {
  const { sdk } = await server();
  return invoke(wallet, "refund",
    [sdk.nativeToScVal(BigInt(claimId), { type: "u64" })], { contractId });
}
// Sender cancel (v3, SISIR21): sender-only reclaim while Open, up to
// expiry. Legacy v2 contract has no cancel — calling it there reverts
// in simulation, nothing is sent.
export async function cancelOnChain(wallet, claimId, contractId = CONTRACT_ID) {
  const { sdk } = await server();
  return invoke(wallet, "cancel", [
    sdk.nativeToScVal(BigInt(claimId), { type: "u64" }),
    new sdk.Address(wallet.address).toScVal(),
  ], { contractId });
}

// --- Ambiguous-kill reconciliation (SISIR15) ---------------------------
// Browser died after a close-out tx was accepted but before its hash
// was journaled: resume finds the chain already moved and no new tx
// runs, so the receipt hash would stay blank forever. Recover it from
// public records, unique match or null (pure selectors in closeout.js).
import { refundTxFromEvents, reclaimMergeFromOps, mergeCreditFromEffects }
  from "./closeout.js";

// The contract emits ("refund", id) -> amount once per claim. Query
// RPC events with that exact topic; RPC retention is ~7 days, so the
// start window shrinks if the node rejects an old startLedger (an
// older refund than retention honestly returns null, never a guess).
export async function findRefundTx(claimId, amountStroops, contractId = CONTRACT_ID) {
  const { sdk, rpc } = await server();
  const latest = (await retry(() => rpc.getLatestLedger())).sequence;
  const topic = [sdk.xdr.ScVal.scvSymbol("refund").toXDR("base64"),
    sdk.nativeToScVal(BigInt(claimId), { type: "u64" }).toXDR("base64")];
  for (const back of [110000, 60000, 20000, 5000]) {
    try {
      const events = [];
      let cursor = null;
      // RPC scans a bounded ledger range per call and returns a
      // cursor even for empty pages — keep paging (cursor only:
      // startLedger+cursor together is an RPC error) until the
      // cursor reaches the latest ledger. Live-proven SISIR15.
      for (let page = 0; page < 60; page++) {
        const res = await retry(() => rpc.getEvents({
          ...(cursor ? { cursor }
            : { startLedger: Math.max(1, latest - back) }),
          filters: [{ type: "contract", contractIds: [contractId],
            topics: [topic] }],
          limit: 100,
        }));
        for (const e of res.events ?? []) {
          if (e.inSuccessfulContractCall === false) continue;
          let sym = null, id = null, amt = null;
          try {
            sym = sdk.scValToNative(e.topic?.[0]);
            id = sdk.scValToNative(e.topic?.[1]);
            amt = sdk.scValToNative(e.value);
          } catch { continue; }
          events.push({ txHash: e.txHash, contractId: String(e.contractId),
            topicSymbol: String(sym), topicId: Number(id),
            amountStroops: amt == null ? null : BigInt(amt) });
        }
        if (!res.cursor || res.cursor === cursor) break;
        cursor = res.cursor;
        const cursorLedger = Math.floor(Number(cursor.split("-")[0]) / 4294967296);
        if (cursorLedger >= latest) break;
      }
      return refundTxFromEvents(events,
        { claimId, amountStroops, contractId });
    } catch (e) {
      if (!/start|ledger|retention|old/i.test(e.message ?? "")) throw e;
      // window older than retention: shrink and retry
    }
  }
  return null;
}

// Float reclaim ends in account_merge into the sender. If the sweep
// landed but the browser died before journaling, the activation
// account is gone yet Horizon keeps its operations: find the merge
// into the sender + the credited amount from the tx effects.
export async function findReclaimMerge(activationAddress, senderAddress) {
  const r = await retry(() => fetchWithTimeout(
    `${HORIZON_URL}/accounts/${activationAddress}/operations?order=desc&limit=200`));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Horizon error ${r.status} reading activation operations`);
  const ops = (await r.json())?._embedded?.records ?? [];
  const hash = reclaimMergeFromOps(ops, activationAddress, senderAddress);
  if (!hash) return null;
  let netRecoveredXlm = null;
  try {
    const er = await retry(() => fetchWithTimeout(
      `${HORIZON_URL}/transactions/${hash}/effects?limit=200`));
    if (er.ok) {
      const effects = (await er.json())?._embedded?.records ?? [];
      netRecoveredXlm = mergeCreditFromEffects(effects, senderAddress);
    }
  } catch { /* hash alone still completes the receipt row */ }
  return { hash, netRecoveredXlm };
}
// --- Test stablecoin faucet (SISIR7, TESTNET ONLY) ---------------------
// USDX is a worthless test asset so judges can run the stablecoin path
// without an external faucet. This issuer secret is a LABELLED testnet
// faucet key: it can only mint test USDX on testnet. Never reuse it
// anywhere real; mainnet uses USDC and its real issuer, no faucet.
const TEST_USD_FAUCET_SECRET = "SADK3W4O3BAVBEY52ZLBP3JPVQKEQIWTXU327GQMEN5JMEWJRPIVFYYO";
export async function assetBalance(address, asset) {
  const acct = await accountJson(address);
  if (!acct) return null;
  const line = acct.balances.find((b) => asset.native
    ? b.asset_type === "native"
    : b.asset_code === asset.code && b.asset_issuer === asset.issuer);
  return line?.balance ?? null; // null = no trustline yet
}
// One press: trustline (if missing) + 100 test USDX from the faucet +
// SAC instance ensured (a fresh classic asset has no SAC until someone
// deploys it; prepareTransaction fails Storage MissingValue without).
export async function faucetTestUsd(wallet) {
  const asset = assetByCode("USDX");
  const hashes = [];
  const acct = await accountJson(wallet.address);
  if (!acct) throw new Error("Wallet account not found on testnet yet — fund it first.");
  if (trustlineStatus(acct, asset) !== "has-trustline") {
    const r = await submitClassic(wallet, (sdk) =>
      sdk.Operation.changeTrust({ asset: new sdk.Asset(asset.code, asset.issuer) }));
    hashes.push(r.hash);
  }
  const issuer = await localWallet(TEST_USD_FAUCET_SECRET);
  const pay = await submitClassic(issuer, (sdk) => sdk.Operation.payment({
    destination: wallet.address,
    asset: new sdk.Asset(asset.code, asset.issuer), amount: "100" }));
  hashes.push(pay.hash);
  const { sdk, rpc } = await server();
  const exists = await rpc.getContractData(asset.sac,
    sdk.xdr.ScVal.scvLedgerKeyContractInstance()).then(() => true).catch(() => false);
  if (!exists) {
    const source = await rpc.getAccount(wallet.address);
    let tx = applyTimebounds(new sdk.TransactionBuilder(source, {
      fee: sdk.BASE_FEE, networkPassphrase: sdk.Networks.TESTNET })
      .addOperation(sdk.Operation.createStellarAssetContract({
        asset: new sdk.Asset(asset.code, asset.issuer) })),
      await ensureClockOffset()).build();
    tx = await rpc.prepareTransaction(tx);
    const signed = sdk.TransactionBuilder.fromXDR(await wallet.sign(tx.toXDR()), sdk.Networks.TESTNET);
    const sent = await rpc.sendTransaction(signed);
    for (let i = 0; i < 40; i++) {
      const got = await rpc.getTransaction(sent.hash).catch(() => ({ status: "NOT_FOUND" }));
      if (got.status === "SUCCESS") { hashes.push(sent.hash); break; }
      if (got.status === "FAILED") throw new Error("Test USD SAC deploy failed on-chain.");
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return { hashes, balance: await assetBalance(wallet.address, asset) };
}
export const stroopsToXlm = (s) => {
  const v = BigInt(s), whole = v / 10_000_000n, frac = String(v % 10_000_000n).padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
};
