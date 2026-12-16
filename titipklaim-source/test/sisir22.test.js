// SISIR22 resumable sponsored claim: journal encrypted with claim
// secret, resume decision matrix, claim.html wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeJournal, parseJournal, openJournal, resumeDecision, resumeKey }
  from "../web/resume.js";

const ADDR = "G" + "B".repeat(55), WSECRET = "S" + "C".repeat(55);
const CLAIM_SECRET = "ab".repeat(16);
const mk = (stage, extra = {}) => makeJournal({ mode: "v", claimId: 7,
  address: ADDR, walletSecret: WSECRET, claimSecretHex: CLAIM_SECRET,
  stage, ...extra });

test("journal: wallet secret only encrypted, opens with claim secret, not PIN/other", async () => {
  const j = await mk("committed", { commitLedger: 500 });
  const stored = JSON.stringify(j);
  assert.ok(!stored.includes(WSECRET) && !stored.includes(CLAIM_SECRET));
  assert.equal(await openJournal(j, CLAIM_SECRET), WSECRET);
  await assert.rejects(openJournal(j, "cd".repeat(16)));
  await assert.rejects(openJournal(j, "654321")); // PIN alone never opens it
  assert.equal(resumeKey("v", 7), "tk-resume-v-7");
});

test("parseJournal: corrupt/foreign/mismatched read as absent", async () => {
  const j = await mk("wallet");
  assert.equal(parseJournal(JSON.stringify(j), "v", 7).stage, "wallet");
  assert.equal(parseJournal(JSON.stringify(j), "t", 7), null);
  assert.equal(parseJournal(JSON.stringify(j), "v", 8), null);
  assert.equal(parseJournal("{nope", "v", 7), null);
  assert.equal(parseJournal(JSON.stringify({ ...j, stage: "hacked" }), "v", 7), null);
  assert.equal(parseJournal(JSON.stringify({ ...j, address: "x" }), "v", 7), null);
  await assert.rejects(mk("bogus-stage"));
});

test("resumeDecision: reveal-only inside window, recommit past it / unknown landing", async () => {
  const committed = parseJournal(JSON.stringify(
    await mk("committed", { commitLedger: 500 })), "v", 7);
  const d = resumeDecision({ status: "open", journal: committed,
    nowLedger: 550, expiryLedger: 1000 });
  assert.equal(d.action, "reveal-only"); assert.equal(d.skipActivation, true);
  assert.equal(d.waitUntilLedger, 502);
  assert.equal(resumeDecision({ status: "open", journal: committed,
    nowLedger: 601, expiryLedger: 1000 }).action, "recommit-same-wallet");
  const submitted = parseJournal(JSON.stringify(
    await mk("commit-submitted")), "v", 7);
  const d2 = resumeDecision({ status: "open", journal: submitted,
    nowLedger: 550, expiryLedger: 1000 });
  assert.equal(d2.action, "recommit-same-wallet");
  assert.equal(d2.reason, "commit-landing-unknown"); // never reveal blind
});

test("resumeDecision: claimed restores, terminal deletes, fresh without journal", async () => {
  const j = parseJournal(JSON.stringify(await mk("reveal-submitted")), "v", 7);
  assert.equal(resumeDecision({ status: "claimed", journal: j,
    nowLedger: 550, expiryLedger: 1000 }).action, "restore-claimed");
  for (const st of ["refunded", "cancelled"])
    assert.equal(resumeDecision({ status: st, journal: j,
      nowLedger: 550, expiryLedger: 1000 }).action, "delete-journal");
  assert.equal(resumeDecision({ status: "open", journal: null,
    nowLedger: 550, expiryLedger: 1000 }).action, "fresh");
  const act = parseJournal(JSON.stringify(await mk("activated")), "v", 7);
  assert.equal(resumeDecision({ status: "open", journal: act,
    nowLedger: 550, expiryLedger: 1000 }).action, "resume-same-wallet");
});

test("claim.html wiring: journal at every stage, banner, restore, delete on backup", () => {
  const html = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
  for (const stage of ["'wallet'", "'activated'", "'commit-submitted'",
      "'committed'", "'reveal-submitted'"])
    assert.ok(html.includes(`saveJournal(${stage}`) ||
      html.includes(`saveJournal(journal?.stage`), stage);
  assert.match(html, /Unfinished claim on this device/);
  assert.match(html, /resume-restore/);
  assert.match(html, /reveal-only/);
  assert.match(html, /if\(e\.target\.checked\)clearJournal\(\)/);
  assert.ok(!/localStorage\.setItem\(`tk-claim-/.test(html),
    "wallet secret never plaintext in localStorage");
});
