// Sisir65: enumerated/bulleted batch paste. Before (measured):
// "1. Ibu Sari, 50 XLM" label kept the "1." -- voucher polluted and
// fingerprint differed from the same list unnumbered, bypassing the
// retry/resume double-fund guard by renumbering. After: marker
// stripped (explicit delimiter + letter in rest), numbered == plain
// fingerprint, bare-numeral/address labels untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBatchList, batchFingerprint } from "../web/batch.js";
import { buildAgentPlan } from "../web/agent.js";

test("numbered paste parses clean, fingerprint = plain list", () => {
  const n = parseBatchList("1. Ibu Sari, 50 XLM\n2) Budi, 25 XLM\n[3] Cici, 10", "XLM");
  assert.deepEqual(n.errors, []);
  assert.deepEqual(n.rows.map((r) => r.label), ["Ibu Sari", "Budi", "Cici"]);
  const p = parseBatchList("Ibu Sari,50\nBudi,25\nCici,10", "XLM");
  assert.equal(batchFingerprint(n.rows, "XLM"), batchFingerprint(p.rows, "XLM"));
});
test("bulleted paste parses clean", () => {
  const r = parseBatchList("- Ibu Sari, 50\n* Budi, 25\n• Cici, 10", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => x.label), ["Ibu Sari", "Budi", "Cici"]);
});
test("legit numeric-leading labels untouched (panel)", () => {
  const r = parseBatchList("12 Jalan Melati, 50\n100, 25", "XLM");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => x.label), ["12 Jalan Melati", "100"]);
});
test("agent plan numbered list round-trips clean labels", () => {
  const plan = buildAgentPlan("1. Ibu Sari, 50 XLM\n2. Budi, 25 XLM", { asset: "XLM" });
  assert.equal(plan.ok, true, JSON.stringify(plan.violations));
  assert.deepEqual(plan.envelopes.map((e) => e.label), ["Ibu Sari", "Budi"]);
});
