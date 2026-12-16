// SISIR12: batch close-out from manifest — refund expired principal +
// reclaim activation floats in one press; claimed/unexpired/sender-
// mismatch never touched; codes transient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifestCloseout, planCloseout, closeoutSummary } from "../web/closeout.js";
import { batchManifestCsv } from "../web/batch.js";

const SENDER = "G" + "S".repeat(55);
const env = (id, asset = "USDX", act = "2.6") => ({
  label: "Env" + id, amount: "10", asset, claimId: id, status: "open",
  link: `https://x.test/claim.html#t.${id}.AbCdEfGhIjKlMnOpQrStUv${id}`,
  code: "CODE-" + id, activationTx: "f".repeat(64),
  activationStroops: Math.round(parseFloat(act) * 1e7),
  activationAddress: "G" + "ABCDEFGH"[id % 8].repeat(55),
});
const chain = (status, expiryLedger = 100, sender = SENDER) =>
  ({ status, sender, amountStroops: 100_000_000n, expiryLedger });

test("manifest parse: transient entries carry code/blob; history CSV rejected named", () => {
  const p = parseManifestCloseout(batchManifestCsv([env(31), env(32)]));
  assert.deepEqual(p.errors, []); assert.equal(p.entries.length, 2);
  assert.equal(p.entries[0].code, "CODE-31");
  assert.ok(p.entries[0].blob.length >= 20);
  const h = parseManifestCloseout("claim_id,label,amount,asset,status,created_iso,deadline_iso,tx\n31,A,10,USDX,open,,,\n");
  assert.equal(h.entries.length, 0); assert.ok(/not a batch manifest/.test(h.errors[0]));
});

test("tamper: duplicate id, link mismatch, missing code rejected named, good row kept", () => {
  const csv = "label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address\n" +
    "Good,10,USDX,2.6,31,open,https://x.test/claim.html#t.31.AbCdEfGhIjKlMnOpQrStUv,C1,,\n" +
    "Dup,10,USDX,2.6,31,open,https://x.test/claim.html#t.31.AbCdEfGhIjKlMnOpQrStUv,C1,,\n" +
    "Mismatch,10,USDX,2.6,32,open,https://x.test/claim.html#t.99.AbCdEfGhIjKlMnOpQrStUv,C2,,\n" +
    "NoCode,10,USDX,2.6,33,open,https://x.test/claim.html#t.33.AbCdEfGhIjKlMnOpQrStUv,,,\n";
  const p = parseManifestCloseout(csv);
  assert.deepEqual(p.entries.map((e) => e.id), [31]);
  assert.equal(p.errors.length, 3);
  assert.ok(p.errors.some((e) => /twice/.test(e)));
  assert.ok(p.errors.some((e) => /mismatch/.test(e)));
});

test("plan: expired-open refunds+reclaims, refunded reclaim-only, totals exact", () => {
  const { entries } = parseManifestCloseout(batchManifestCsv([env(31), env(32)]));
  const plan = planCloseout(entries,
    new Map([[31, chain("open", 100)], [32, chain("refunded", 100)]]), 101, SENDER);
  assert.equal(plan.actions.length, 2);
  assert.equal(plan.actions[0].refund, true);
  assert.equal(plan.actions[1].refund, false);
  assert.deepEqual(plan.principalByAsset, { USDX: "10" });
  assert.equal(plan.activationXlm, "5.2"); assert.equal(plan.activationCount, 2);
  assert.deepEqual(plan.skipped, []);
});

test("plan: claimed + unexpired + sender-mismatch + missing never touched, reasons named", () => {
  const { entries } = parseManifestCloseout(batchManifestCsv([env(31), env(32), env(33), env(34)]));
  const plan = planCloseout(entries, new Map([
    [31, chain("claimed")], [32, chain("open", 200)],
    [33, chain("open", 100, "G" + "X".repeat(55))], [34, null]]), 101, SENDER);
  assert.equal(plan.actions.length, 0); assert.equal(plan.skipped.length, 4);
  assert.ok(/belongs to the recipient/.test(plan.skipped[0].reason));
  assert.ok(/may still claim/.test(plan.skipped[1].reason));
  assert.ok(/different wallet/.test(plan.skipped[2].reason));
  assert.ok(/not found/.test(plan.skipped[3].reason));
});

test("plan: expiry boundary strict — now == expiry does not refund (contract sequence > expiry)", () => {
  const { entries } = parseManifestCloseout(batchManifestCsv([env(31)]));
  const at = planCloseout(entries, new Map([[31, chain("open", 100)]]), 100, SENDER);
  assert.equal(at.actions.length, 0);
  const past = planCloseout(entries, new Map([[31, chain("open", 100)]]), 101, SENDER);
  assert.equal(past.actions.length, 1);
});

test("summary: refunded/reclaimed/gone/failed counted, principal per asset, retry-safe", () => {
  const s = closeoutSummary([
    { id: 31, asset: "USDX", amount: "10", refund: "refunded", reclaim: "reclaimed", netRecoveredXlm: "2.59999" },
    { id: 32, asset: "USDX", refund: "already", reclaim: "gone" },
    { id: 33, asset: "XLM", amount: "3", refund: "refunded", reclaim: null, error: "boom" },
  ]);
  assert.deepEqual(s.counts, { refunded: 2, reclaimed: 1, gone: 1, failed: 1 });
  assert.deepEqual(s.principalByAsset, { USDX: "10", XLM: "3" });
  assert.equal(s.recoveredXlm, "2.59999"); assert.equal(s.done, false);
});

test("wiring: close-out UI transient codes, sender gate, bulk-refund backfills recovered rows", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes('id="closeout-import"'));
  assert.ok(idx.includes("planCloseout(parsed.entries,chainById,now,wallet.address)"));
  assert.ok(idx.includes("never stored"));
  assert.ok(!/saveSent\([^)]*code/.test(idx)); // codes never persisted
  assert.ok(idx.includes("backfill chain")); // bulk refund includes recovered rows same press
  assert.ok(idx.includes("re-run the same manifest to retry only those"));
});
