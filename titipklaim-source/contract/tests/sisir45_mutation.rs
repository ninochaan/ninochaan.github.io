// SISIR45 mutation oracle (panel DO-FIRST sisir44: "mutation-test
// contract/oracle - seeded payout/auth/replay bug must be caught").
// Deterministic guard scenarios with exact-balance invariants. The
// shipped contract must PASS this file; tools/mutation-check.mjs
// seeds one bug at a time into a COPY of src/lib.rs (payout skim,
// cancel-auth skip, replay allowed, early refund, commit-age zero,
// wrong-secret accepted, reveal-after-expiry, zero-amount create)
// and each mutant must FAIL here (killed). Local Soroban host,
// shipped contract + SAC, labelled NOT stellar-core/RPC/live.
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, Bytes, BytesN, Env};
use titipklaim_escrow::{Status, TitipKlaim, TitipKlaimClient};

fn hash2(env: &Env, domain: &[u8], a: &Bytes, b: &Bytes) -> BytesN<32> {
    let mut buf = Bytes::from_slice(env, domain);
    buf.append(a);
    buf.append(&Bytes::from_slice(env, b":"));
    buf.append(b);
    env.crypto().sha256(&buf).into()
}
fn commitment(env: &Env, secret: &Bytes, nonce: u64) -> BytesN<32> {
    hash2(env, b"titipklaim/commitment/v2:", secret,
          &Bytes::from_slice(env, &nonce.to_be_bytes()))
}
fn commit_hash(env: &Env, secret: &Bytes, recipient: &Address) -> BytesN<32> {
    let mut buf = [0u8; 56];
    recipient.to_string().copy_into_slice(&mut buf);
    hash2(env, b"titipklaim/commit/v2:", secret, &Bytes::from_slice(env, &buf))
}

struct Fx {
    env: Env, client: TitipKlaimClient<'static>, token: Address,
    cid: Address, sender: Address, recipient: Address, attacker: Address,
    secret: Bytes,
}
fn setup() -> Fx {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let cid = env.register(TitipKlaim, ());
    let client = TitipKlaimClient::new(&env, &cid);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = sac.address();
    let sender = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token).mint(&sender, &1_000_000);
    Fx { recipient: Address::generate(&env),
         attacker: Address::generate(&env),
         secret: Bytes::from_slice(&env, &[7u8; 16]),
         env, client, token, cid, sender }
}
impl Fx {
    fn bal(&self, a: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(a)
    }
    fn create(&self, amount: i128, expiry: u32, nonce: u64) -> u64 {
        self.client.create(&self.sender, &self.token, &amount, &expiry,
                           &nonce, &commitment(&self.env, &self.secret, nonce))
    }
    fn commit(&self, id: u64, who: &Address) {
        self.client.commit(&id, who,
                           &commit_hash(&self.env, &self.secret, who));
    }
}

#[test]
fn sisir45_mutation_oracle_exact_payout_and_replay() {
    let f = setup();
    let id = f.create(500, 1000, 42);
    // Pooled twin (sisir45 survivor fix): with a lone claim the
    // replay mutant still failed on empty-escrow transfer, hiding
    // the bug. The twin's 300 makes a replay payout fundable - and
    // therefore observable - if terminal status is ignored.
    let twin = f.create(700, 1000, 43);
    assert_eq!(f.bal(&f.cid), 1200, "escrow holds both exact amounts");
    f.commit(id, &f.recipient);
    f.env.ledger().set_sequence_number(103);
    f.client.reveal(&id, &f.recipient, &f.secret);
    // Payout-skim mutant (amount-1) dies here: exact principal only.
    assert_eq!(f.bal(&f.recipient), 500, "exact payout, no skim");
    assert_eq!(f.bal(&f.cid), 700, "twin escrow untouched");
    assert_eq!(f.bal(&f.sender), 998_800, "sender debited exactly 500+700");
    // Replay mutant (status check dropped) dies here.
    assert!(f.client.try_reveal(&id, &f.recipient, &f.secret).is_err(),
            "replay reveal refused");
    assert!(f.client.try_cancel(&id, &f.sender).is_err(),
            "cancel after claim refused");
    f.env.ledger().set_sequence_number(2000);
    assert!(f.client.try_refund(&id).is_err(), "refund after claim refused");
    assert_eq!(f.bal(&f.recipient), 500, "exactly once");
    assert_eq!(f.bal(&f.cid), 700, "replay did not drain the twin");
    assert!(f.client.get(&twin).unwrap().status == Status::Open);
}

#[test]
fn sisir45_mutation_oracle_auth_and_early_refund() {
    let f = setup();
    let id = f.create(500, 1000, 42);
    // Cancel-auth mutant dies here: non-sender cancel must refuse
    // even though funds would return to the sender.
    assert!(f.client.try_cancel(&id, &f.attacker).is_err(),
            "non-sender cancel refused");
    assert!(f.client.try_cancel(&id, &f.recipient).is_err(),
            "recipient cancel refused");
    // Early-refund mutant dies here.
    assert!(f.client.try_refund(&id).is_err(), "early refund refused");
    f.env.ledger().set_sequence_number(1000);
    assert!(f.client.try_refund(&id).is_err(), "refund AT expiry refused");
    assert_eq!(f.bal(&f.cid), 500, "escrow intact after refusals");
    assert!(f.client.get(&id).unwrap().status == Status::Open);
    f.env.ledger().set_sequence_number(1001);
    f.client.refund(&id);
    assert_eq!(f.bal(&f.sender), 1_000_000, "refund exact to sender");
    assert_eq!(f.bal(&f.attacker), 0, "attacker zero");
}

#[test]
fn sisir45_mutation_oracle_commit_age_and_secret() {
    let f = setup();
    let id = f.create(500, 1000, 42);
    // Copied-secret front-run: attacker commits the real secret
    // bound to themselves and reveals same-ledger. Commit-age-zero
    // mutant dies here (MIN_COMMIT_AGE must refuse age 0 and 1).
    f.commit(id, &f.attacker);
    assert!(f.client.try_reveal(&id, &f.attacker, &f.secret).is_err(),
            "same-ledger copied-secret reveal refused");
    f.env.ledger().set_sequence_number(101);
    assert!(f.client.try_reveal(&id, &f.attacker, &f.secret).is_err(),
            "age-1 reveal refused");
    // Wrong-secret mutant dies here (sisir45 survivor fix): the
    // attacker commits their GUESSED secret bound to themselves, so
    // the commit-hash check passes and only the commitment check
    // can refuse the reveal. (Revealing a wrong secret against a
    // right-secret commit fails commit-hash either way and hid it.)
    let wrong = Bytes::from_slice(&f.env, &[9u8; 16]);
    f.client.commit(&id, &f.attacker,
                    &commit_hash(&f.env, &wrong, &f.attacker));
    f.commit(id, &f.recipient);
    f.env.ledger().set_sequence_number(104);
    assert!(f.client.try_reveal(&id, &f.attacker, &wrong).is_err(),
            "guessed secret refused by commitment");
    assert!(f.client.try_reveal(&id, &f.recipient, &wrong).is_err(),
            "wrong secret refused");
    assert_eq!(f.bal(&f.attacker), 0, "attacker zero");
    assert_eq!(f.bal(&f.cid), 500, "escrow intact");
    // Legit path still works after the attacks (no lockout).
    f.client.reveal(&id, &f.recipient, &f.secret);
    assert_eq!(f.bal(&f.recipient), 500, "legit exact claim after attacks");
}

#[test]
fn sisir45_mutation_oracle_expiry_and_amount_guards() {
    let f = setup();
    // Zero-amount mutant dies here.
    let c = commitment(&f.env, &f.secret, 42);
    assert!(f.client.try_create(&f.sender, &f.token, &0, &1000, &42, &c)
            .is_err(), "zero amount refused");
    assert!(f.client.try_create(&f.sender, &f.token, &-5, &1000, &42, &c)
            .is_err(), "negative amount refused");
    // Reveal-after-expiry mutant dies here: aged commit, expiry
    // passed, refund path owns the principal.
    let id = f.create(500, 112, 42);
    f.env.ledger().set_sequence_number(110);
    f.commit(id, &f.recipient);
    f.env.ledger().set_sequence_number(113);
    assert!(f.client.try_reveal(&id, &f.recipient, &f.secret).is_err(),
            "reveal after expiry refused");
    f.client.refund(&id);
    assert_eq!(f.bal(&f.sender), 1_000_000, "sender whole via refund");
    assert_eq!(f.bal(&f.recipient), 0, "late reveal pays nothing");
    assert_eq!(f.bal(&f.cid), 0, "escrow drained");
}
