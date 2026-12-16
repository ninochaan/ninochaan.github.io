// SISIR11: organizer recovery — manifest/history CSV import on a new
// device. Codes dropped never stored, link id must match row, existing
// rows win, re-import is a no-op.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv, parseRecoveryCsv, mergeRecovery } from "../web/recovery.js";
import { batchManifestCsv } from "../web/batch.js";
import { historyCsv } from "../web/history.js";

const ACT = "G" + "A".repeat(55);
const env = [
  { label: "Ibu Sari, RT 05", amount: "10", asset: "USDX", claimId: 18, status: "open",
    link: "https://example.test/claim.html?lang=id#t.18.AbCdEfGhIjKlMnOpQrStUv",
    code: "SECRET-CODE-1", activationTx: "f".repeat(64), activationStroops: 26_000_000,
    activationAddress: ACT },
  { label: "Budi", amount: "15", asset: "USDX", claimId: 19, status: "claimed",
    link: "https://example.test/claim.html#t.19.ZyXwVuTsRqPoNmLkJiHgFe",
    code: "SECRET-CODE-2", activationTx: "e".repeat(64), activationStroops: 26_000_000,
    activationAddress: "G" + "B".repeat(55) },
];

test("manifest round-trip: desk restored, codes dropped never stored", () => {
  const p = parseRecoveryCsv(batchManifestCsv(env));
  assert.equal(p.kind, "manifest"); assert.deepEqual(p.errors, []);
  assert.equal(p.rows.length, 2); assert.equal(p.droppedCodes, 2);
  assert.equal(p.rows[0].label, "Ibu Sari, RT 05"); // quoted comma survives
  assert.equal(p.rows[0].activationAddress, ACT);   // reclaim survives recovery
  assert.ok(!JSON.stringify(p.rows).includes("SECRET-CODE"));
  const m = mergeRecovery([], p.rows);
  assert.equal(m.added.length, 2); assert.equal(m.merged[0].id, 19); // newest first
});

test("old manifest (no activation_address column) still imports", () => {
  const old = "label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx\n" +
    `Sari,3,XLM,1.3,14,open,https://x.test/claim.html#t.14.AbCdEfGhIjKlMnOpQrStUv,CODE1,${"a".repeat(64)}\n`;
  const p = parseRecoveryCsv(old);
  assert.equal(p.rows.length, 1); assert.equal(p.rows[0].activationAddress, undefined);
  assert.equal(p.droppedCodes, 1);
});

test("history CSV round-trip restores rows without link/code", () => {
  const csv = historyCsv([{ id: 17, label: "Dewi", amount: "25", asset: "USDX",
    status: "claimed", created: 1765000000000, deadlineAt: 1765600000000,
    tx: "b".repeat(64), link: "https://x/#t.17.SECRETBLOB", code: "NOPE" }]);
  const p = parseRecoveryCsv(csv);
  assert.equal(p.kind, "history"); assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0].deadlineAt, 1765600000000);
  assert.ok(!JSON.stringify(p.rows).includes("SECRETBLOB"));
});

test("tampered rows rejected named, good rows still import", () => {
  const csv = "label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address\n" +
    "Good,5,XLM,1.3,20,open,https://x.test/claim.html#t.20.AbCdEfGhIjKlMnOpQrStUv,C1,,\n" +
    "Mismatch,5,XLM,1.3,21,open,https://x.test/claim.html#t.99.AbCdEfGhIjKlMnOpQrStUv,C2,,\n" +
    "Foreign,5,XLM,1.3,22,open,https://evil.test/steal#t.22.AbCdEfGhIjKlMnOpQrStUv,C3,,\n" +
    "BadAsset,5,DOGE,0,23,open,,C4,,\n" +
    "Unfunded,5,XLM,0,,failed,,C5,,\n" +
    "BadAmount,-5,XLM,0,24,open,,C6,,\n";
  const p = parseRecoveryCsv(csv);
  assert.deepEqual(p.rows.map((r) => r.id), [20]);
  assert.equal(p.errors.length, 5);
  assert.ok(p.errors.some((e) => /mismatch/.test(e)));
  assert.ok(p.errors.some((e) => /never funded/.test(e)));
});

test("re-import is a no-op; existing row wins; conflict named", () => {
  const p = parseRecoveryCsv(batchManifestCsv(env));
  const first = mergeRecovery([], p.rows);
  const again = mergeRecovery(first.merged, p.rows);
  assert.equal(again.added.length, 0); assert.equal(again.duplicates.length, 2);
  const tampered = [{ ...p.rows[0], amount: "999" }];
  const m = mergeRecovery(first.merged, tampered);
  assert.equal(m.added.length, 0); assert.equal(m.conflicts.length, 1);
  assert.equal(m.merged.find((r) => r.id === 18).amount, "10"); // not overwritten
});

test("csv parser: BOM, CRLF, quoted newline; unknown header rejected whole", () => {
  assert.deepEqual(parseCsv("\uFEFFa,b\r\n\"x\ny\",2\r\n"), [["a", "b"], ["x\ny", "2"]]);
  const p = parseRecoveryCsv("foo,bar\n1,2\n");
  assert.equal(p.kind, null); assert.equal(p.rows.length, 0);
  assert.ok(/unrecognised/.test(p.errors[0]));
});

test("wiring: import UI, code-drop copy, chain backfill on Check status", () => {
  const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.ok(idx.includes('id="history-import"'));
  assert.ok(idx.includes("never stored"));
  assert.ok(idx.includes("row.expiryLedger=claim.expiryLedger")); // bulk-refund unlock
  assert.ok(idx.includes("assetBySac(claim.token)"));
  assert.ok(idx.includes("no deadline on this device yet"));
});
