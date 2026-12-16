import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, planBatch, batchFingerprint, reconcileBatch,
  batchManifestCsv, MAX_BATCH } from "../web/batch.js";

test("batch: parses list, header, quotes, totals in stroops", () => {
  const r = parseBatchList('label,amount\nIbu Sari, 25\n"Pak RT, RW 05", 10.5\n# comment\nBudi;5');
  assert.deepEqual(r.errors, []);
  assert.equal(r.rows.length, 3);
  assert.equal(r.rows[1].label, "Pak RT, RW 05");
  assert.equal(r.totalXlm, "40.5");
  assert.equal(r.totalStroops, 405_000_000n);
});

test("batch: bad rows named by line, cap enforced, duplicates flagged", () => {
  const r = parseBatchList("Ani,abc\nAni,5\nAni,7\nnoamount\n,5\nCici,0");
  assert.equal(r.rows.length, 2);
  assert.ok(r.errors.some((e) => e.startsWith("line 1")));
  assert.ok(r.errors.some((e) => e.startsWith("line 4")));
  assert.ok(r.errors.some((e) => e.startsWith("line 6")));
  assert.deepEqual(r.duplicates, ["Ani"]);
  const big = parseBatchList(Array.from({ length: MAX_BATCH + 1 }, (_, i) => `R${i},1`).join("\n"));
  assert.ok(big.errors.some((e) => e.includes("capped")));
  assert.ok(parseBatchList("").errors.length);
  assert.ok(parseBatchList("Ani,1.12345678").errors.length); // >7dp
});

test("batch: plan affordability incl. per-claim reserve", () => {
  const { rows } = parseBatchList("A,10\nB,10");
  const p = planBatch(rows, { balanceStroops: 258_000_000n });
  assert.equal(p.totalStroops, 200_000_000n);
  assert.equal(p.neededXlm, "25.8"); // 22.8 spend + 2 sponsor lock + 1 sender reserve (sisir31)
  assert.equal(p.affordable, true);
  const poor = planBatch(rows, { balanceStroops: 200_000_000n });
  assert.equal(poor.affordable, false);
  assert.equal(poor.shortfallStroops, 58_000_000n);
  assert.equal(planBatch(rows).affordable, null);
});

test("batch: fingerprint stable, amount sensitive, order-insensitive (SISIR69)", () => {
  const a = parseBatchList("A,10\nB,5").rows;
  assert.equal(batchFingerprint(a), batchFingerprint(parseBatchList("A,10\nB,5").rows));
  // SISIR69: a reordered retry is the same batch, never a re-fund.
  assert.equal(batchFingerprint(a), batchFingerprint(parseBatchList("B,5\nA,10").rows));
  assert.notEqual(batchFingerprint(a), batchFingerprint(parseBatchList("A,10\nB,6").rows));
});

test("batch: reconcile counts + totals, manifest csv escapes", () => {
  const env = [
    { label: "A, x", amount: "10", stroops: 100_000_000n, claimId: 7, status: "claimed", link: "https://x/#t.7.abc", code: "AAAA-BBBB" },
    { label: "B", amount: "5", stroops: 50_000_000n, claimId: 8, status: "open", link: "l2", code: "CCCC" },
    { label: "C", amount: "2", stroops: 20_000_000n, status: "failed" },
  ];
  const r = reconcileBatch(env);
  assert.deepEqual(r.counts, { open: 1, claimed: 1, refunded: 0, failed: 1, pending: 0 });
  assert.equal(r.claimedXlm, "10"); assert.equal(r.openXlm, "5"); assert.equal(r.done, false);
  const csv = batchManifestCsv(env);
  assert.ok(csv.startsWith("label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address\n"));
  assert.ok(csv.includes('"A, x",10,XLM,0,7,claimed'));
});
