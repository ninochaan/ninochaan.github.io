// SISIR4: sender-funded activation for batch amplop (last friendbot path).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBatchList, planBatch, reconcileBatch, batchManifestCsv,
  BATCH_ACTIVATION_STROOPS } from "../web/batch.js";
import { buildAgentPlan, importAgentPlan } from "../web/agent.js";
import { packPayload, unpackPayload } from "../web/activation.js";
import { encryptPayload, decryptPayload } from "../web/demo.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("batch plan: activation 1.3/envelope in upfront total, stroop boundary", () => {
  const { rows } = parseBatchList("Sari, 3\nBudi, 2");
  const p = planBatch(rows);
  assert.equal(BATCH_ACTIVATION_STROOPS, 13_000_000n);
  assert.equal(p.activationXlm, "2.6");
  assert.equal(p.activationPerClaimXlm, "1.3");
  assert.equal(p.neededXlm, "10.8"); // 7.8 spend + 2 sponsor lock + 1 sender reserve (sisir31)
  assert.equal(planBatch(rows, { balanceStroops: 108_000_000n }).affordable, true);
  const poor = planBatch(rows, { balanceStroops: 107_999_999n });
  assert.equal(poor.affordable, false);
  assert.equal(poor.shortfallStroops, 1n);
  // Demo accounting can opt out; testnet default never does.
  assert.equal(planBatch(rows, { activationPerClaimStroops: 0n }).neededXlm, "6.2"); // no activation = no lock, sender reserve stays
});

test("agent plan: totals + budget cap include activation, import rejects tamper", () => {
  const p = buildAgentPlan("Sari, 3\nBudi, 2", { balanceXlm: "20" });
  assert.equal(p.ok, true);
  assert.equal(p.totals.principalXlm, "5");
  assert.equal(p.totals.activationXlm, "2.6");
  assert.equal(p.totals.neededXlm, "10.8");
  assert.equal(importAgentPlan(JSON.stringify(p)).ok, true);
  // Principal (5) under a 7 cap, needed (10.8) over it -> violation.
  const capped = buildAgentPlan("Sari, 3\nBudi, 2", { budgetCapXlm: "7" });
  assert.ok(capped.violations.some((v) => v.code === "budget-cap"));
  const tampered = structuredClone(p); tampered.totals.activationXlm = "0";
  assert.equal(importAgentPlan(JSON.stringify(tampered)).ok, false);
  assert.ok(!/code|secret|pin|link/i.test(JSON.stringify(p.envelopes)));
});

test("batch voucher v2: blob 123, code round-trips, seeds distinct per envelope", async () => {
  const env = [
    { secret: "aa".repeat(16), seed: "bb".repeat(32), code: "AAAA-BBBB-CCCC" },
    { secret: "cc".repeat(16), seed: "dd".repeat(32), code: "DDDD-EEEE-FFFF" },
  ];
  const blobs = [];
  for (const e of env) {
    const blob = await encryptPayload(packPayload(e.secret, e.seed), e.code);
    assert.equal(blob.length, 123);
    assert.deepEqual(unpackPayload(await decryptPayload(blob, e.code)),
      { secretHex: e.secret, activationSeedHex: e.seed });
    await assert.rejects(decryptPayload(blob, "ZZZZ-ZZZZ-ZZZZ"), /Wrong PIN/);
    blobs.push(blob);
  }
  assert.notEqual(blobs[0], blobs[1]);
});

test("reconcile + manifest account for activation stroops", () => {
  const env = [
    { label: "Sari", amount: "3", stroops: 30_000_000n, claimId: 9, status: "claimed",
      link: "https://x/#t.9.blob", code: "AAAA", activationTx: "f".repeat(64), activationStroops: 13_000_000 },
    { label: "Budi", amount: "2", stroops: 20_000_000n, claimId: 10, status: "open",
      link: "https://x/#t.10.blob", code: "BBBB", activationFunded: true },
    { label: "Demo", amount: "1", stroops: 10_000_000n, claimId: 1, status: "open",
      link: "https://x/#d.1.blob", code: "CCCC" },
  ];
  const r = reconcileBatch(env);
  assert.equal(r.activationXlm, "3.5"); // 1.3 new + 2.2 legacy default; demo funded none
  assert.equal(r.claimedXlm, "3"); assert.equal(r.openXlm, "3");
  const csv = batchManifestCsv(env);
  assert.ok(csv.startsWith("label,amount,asset,activation_xlm,claim_id,status,claim_link,claim_code,activation_tx,activation_address\n"));
  assert.ok(csv.includes(`Sari,3,XLM,1.3,9,claimed`));
  assert.ok(csv.includes(`Demo,1,XLM,0,1,open`));
});

test("batch wiring: v2 voucher, pending-activation reuse, history reclaim row", () => {
  const index = read("../web/index.html");
  // Single claim + batch both pack secret+activation seed.
  assert.ok(index.split("packPayload(secret,activation.seedHex)").length - 1 >= 2);
  assert.match(index, /tk-batch-activation-\$\{fp\}-\$\{e\.index\}/);
  assert.match(index, /e\.pendingActivation/);
  assert.match(index, /if\(!e\.activationFunded\)/);
  assert.match(index, /activationAddress:e\.activationAddress/);
  assert.match(index, /creates each recipient wallet — no friendbot/);
  assert.match(index, /sponsored activation included/); assert.match(index, /batch-asset/);
  assert.match(index, /data-reclaim/); // history reclaim covers batch rows too
});

test("demo batch stays v1 offline; claim friendbot only without activation", () => {
  const index = read("../web/index.html");
  assert.match(index, /if\(mode==='d'\)\{\s+const blob=await encryptSecret\(secret,e\.code\);/);
  const claim = read("../web/claim.html");
  assert.match(claim, /if\(!activation\)\{[^}]*friendbotFund/s);
  assert.match(claim, /activateRecipient\(activation,wallet,pre,claimAsset\)/);
});

test("batch preview math is the shipped planBatch (organizer sees 10.8)", () => {
  const index = read("../web/index.html");
  assert.match(index, /plan\.activationXlm\} XLM activation/);
  assert.match(index, /plan\.neededXlm\} XLM balance needed upfront/);
  assert.match(index, /does not cover \$\{plan\.neededXlm\} XLM \(envelopes \+ \$\{plan\.activationXlm\} XLM activation/);
});
