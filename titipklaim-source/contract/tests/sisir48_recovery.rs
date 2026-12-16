// SISIR48 recovery-route E2E (panel DO-FIRST sisir47, unanimous):
// the sisir47 PIN-loss/copied-QR route was guidance logic; prove
// its promises against the shipped contract + SAC on the local
// Soroban host (NOT stellar-core/RPC/live):
//  A) QR+PIN leaked, sender cancels FIRST -> attacker commit+
//     reveal refused, sender refunded exact, reissue with a NEW
//     secret: stale old secret refused on the new envelope,
//     new secret claims exact (stale QR is dead).
//  B) Attacker claims FIRST (race lost, stated honestly) ->
//     sender cancel refused; the race window is the commit age.
//  C) Wrong-secret guessing does not lock out: 50 refused guesses
//     by a copied-QR holder, legit recipient still claims exact.
//     On-chain wrong-PIN throttling keyed by claim id would hand
//     that holder a grief-lock over the legit recipient, and the
//     PIN never touches chain - so no throttling is shipped;
//     stop-guessing stays client guidance (sisir47).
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
fn secret(env: &Env, seed: u8) -> Bytes {
    let mut b = [0u8; 16];
    for i in 0..16 { b[i] = seed.wrapping_add((i as u8).wrapping_mul(37)); }
    Bytes::from_slice(env, &b)
}

#[test]
fn sisir48_recovery_cancel_first_stale_qr_dead_reissue_claims() {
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
    token::StellarAssetClient::new(&env, &token_addr).mint(&sender, &(amount * 3));

    // A) Leaked QR+PIN (= leaked secret off-chain), sender cancels first.
    let old_secret = secret(&env, 0x41);
    let id = client.create(&sender, &token_addr, &amount, &5000,
                           &111, &commitment(&env, &old_secret, 111));
    // Attacker even commits first; cancel still wins before reveal.
    client.commit(&id, &attacker, &commit_hash(&env, &old_secret, &attacker));
    env.ledger().set_sequence_number(103);
    client.cancel(&id, &sender);
    assert!(client.get(&id).unwrap().status == Status::Cancelled);
    assert_eq!(tok.balance(&sender), amount * 3);
    assert!(client.try_reveal(&id, &attacker, &old_secret).is_err(),
            "stale leaked secret must not claim a cancelled envelope");
    assert_eq!(tok.balance(&attacker), 0);

    // Reissue: new envelope, new secret (new PIN off-chain).
    let new_secret = secret(&env, 0x97);
    let id2 = client.create(&sender, &token_addr, &amount, &5000,
                            &222, &commitment(&env, &new_secret, 222));
    // Stale QR: attacker replays the OLD secret on the NEW envelope.
    client.commit(&id2, &attacker, &commit_hash(&env, &old_secret, &attacker));
    env.ledger().set_sequence_number(106);
    assert!(client.try_reveal(&id2, &attacker, &old_secret).is_err(),
            "stale old secret must be rejected on reissued envelope");
    assert_eq!(tok.balance(&attacker), 0);
    // Legit recipient with the new secret claims exact.
    client.commit(&id2, &recipient, &commit_hash(&env, &new_secret, &recipient));
    env.ledger().set_sequence_number(108);
    client.reveal(&id2, &recipient, &new_secret);
    assert_eq!(tok.balance(&recipient), amount);
    assert!(client.get(&id2).unwrap().status == Status::Claimed);

    // B) Race lost honestly: attacker reveals first, cancel refused.
    let s3 = secret(&env, 0x13);
    let id3 = client.create(&sender, &token_addr, &amount, &5000,
                            &333, &commitment(&env, &s3, 333));
    client.commit(&id3, &attacker, &commit_hash(&env, &s3, &attacker));
    env.ledger().set_sequence_number(111);
    client.reveal(&id3, &attacker, &s3);
    assert_eq!(tok.balance(&attacker), amount);
    assert!(client.try_cancel(&id3, &sender).is_err(),
            "cancel after claim must refuse - race window is real");

    // C) No lockout grief: 50 wrong guesses, legit still claims.
    let s4 = secret(&env, 0x5c);
    token::StellarAssetClient::new(&env, &token_addr).mint(&sender, &amount);
    let id4 = client.create(&sender, &token_addr, &amount, &5000,
                            &444, &commitment(&env, &s4, 444));
    let mut refused = 0;
    for i in 0..50u8 {
        let guess = secret(&env, i);
        client.commit(&id4, &attacker, &commit_hash(&env, &guess, &attacker));
        env.ledger().set_sequence_number(114 + (i as u32) * 3);
        if client.try_reveal(&id4, &attacker, &guess).is_err() { refused += 1; }
    }
    assert_eq!(refused, 50);
    let now = env.ledger().sequence();
    client.commit(&id4, &recipient, &commit_hash(&env, &s4, &recipient));
    env.ledger().set_sequence_number(now + 2);
    client.reveal(&id4, &recipient, &s4);
    assert_eq!(tok.balance(&recipient), amount * 2);
    assert_eq!(tok.balance(&contract_id), 0);
    println!("TitipKlaim sisir48 recovery E2E (local Soroban host, real contract+SAC, not stellar-core/RPC/live)");
    println!("cancel-first: attacker refused, sender exact, stale old secret refused on reissue, new secret exact | claim-first race: cancel refused (window named) | 50 wrong guesses refused, legit claims exact, no lockout grief | escrow 0");
    println!("RECOVERY E2E PASS");
}
