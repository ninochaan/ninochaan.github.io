// SISIR3: sender-funded recipient activation (no friendbot on claim path).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planActivation, activationAction, topupStroops, packPayload,
  unpackPayload, ACTIVATION_FUND_STROOPS, ACTIVATION_RECIPIENT_STROOPS }
  from "../web/activation.js";
import { encryptPayload, decryptPayload, parseFragment } from "../web/demo.js";
import { parseClaimInput, rescueError } from "../web/rescue.js";
import { classifyDestination } from "../web/preflight.js";
import { t } from "../web/i18n.js";

const SECRET = "aa".repeat(16), SEED = "bb".repeat(32);

test("activation plan: sender total upfront, activation not burned", () => {
  const p = planActivation(50_000_000n); // 5 XLM claim
  assert.equal(p.senderTotalXlm, "6.3");
  assert.equal(p.activationXlm, "1.3");
  assert.equal(p.recipientCreateXlm, "0.15");
  assert.equal(p.recipientLockedReserveXlm, "1");
  // Sponsored activation keeps 1.15 to cover the recipient reserve it
  // sponsors (1 XLM) plus headroom; float saved vs legacy is 0.9.
  assert.equal(ACTIVATION_FUND_STROOPS - ACTIVATION_RECIPIENT_STROOPS, 11_500_000n);
  assert.equal(p.floatSavedXlm, "0.9");
});

test("activation decision table: unknown never spends, ready proceeds", () => {
  assert.equal(activationAction("ready", true), "proceed");
  assert.equal(activationAction("ready", false), "proceed");
  assert.equal(activationAction("missing", true), "activate-create");
  assert.equal(activationAction("low", true), "activate-topup");
  assert.equal(activationAction("missing", false), "no-activation");
  assert.equal(activationAction("low", false), "no-activation");
  assert.equal(activationAction("unknown", true), "blocked-unknown");
  assert.equal(activationAction("unknown", false), "blocked-unknown");
});

test("top-up is stroop-exact, capped by activation reserve, never partial-doom", () => {
  const acct = (b, x = {}) => ({ subentry_count: 0, num_sponsoring: 0,
    num_sponsored: 0, balances: [{ asset_type: "native", balance: b }], ...x });
  // 0.5 XLM held, needs 1.05: shortfall 0.55 + 0.1 headroom = 0.65.
  assert.equal(topupStroops(classifyDestination(acct("0.5000000"))), 6_500_000n);
  // Many subentries: needs 0.5*(2+8)+0.05=5.05, held 1: shortfall 4.05
  // exceeds activation cap 1.3 -> null (named failure, no doomed partial).
  assert.equal(topupStroops(classifyDestination(acct("1", { subentry_count: 8 }))), null);
  assert.equal(topupStroops(classifyDestination(acct("2"))), 0n);
  assert.equal(topupStroops({ status: "missing" }), null);
});

test("payload v2 packs secret+seed, v1 still unpacks, garbage rejected", () => {
  assert.deepEqual(unpackPayload(packPayload(SECRET, SEED)),
    { secretHex: SECRET, activationSeedHex: SEED });
  assert.deepEqual(unpackPayload(packPayload(SECRET)),
    { secretHex: SECRET, activationSeedHex: null });
  assert.throws(() => packPayload("zz"), /16 bytes/);
  assert.throws(() => packPayload(SECRET, "bb"), /32 bytes/);
  assert.throws(() => unpackPayload(SECRET + "cc"), /malformed/);
  assert.throws(() => unpackPayload(""), /malformed/);
});

test("v2 blob is 123 chars, PIN round-trips, wrong PIN fails, fragment parses", async () => {
  const blob = await encryptPayload(packPayload(SECRET, SEED), "654321");
  assert.equal(blob.length, 123);
  assert.deepEqual(unpackPayload(await decryptPayload(blob, "654321")),
    { secretHex: SECRET, activationSeedHex: SEED });
  await assert.rejects(decryptPayload(blob, "000000"), /Wrong PIN/);
  assert.deepEqual(parseFragment(`#t.9.${blob}`), { mode: "t", claimId: 9, blob });
  const v1 = await encryptPayload(SECRET, "654321");
  assert.equal(v1.length, 80);
  assert.equal(parseFragment(`#d.3.${v1}`).blob, v1);
  assert.equal(parseFragment(`#t.9.${blob.slice(0, 122)}`), null);
});

test("rescue accepts v2 link in chat text, truncated v2 named cut off", async () => {
  const blob = await encryptPayload(packPayload(SECRET, SEED), "654321");
  const p = parseClaimInput(`halo, ini tautannya https://x.example/claim.html?lang=id#t.9.${blob} PIN terpisah ya`);
  assert.equal(p.blob, blob);
  assert.equal(parseClaimInput(`https://x/claim.html#t.9.${blob.slice(0, 100)}`), null);
  assert.match(rescueError(`#t.9.${blob.slice(0, 100)}`), /cut off/);
});

test("claim path: friendbot only without activation; sweep + strings wired", () => {
  const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  assert.match(claim, /localWalletFromSeed\(activationSeedHex\)/);
  assert.match(claim, /if\(!activation\)\{[^}]*friendbotFund/s);
  assert.match(claim, /activateRecipient\(activation,wallet,pre,claimAsset\)/);
  assert.match(claim, /sweepActivation\(pending\.activation/);
  const index = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(index, /fundActivation\(wallet,activation,/);
  assert.match(index, /senderTotalXlm/);
  assert.match(index, /data-reclaim/);
  assert.match(index, /localWalletFromSeed\(activationSeedHex\)/);
  assert.match(t("id", "activating"), /tanpa friendbot/);
  assert.match(t("en", "activating"), /no friendbot/);
});
