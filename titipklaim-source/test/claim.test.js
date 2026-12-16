import test from "node:test";
import assert from "node:assert/strict";
import { createClaim, commitClaim, revealClaim, refundExpired, newSecret, claimLink,
         parseClaimFragment, encryptSecret, decryptSecret, claimCommit, commitment,
         xlmToStroops, COMMIT_WINDOW_LEDGERS } from "../src/claim.js";

const SENDER = "G" + "A".repeat(55), RECV = "G" + "B".repeat(55), ATTACKER = "G" + "C".repeat(55);
const secret = newSecret();
const base = () => createClaim({ id: 1, sender: SENDER, amountStroops: xlmToStroops("50"),
  expiryLedger: 1000, currentLedger: 0, secret });
const committed = (recipient = RECV, ledger = 100, s = secret) =>
  commitClaim(base(), { commitHash: claimCommit(s, recipient), recipient, ledger });

test("happy path: commit hash only, reveal after delay", () => {
  const c = revealClaim(committed(), { secret, recipient: RECV, ledger: 103 });
  assert.equal(c.status, "claimed"); assert.equal(c.recipient, RECV);
});
test("canonical commitment vector (must match Rust hash2)", () => {
  // secret = 16 zero bytes, id = 1 -> sha256(0x00*16 || ':' || u64be(1))
  assert.equal(commitment("00".repeat(16), 1),
    "76c4c727c47fc732f3764766dcc8a3e75da1f73f0ae95e24f54c4e53949fef5e");
  assert.equal(claimCommit("00".repeat(16), RECV),
    "d32cb3f4b7da14dae8eb0eb57095042c050d490ccda07a25618430a89c4f44d6");
});
test("PIN encrypts secret in link; wrong PIN fails, secret not in link", () => {
  const blob = encryptSecret(secret, "123456", 1000);
  assert.ok(!blob.includes(secret));
  assert.equal(decryptSecret(blob, "123456", 1000), secret);
  assert.throws(() => decryptSecret(blob, "999999", 1000), /wrong PIN/);
  const link = claimLink("https://example.app/", 1, blob);
  assert.deepEqual(parseClaimFragment(new URL(link).hash), { mode: "t", claimId: 1, blob });
  assert.deepEqual(parseClaimFragment(`#d.7.${blob}`), { mode: "d", claimId: 7, blob });
  assert.deepEqual(parseClaimFragment(`#7.${blob}`), { mode: "d", claimId: 7, blob }); // legacy
  assert.equal(parseClaimFragment("#x.7." + blob), null);
});
test("front-run: copier reveal to own address fails", () =>
  assert.throws(() => revealClaim(committed(), { secret, recipient: ATTACKER, ledger: 103 }), /commit step/));
test("attacker commit cannot block recipient (per-recipient commits)", () => {
  let c = commitClaim(base(), { commitHash: claimCommit(secret, ATTACKER), recipient: ATTACKER, ledger: 100 });
  c = commitClaim(c, { commitHash: claimCommit(secret, RECV), recipient: RECV, ledger: 101 });
  assert.equal(revealClaim(c, { secret, recipient: RECV, ledger: 104 }).status, "claimed");
});
test("reveal too fresh / after window rejected", () => {
  assert.throws(() => revealClaim(committed(), { secret, recipient: RECV, ledger: 101 }), /fresh/);
  assert.throws(() => revealClaim(committed(), { secret, recipient: RECV, ledger: 100 + COMMIT_WINDOW_LEDGERS + 1 }), /window/);
});
test("wrong secret rejected at reveal", () =>
  assert.throws(() => revealClaim(committed(RECV, 100, newSecret()),
    { secret: newSecret(), recipient: RECV, ledger: 103 }), /wrong secret|mismatch/));
test("double claim rejected", () => {
  const c = revealClaim(committed(), { secret, recipient: RECV, ledger: 103 });
  assert.throws(() => commitClaim(c, { commitHash: claimCommit(secret, RECV), recipient: RECV, ledger: 104 }), /not open/);
  assert.throws(() => refundExpired(c, { ledger: 2000 }), /not open/);
});
test("expired refund, early refund rejected", () => {
  assert.throws(() => refundExpired(base(), { ledger: 1000 }), /not expired/);
  assert.equal(refundExpired(base(), { ledger: 1001 }).status, "refunded");
});
test("commit too close to expiry rejected", () =>
  assert.throws(() => commitClaim(base(), { commitHash: claimCommit(secret, RECV), recipient: RECV, ledger: 999 }), /expiry/));
test("stroops: string parse, no floats, max 7dp", () => {
  assert.equal(xlmToStroops("50.5"), 505_000_000n);
  assert.equal(xlmToStroops("0.0000001"), 1n);
  assert.throws(() => xlmToStroops(50.5), /decimal string/);
  assert.throws(() => xlmToStroops("1.00000001"), /decimal string/);
  assert.throws(() => xlmToStroops("0"), /> 0/);
});
test("create validation: address, expiry window, amount", () => {
  assert.throws(() => createClaim({ id: 1, sender: "GSENDER", amountStroops: 1n, expiryLedger: 1000, currentLedger: 0, secret }), /address/);
  assert.throws(() => createClaim({ id: 1, sender: SENDER, amountStroops: 1n, expiryLedger: 5, currentLedger: 0, secret }), /too soon/);
  assert.throws(() => createClaim({ id: 1, sender: SENDER, amountStroops: 1n, expiryLedger: 999_999, currentLedger: 0, secret }), /too far/);
  assert.throws(() => createClaim({ id: 1, sender: SENDER, amountStroops: 1.5, expiryLedger: 1000, currentLedger: 0, secret }), /integer/);
});
test("garbage commit by attacker does not delay recipient; PIN must be 6 digits", () => {
  let c = commitClaim(base(), { commitHash: "ab".repeat(32), recipient: ATTACKER, ledger: 100 });
  c = commitClaim(c, { commitHash: claimCommit(secret, RECV), recipient: RECV, ledger: 100 });
  assert.equal(revealClaim(c, { secret, recipient: RECV, ledger: 103 }).status, "claimed");
  assert.throws(() => encryptSecret(secret, "1234", 1000), /6-digit PIN or a claim code/);
  const codeBlob = encryptSecret(secret, "K7QX-4M2P-9TWD", 1000);
  assert.equal(decryptSecret(codeBlob, "k7qx4m2p9twd", 1000), secret); // case/dash-insensitive
  assert.throws(() => decryptSecret(codeBlob, "K7QX-4M2P-9TWE", 1000), /wrong PIN/);
});
