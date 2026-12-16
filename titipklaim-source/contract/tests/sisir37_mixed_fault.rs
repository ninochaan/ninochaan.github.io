// SISIR37 mixed-fault replay against the REAL contract on the local
// Soroban host (soroban-sdk testutils Env) — panel DO-FIRST sisir36:
// "replay mixed-fault lawan Soroban/RPC lokal dengan oracle ledger
// independen". Honest scope: this is the local Soroban host executing
// the shipped contract code, NOT a stellar-core RPC server (no
// stellar-cli/docker in this VM) and NOT live network. What it adds
// over sisir36's simulated JS ledger: every settle/refusal below is
// decided by the actual contract + SAC token, and expected balances
// come from an INDEPENDENT oracle in this file that never reads
// contract state to build its expectation — it only records which
// terminal op it intended to succeed, then compares every account
// balance and every claim status against that ledger.
//
// Faults interleaved per seed (shuffled order): attacker commits,
// wrong-secret reveals, non-sender cancels, early refunds, duplicate
// terminal attempts (reveal+cancel+refund re-fired after settle),
// cancel-vs-reveal race order, reveal/cancel after expiry.
// One-command judge replay:
//   cargo test --test sisir37_mixed_fault -- --nocapture
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, Bytes, BytesN, Env};
use std::collections::BTreeMap;
use titipklaim_escrow::{Status, TitipKlaim, TitipKlaimClient};

fn rng(seed: &mut u64) -> u64 {
    // xorshift64*, deterministic per seed.
    let mut x = *seed;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    *seed = x;
    x.wrapping_mul(0x2545F4914F6CDD1D)
}
fn hash2(env: &Env, domain: &[u8], a: &Bytes, b: &Bytes) -> BytesN<32> {
    // Recomputed here, not imported: the oracle side re-derives the
    // canonical encodings independently of contract internals.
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

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind { Claim, Cancel, Refund }

struct Env37 {
    id: u64, kind: Kind, amount: i128,
    sender: Address, recipient: Address, secret: Bytes, nonce: u64,
}

fn run_seed(seed0: u64, n: usize) -> (usize, usize, usize, i128) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let contract_id = env.register(TitipKlaim, ());
    let client = TitipKlaimClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    let tok = token::Client::new(&env, &token_addr);
    let attacker = Address::generate(&env);
    let mut seed = seed0;

    // 4 senders, 7 recipients: pooled escrow, shared accounts, so a
    // per-claim accounting leak shows up in someone else's balance.
    let senders: Vec<Address> = (0..4).map(|_| Address::generate(&env)).collect();
    let recipients: Vec<Address> = (0..7).map(|_| Address::generate(&env)).collect();
    let mint: i128 = 10_000_000_000; // > worst-case per-sender envelope sum
    for s in &senders {
        token::StellarAssetClient::new(&env, &token_addr).mint(s, &mint);
    }

    // Oracle: expected balance delta per account, built ONLY from
    // intended-successful ops. Key = account index tag string.
    let mut oracle: BTreeMap<String, i128> = BTreeMap::new();
    let key = |a: &Address| format!("{:?}", a);
    for s in &senders { oracle.insert(key(s), mint); }
    for r in &recipients { oracle.insert(key(r), 0); }
    oracle.insert(key(&attacker), 0);
    oracle.insert(key(&contract_id), 0);
    let mut faults = 0usize;       // injected bad ops
    let mut faults_refused = 0usize;

    // Build envelopes, create in shuffled order.
    let kinds = [Kind::Claim, Kind::Cancel, Kind::Refund];
    let mut specs: Vec<(Kind, i128, usize, usize, u64)> = (0..n).map(|i| {
        (kinds[(rng(&mut seed) % 3) as usize],
         1_000_000 + (rng(&mut seed) % 90_000_000) as i128,
         i % 4, i % 7, rng(&mut seed))
    }).collect();
    // Fisher-Yates with the seeded rng.
    for i in (1..specs.len()).rev() {
        let j = (rng(&mut seed) % (i as u64 + 1)) as usize;
        specs.swap(i, j);
    }
    let mut envs: Vec<Env37> = Vec::new();
    for (kind, amount, si, ri, nonce) in specs {
        let sender = senders[si].clone();
        let recipient = recipients[ri].clone();
        let mut sb = [0u8; 16];
        for b in sb.iter_mut() { *b = (rng(&mut seed) % 256) as u8; }
        let secret = Bytes::from_slice(&env, &sb);
        // Refund cohort expires at 300; claim/cancel cohort at 5000.
        let expiry = if kind == Kind::Refund { 300 } else { 5000 };
        let id = client.create(&sender, &token_addr, &amount, &expiry,
                               &nonce, &commitment(&env, &secret, nonce));
        *oracle.get_mut(&key(&sender)).unwrap() -= amount;
        *oracle.get_mut(&key(&contract_id)).unwrap() += amount;
        envs.push(Env37 { id, kind, amount, sender, recipient, secret, nonce });
    }

    // Phase B at ledger 150: commits (real + attacker), early-refund
    // faults. Shuffled.
    env.ledger().set_sequence_number(150);
    let mut order: Vec<usize> = (0..n).collect();
    for i in (1..order.len()).rev() {
        let j = (rng(&mut seed) % (i as u64 + 1)) as usize;
        order.swap(i, j);
    }
    for &i in &order {
        let e = &envs[i];
        if e.kind == Kind::Claim {
            client.commit(&e.id, &e.recipient, &commit_hash(&env, &e.secret, &e.recipient));
            // Attacker commit with garbage hash must not block, and
            // attacker's own reveal (wrong secret) must refuse.
            let garbage = BytesN::from_array(&env, &[9u8; 32]);
            client.commit(&e.id, &attacker, &garbage);
        }
        // Early refund: always a fault before expiry.
        faults += 1;
        if client.try_refund(&e.id).is_err() { faults_refused += 1; }
    }

    // Phase C at ledger 160: settle claim/cancel cohort in shuffled
    // order with faults interleaved; refund cohort must refuse both
    // reveal-path and cancel-path settles? No: cancel before expiry
    // is legitimate — so for refund cohort we only fire faults that
    // must refuse (non-sender cancel, wrong-secret reveal), leaving
    // them Open for the expiry refund.
    env.ledger().set_sequence_number(160);
    for i in (1..order.len()).rev() {
        let j = (rng(&mut seed) % (i as u64 + 1)) as usize;
        order.swap(i, j);
    }
    let wrong_secret = Bytes::from_slice(&env, &[0xEEu8; 16]);
    for &i in &order {
        let e = &envs[i];
        // Faults first: wrong-secret reveal (needs a commit entry for
        // the caller; recipient has one only in claim cohort, attacker
        // committed garbage there), non-sender cancel.
        faults += 1;
        if client.try_cancel(&e.id, &attacker).is_err() { faults_refused += 1; }
        if e.kind == Kind::Claim {
            faults += 1;
            if client.try_reveal(&e.id, &e.recipient, &wrong_secret).is_err() {
                faults_refused += 1;
            }
            faults += 1;
            if client.try_reveal(&e.id, &attacker, &e.secret).is_err() {
                faults_refused += 1; // right secret, attacker's commit hash mismatches
            }
        }
        match e.kind {
            Kind::Claim => {
                client.reveal(&e.id, &e.recipient, &e.secret);
                *oracle.get_mut(&key(&contract_id)).unwrap() -= e.amount;
                *oracle.get_mut(&key(&e.recipient)).unwrap() += e.amount;
            }
            Kind::Cancel => {
                client.cancel(&e.id, &e.sender);
                *oracle.get_mut(&key(&contract_id)).unwrap() -= e.amount;
                *oracle.get_mut(&key(&e.sender)).unwrap() += e.amount;
            }
            Kind::Refund => {} // stays Open until expiry
        }
        if e.kind != Kind::Refund {
            // Duplicate terminal attempts: all three exits re-fired.
            for _ in 0..1 {
                faults += 3;
                if client.try_reveal(&e.id, &e.recipient, &e.secret).is_err() { faults_refused += 1; }
                if client.try_cancel(&e.id, &e.sender).is_err() { faults_refused += 1; }
                if client.try_refund(&e.id).is_err() { faults_refused += 1; }
            }
        }
    }

    // Phase D at ledger 400: refund cohort expired. Reveal/cancel
    // attempts must refuse (cancel: expired; reveal: expired/no
    // commit), refund succeeds once, duplicates refuse.
    env.ledger().set_sequence_number(400);
    for e in envs.iter().filter(|e| e.kind == Kind::Refund) {
        faults += 2;
        if client.try_cancel(&e.id, &e.sender).is_err() { faults_refused += 1; }
        if client.try_reveal(&e.id, &e.recipient, &e.secret).is_err() { faults_refused += 1; }
        client.refund(&e.id);
        *oracle.get_mut(&key(&contract_id)).unwrap() -= e.amount;
        *oracle.get_mut(&key(&e.sender)).unwrap() += e.amount;
        faults += 2;
        if client.try_refund(&e.id).is_err() { faults_refused += 1; }
        if client.try_cancel(&e.id, &e.sender).is_err() { faults_refused += 1; }
    }

    // Oracle verdict: every status, every balance, conservation.
    for e in &envs {
        let c = client.get(&e.id).expect("claim exists");
        let want = match e.kind {
            Kind::Claim => Status::Claimed,
            Kind::Cancel => Status::Cancelled,
            Kind::Refund => Status::Refunded,
        };
        assert!(c.status == want, "seed {} env {} status mismatch", seed0, e.id);
        assert_eq!(c.amount, e.amount);
        let _ = e.nonce;
    }
    let mut total: i128 = 0;
    for (a, want) in &oracle {
        total += want;
        let _ = a;
    }
    assert_eq!(total, mint * 4, "oracle conservation");
    for s in &senders {
        assert_eq!(tok.balance(s), oracle[&key(s)], "sender balance seed {}", seed0);
    }
    for r in &recipients {
        assert_eq!(tok.balance(r), oracle[&key(r)], "recipient balance seed {}", seed0);
    }
    assert_eq!(tok.balance(&attacker), 0, "attacker extracted value");
    assert_eq!(tok.balance(&contract_id), 0, "escrow not fully drained");
    assert_eq!(oracle[&key(&contract_id)], 0);
    assert_eq!(faults, faults_refused, "a fault was NOT refused");
    (n, faults, faults_refused, mint * 4)
}

#[test]
fn sisir37_mixed_fault_replay_local_soroban_independent_oracle() {
    let seeds = [20261337u64, 20261338, 20261339, 20261340, 20261341];
    let (mut envs, mut faults, mut refused, mut minted) = (0, 0, 0, 0i128);
    for s in seeds {
        let (n, f, r, m) = run_seed(s, 120);
        envs += n; faults += f; refused += r; minted += m;
        println!("seed {}: 120 envelopes settled once, faults refused {}/{}", s, r, f);
    }
    println!("TitipKlaim sisir37 mixed-fault replay (local Soroban host, real contract+SAC, independent oracle)");
    println!("envelopes {}/{} exactly one terminal | faults refused {}/{} | escrow 0 | conservation exact (minted {})",
             envs, envs, refused, faults, minted);
    println!("REPLAY PASS");
}
