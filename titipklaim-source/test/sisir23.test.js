// SISIR23 forced-kill matrix: 20 kills, production journal code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runKillMatrix, expectedAction } from "../web/killmatrix.js";

test("kill matrix 20/20: continuity, 0 double-activation/blind-reveal/plaintext", async () => {
  const r = await runKillMatrix({ address: "G" + "B".repeat(55),
    walletSecret: "S" + "C".repeat(55), claimSecretHex: "ab".repeat(16) });
  assert.equal(r.passed, 20); assert.equal(r.total, 20);
  assert.equal(r.walletContinuity, "15/15");
  assert.equal(r.doubleActivations, 0);
  assert.equal(r.blindReveals, 0);
  assert.equal(r.plaintextLeaks, 0);
  // reveal-only exactly once in the whole matrix: committed+in-window
  assert.equal(r.rows.filter((x) => x.action === "reveal-only").length, 1);
});

test("expected contract: unknown commit never reveals, terminal deletes", () => {
  assert.equal(expectedAction("commit-submitted", "reopen-open"), "recommit-same-wallet");
  assert.equal(expectedAction("committed", "reopen-late"), "recommit-same-wallet");
  assert.equal(expectedAction("wallet", "reopen-terminal"), "delete-journal");
  assert.equal(expectedAction("activated", "reopen-claimed"), "restore-claimed");
});

test("proof page shows judge the matrix, honestly scoped", () => {
  const html = readFileSync(new URL("../web/proof.html", import.meta.url), "utf8");
  assert.match(html, /Tab-death kill matrix — 20\/20/);
  assert.match(html, /0 double-activation · 0 blind reveals ·\s+0 plaintext/);
  assert.match(html, /chain status is the only simulated input/);
});
