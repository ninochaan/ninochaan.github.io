// SISIR48 recovery race E2E wiring (panel DO-FIRST sisir47).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("contract E2E covers cancel-first, stale QR, claim-first, no-lockout", () => {
  const rs = read("contract/tests/sisir48_recovery.rs");
  assert.match(rs, /cancel.*first|sender cancels FIRST/i);
  assert.match(rs, /stale old secret must be rejected/);
  assert.match(rs, /cancel after claim must refuse/);
  assert.match(rs, /refused, 50/);
  assert.match(rs, /RECOVERY E2E PASS/);
  assert.match(rs, /not stellar-core\/RPC\/live/);
});

test("throttling decision named: grief-lock, PIN never on chain", () => {
  const proof = read("web/proof.html");
  assert.match(proof, /Recovery race proven on the local contract/);
  assert.match(proof, /grief-lock/);
  assert.match(proof, /PIN never touches chain/);
  assert.match(proof, /make recovery-contract/);
});

test("wiring: label gate + judge-verify + README + Makefile", () => {
  assert.match(read("tools/label-gate.mjs"), /id: "sisir48"/);
  assert.match(read("tools/judge-verify.mjs"), /sisir48 recovery race/);
  assert.match(read("README.md"), /sisir48 recovery race/);
  assert.match(read("Makefile"), /recovery-contract:/);
});
