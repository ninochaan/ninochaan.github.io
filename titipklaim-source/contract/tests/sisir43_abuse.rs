// SISIR43 contract-level abuse execution (panel DO-FIRST sisir42:
// connect the sisir42 PIN/QR abuse corpus to local Soroban execution
// — authorisation/balance/refund end to end). Runs the SHIPPED
// contract + SAC token on the local Soroban host (soroban-sdk
// testutils Env). Honest scope: local host, NOT stellar-core RPC,
// NOT live network. The PIN never touches chain (it encrypts the
// secret off-chain), so on-chain abuse = secret guessing, copied-
// secret front-running, commit griefing, truncated/extended secret,
// replay after settle. Every attack below must refuse with balances
// unchanged, and the legit recipient must still claim afterwards
// (no lockout grief). One-command judge replay:
//   cargo test --test sisir43_abuse -- --nocapture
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

#[test]
fn sisir43_abuse_guessing_frontrun_grief_all_refused_legit_claims() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let contract_id = env.register(TitipKlaim, ());
    let client = TitipKlaimClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    let tok = token::Client::new(&env, &token_addr);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let attacker = Address::generate(&env);
    let amount: i128 = 25_000_000;
    token::StellarAssetClient::new(&env, &token_addr)
        .mint(&sender, &amount);

    // Deterministic 16-byte secret (test fixture, not a real secret).
    let secret = Bytes::from_slice(&env,
        &[0x53, 0x69, 0x73, 0x69, 0x72, 0x34, 0x33, 0x21,
          0x9a, 0x4c, 0x77, 0x02, 0xbe, 0x18, 0xd0, 0x6f]);
    let nonce: u64 = 424242;
    let id = client.create(&sender, &token_addr, &amount, &5000,
                           &nonce, &commitment(&env, &secret, nonce));
    assert_eq!(tok.balance(&contract_id), amount);
    assert_eq!(tok.balance(&sender), 0);

    let mut attacks = 0usize;
    let mut refused = 0usize;

    // 1) Secret-guessing brute force: 200 guessed secrets, each with
    //    a correctly-formed attacker-bound commit (re-commit each
    //    round, aged past MIN_COMMIT_AGE). All must refuse.
    env.ledger().set_sequence_number(150);
    for i in 0..200u32 {
        let mut g = [0u8; 16];
        g[0..4].copy_from_slice(&i.to_be_bytes());
        g[4] = 0xaa; g[15] = 0x55;
        let guess = Bytes::from_slice(&env, &g);
        client.commit(&id, &attacker, &commit_hash(&env, &guess, &attacker));
        env.ledger().set_sequence_number(150 + i * 3 + 2);
        attacks += 1;
        if client.try_reveal(&id, &attacker, &guess).is_err() { refused += 1; }
    }
    assert_eq!(tok.balance(&attacker), 0);
    assert_eq!(tok.balance(&contract_id), amount);

    // 2) Truncated / extended / empty secret reveals by the real
    //    recipient (valid commit in place) must refuse.
    let now = env.ledger().sequence();
    client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
    env.ledger().set_sequence_number(now + 2);
    let trunc = Bytes::from_slice(&env,
        &[0x53, 0x69, 0x73, 0x69, 0x72, 0x34, 0x33, 0x21,
          0x9a, 0x4c, 0x77, 0x02, 0xbe, 0x18, 0xd0]);
    let mut ext = [0u8; 17];
    ext[..16].copy_from_slice(&[0x53, 0x69, 0x73, 0x69, 0x72, 0x34,
        0x33, 0x21, 0x9a, 0x4c, 0x77, 0x02, 0xbe, 0x18, 0xd0, 0x6f]);
    for bad in [trunc, Bytes::from_slice(&env, &ext),
                Bytes::from_slice(&env, &[])] {
        attacks += 1;
        if client.try_reveal(&id, &recipient, &bad).is_err() { refused += 1; }
    }

    // 3) Copied-secret front-run: attacker learns the real secret
    //    (e.g. from a pending reveal) and commits bound to himself,
    //    then reveals same-ledger and +1 ledger. MIN_COMMIT_AGE must
    //    refuse both; the victim's older commit then wins.
    let now = env.ledger().sequence();
    client.commit(&id, &attacker, &commit_hash(&env, &secret, &attacker));
    attacks += 1;
    if client.try_reveal(&id, &attacker, &secret).is_err() { refused += 1; }
    env.ledger().set_sequence_number(now + 1);
    attacks += 1;
    if client.try_reveal(&id, &attacker, &secret).is_err() { refused += 1; }
    assert_eq!(tok.balance(&attacker), 0);

    // 4) Commit griefing: attacker overwrites his own commit 50x and
    //    fires non-sender cancel + early refund; victim unaffected.
    for _ in 0..50 {
        client.commit(&id, &attacker,
                      &BytesN::from_array(&env, &[7u8; 32]));
    }
    attacks += 2;
    if client.try_cancel(&id, &attacker).is_err() { refused += 1; }
    if client.try_refund(&id).is_err() { refused += 1; }

    // Legit claim still lands after all abuse (no lockout): victim
    // re-commits fresh, ages 2 ledgers, reveals, exact amount.
    let now = env.ledger().sequence();
    client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
    env.ledger().set_sequence_number(now + 2);
    client.reveal(&id, &recipient, &secret);
    assert_eq!(tok.balance(&recipient), amount);
    assert_eq!(tok.balance(&contract_id), 0);
    assert!(client.get(&id).unwrap().status == Status::Claimed);

    // 5) Replay after settle: reveal again, cancel, refund — refused.
    attacks += 3;
    if client.try_reveal(&id, &recipient, &secret).is_err() { refused += 1; }
    if client.try_cancel(&id, &sender).is_err() { refused += 1; }
    if client.try_refund(&id).is_err() { refused += 1; }

    assert_eq!(attacks, refused, "an attack was NOT refused");
    assert_eq!(tok.balance(&attacker), 0);
    println!("TitipKlaim sisir43 abuse (local Soroban host, real contract+SAC, not stellar-core/RPC/live)");
    println!("attacks refused {}/{} (200 guesses, trunc/ext/empty, front-run x2, grief cancel/refund, replay x3) | attacker 0 | recipient {} exact | escrow 0",
             refused, attacks, amount);
    println!("ABUSE REPLAY PASS");
}
