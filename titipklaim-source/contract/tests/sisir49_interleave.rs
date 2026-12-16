// SISIR49 recovery interleaving fuzz (panel DO-FIRST sisir48,
// astra+sol+Nousai unanimous): sisir48 proved three hand-ordered
// recovery races; sisir44 fuzzed generic claim/cancel/refund but
// with no reissue generations and an attacker who never knew a
// secret. Here every logical payment may pass through several
// envelope GENERATIONS (gen0 QR+PIN leaked to the attacker in
// ~70% of payments; sender cancels/refunds, then reissues with a
// fresh secret the attacker never learns), and ops interleave in
// pseudo-random order across payments: commit/reveal by legit
// recipient, leaked-secret attacker, or sender, with current /
// stale (previous-generation) / wrong secrets; cancel by sender
// or wrong actor; refund early/late; reissue; ledger advance.
// An independent model predicts every success/refusal BEFORE the
// call; invariants after EVERY op:
//   I1 escrow == sum of amounts of generations the model says Open
//   I2 conservation: escrow + all actor balances == total minted
//   I3 per logical payment at most ONE claimed generation ever,
//      and no generation is created after a claim (reissue only
//      after cancel/refund - the route guard, counted when the
//      fuzz tries to reissue a claimed payment)
//   I4 attacker can only ever claim a leaked gen0 (race window);
//      stale-secret reveals on newer generations always refuse
//   I5 terminal monotonic: model status == contract status, all
//      generations, after every op
// Race outcomes on leaked gen0 are counted, not hidden: attacker
// first vs sender cancel first vs legit first vs expiry refund.
// Local Soroban host, shipped contract + SAC, labelled NOT
// stellar-core/RPC/live. Judge replay: make interleave-contract
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, Bytes, BytesN, Env};
use titipklaim_escrow::{Status, TitipKlaim, TitipKlaimClient};

fn rng(seed: &mut u64) -> u64 {
    let mut x = *seed;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    *seed = x;
    x.wrapping_mul(0x2545F4914F6CDD1D)
}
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

#[derive(Clone, Copy, PartialEq, Debug)]
enum MStatus { Open, Claimed, Refunded, Cancelled }
struct Gen {
    id: u64, secret: [u8; 16], expiry: u32, status: MStatus,
    // per-actor commit: (actor, ledger, secret used)
    commits: Vec<(usize, u32, [u8; 16])>,
}
struct Payment {
    sender: usize, recipient: usize, amount: i128, leaked: bool,
    gens: Vec<Gen>, claimed_by: Option<usize>,
}
#[derive(Default)]
struct Counts {
    ops: usize, succeeded: usize, refused: usize, invariant_checks: usize,
    payments: usize, generations: usize, reissues: usize,
    reissue_after_claim_blocked: usize,
    race_attacker_first: usize, race_cancel_first: usize,
    race_legit_first: usize, race_refund: usize,
    stale_reveal_attempts: usize, stale_reveal_refused: usize,
    wrong_guess_refused: usize, legit_claims_after_reissue: usize,
    attacker_claims: usize, legit_claims: usize,
    transcript_hash: u64,
    transcript_bytes: Vec<u8>,
}

fn run_seed(seed0: u64, ops: usize, c: &mut Counts) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let contract_id = env.register(TitipKlaim, ());
    let client = TitipKlaimClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    let tok = token::Client::new(&env, &token_addr);
    // actors: 0..2 senders, 3..5 recipients, 6 attacker
    let actors: Vec<Address> = (0..7).map(|_| Address::generate(&env)).collect();
    let mint: i128 = 1_000_000_000;
    for i in 0..3 {
        token::StellarAssetClient::new(&env, &token_addr)
            .mint(&actors[i], &mint);
    }
    let total_minted = mint * 3;
    let mut seed = seed0;
    let mut pays: Vec<Payment> = Vec::new();

    let check = |pays: &Vec<Payment>, c: &mut Counts| {
        let open_sum: i128 = pays.iter().flat_map(|p| p.gens.iter()
            .filter(|g| g.status == MStatus::Open)
            .map(move |_| p.amount)).sum();
        assert_eq!(tok.balance(&contract_id), open_sum, "I1 escrow");
        let actor_sum: i128 = actors.iter().map(|a| tok.balance(a)).sum();
        assert_eq!(actor_sum + tok.balance(&contract_id), total_minted,
                   "I2 conservation");
        for p in pays {
            let claimed = p.gens.iter()
                .filter(|g| g.status == MStatus::Claimed).count();
            assert!(claimed <= 1, "I3 double claim across generations");
            if claimed == 1 {
                assert_eq!(p.gens.last().unwrap().status, MStatus::Claimed,
                           "I3 generation created after claim");
            }
            for (gi, g) in p.gens.iter().enumerate() {
                if g.status == MStatus::Claimed && p.claimed_by == Some(6) {
                    assert!(gi == 0 && p.leaked,
                            "I4 attacker claimed non-leaked/newer gen");
                }
                let on_chain = client.get(&g.id).unwrap().status;
                let want = match g.status {
                    MStatus::Open => Status::Open,
                    MStatus::Claimed => Status::Claimed,
                    MStatus::Refunded => Status::Refunded,
                    MStatus::Cancelled => Status::Cancelled,
                };
                assert!(on_chain == want, "I5 model != contract");
            }
        }
        c.invariant_checks += 1;
        // sisir50 seed-to-transcript: FNV-1a over the model state
        // after every op (amounts + statuses, never addresses), so
        // a reviewer replays the fixed seeds and diffs one hash.
        let mut h = if c.transcript_hash == 0 { 0xcbf29ce484222325u64 }
                    else { c.transcript_hash };
        for p in pays {
            for g in &p.gens {
                for b in p.amount.to_be_bytes().iter()
                    .chain(core::iter::once(&(g.status as u8))) {
                    h ^= *b as u64;
                    h = h.wrapping_mul(0x100000001b3);
                    // sisir51: same canonical bytes kept for SHA-256
                    c.transcript_bytes.push(*b);
                }
            }
        }
        c.transcript_hash = h;
    };

    let new_secret = |seed: &mut u64| -> [u8; 16] {
        let mut s = [0u8; 16];
        s[..8].copy_from_slice(&rng(seed).to_be_bytes());
        s[8..].copy_from_slice(&rng(seed).to_be_bytes());
        s
    };

    for _ in 0..ops {
        c.ops += 1;
        let now = env.ledger().sequence();
        let roll = rng(&mut seed) % 100;
        if pays.is_empty() || (roll < 10 && pays.len() < 14) {
            let sender = (rng(&mut seed) % 3) as usize;
            let recipient = 3 + (rng(&mut seed) % 3) as usize;
            let amount: i128 = 1_000_000 + (rng(&mut seed) % 40) as i128 * 137_000;
            let expiry = now + 60 + (rng(&mut seed) % 140) as u32;
            let secret = new_secret(&mut seed);
            let nonce = rng(&mut seed);
            let sb = Bytes::from_slice(&env, &secret);
            let id = client.create(&actors[sender], &token_addr, &amount,
                                   &expiry, &nonce,
                                   &commitment(&env, &sb, nonce));
            pays.push(Payment { sender, recipient, amount,
                leaked: rng(&mut seed) % 100 < 70,
                gens: vec![Gen { id, secret, expiry,
                                 status: MStatus::Open, commits: vec![] }],
                claimed_by: None });
            c.payments += 1; c.generations += 1; c.succeeded += 1;
            check(&pays, c);
            continue;
        }
        let pi = (rng(&mut seed) as usize) % pays.len();
        // bias to the latest generation; sometimes poke an old one
        let ng = pays[pi].gens.len();
        let gi = if rng(&mut seed) % 100 < 75 { ng - 1 }
                 else { (rng(&mut seed) as usize) % ng };
        match roll {
            10..=34 => { // commit
                let actor = [pays[pi].recipient, 6, pays[pi].sender]
                    [(rng(&mut seed) % 3) as usize];
                let kind = rng(&mut seed) % 100;
                let secret = if kind < 60 {
                    // current secret if the actor can know it
                    if actor == 6 && !(gi == 0 && pays[pi].leaked) {
                        new_secret(&mut seed) // attacker guessing
                    } else { pays[pi].gens[gi].secret }
                } else if kind < 80 && gi > 0 {
                    pays[pi].gens[gi - 1].secret // stale QR replay
                } else { new_secret(&mut seed) };
                let g = &pays[pi].gens[gi];
                let predict = g.status == MStatus::Open
                    && now.saturating_add(2) <= g.expiry;
                let sb = Bytes::from_slice(&env, &secret);
                let res = client.try_commit(&g.id, &actors[actor],
                    &commit_hash(&env, &sb, &actors[actor]));
                assert_eq!(res.is_ok(), predict, "commit prediction");
                if predict {
                    let g = &mut pays[pi].gens[gi];
                    g.commits.retain(|(a, _, _)| *a != actor);
                    g.commits.push((actor, now, secret));
                    c.succeeded += 1;
                } else { c.refused += 1; }
            }
            35..=59 => { // reveal
                // bias: mature commit with its own secret
                let mature: Vec<(usize, [u8; 16])> = pays[pi].gens[gi]
                    .commits.iter()
                    .filter(|(_, l, _)| now >= l + 2 && now <= l + 100)
                    .map(|(a, _, s)| (*a, *s)).collect();
                let (actor, secret) = if !mature.is_empty()
                        && rng(&mut seed) % 100 < 70 {
                    mature[(rng(&mut seed) as usize) % mature.len()]
                } else {
                    let actor = [pays[pi].recipient, 6, pays[pi].sender]
                        [(rng(&mut seed) % 3) as usize];
                    let secret = if gi > 0 && rng(&mut seed) % 100 < 50 {
                        pays[pi].gens[gi - 1].secret
                    } else if actor == 6 && !(gi == 0 && pays[pi].leaked) {
                        new_secret(&mut seed)
                    } else { pays[pi].gens[gi].secret };
                    (actor, secret)
                };
                let g = &pays[pi].gens[gi];
                let commit = g.commits.iter().find(|(a, _, _)| *a == actor);
                let predict = g.status == MStatus::Open && now <= g.expiry
                    && secret == g.secret
                    && commit.map_or(false, |(_, l, s)|
                        *s == secret && now >= l + 2 && now <= l + 100);
                let stale = gi > 0 && secret == pays[pi].gens[gi - 1].secret;
                if stale { c.stale_reveal_attempts += 1; }
                let sb = Bytes::from_slice(&env, &secret);
                let res = client.try_reveal(&g.id, &actors[actor], &sb);
                assert_eq!(res.is_ok(), predict, "reveal prediction");
                if predict {
                    let leaked0 = gi == 0 && pays[pi].leaked;
                    pays[pi].gens[gi].status = MStatus::Claimed;
                    pays[pi].claimed_by = Some(actor);
                    if actor == 6 {
                        c.attacker_claims += 1;
                        if leaked0 { c.race_attacker_first += 1; }
                    } else {
                        c.legit_claims += 1;
                        if leaked0 { c.race_legit_first += 1; }
                        if gi > 0 { c.legit_claims_after_reissue += 1; }
                    }
                    c.succeeded += 1;
                } else {
                    c.refused += 1;
                    if stale { c.stale_reveal_refused += 1; }
                    if secret != pays[pi].gens[gi].secret {
                        c.wrong_guess_refused += 1;
                    }
                }
            }
            60..=74 => { // cancel (sender mostly, sometimes wrong actor)
                let actor = if rng(&mut seed) % 100 < 80 {
                    pays[pi].sender
                } else { (rng(&mut seed) % 7) as usize };
                let g = &pays[pi].gens[gi];
                let predict = g.status == MStatus::Open
                    && actor == pays[pi].sender && now <= g.expiry;
                let res = client.try_cancel(&g.id, &actors[actor]);
                assert_eq!(res.is_ok(), predict, "cancel prediction");
                if predict {
                    if gi == 0 && pays[pi].leaked {
                        c.race_cancel_first += 1;
                    }
                    pays[pi].gens[gi].status = MStatus::Cancelled;
                    c.succeeded += 1;
                } else { c.refused += 1; }
            }
            75..=84 => { // reissue (route guard: only after cancel/refund)
                let last = pays[pi].gens.last().unwrap();
                if last.status == MStatus::Claimed {
                    // sender following the route must NOT reissue:
                    // that would pay the same logical payment twice.
                    c.reissue_after_claim_blocked += 1;
                } else if matches!(last.status,
                                   MStatus::Cancelled | MStatus::Refunded)
                        && pays[pi].gens.len() < 4 {
                    let secret = new_secret(&mut seed);
                    let nonce = rng(&mut seed);
                    let expiry = now + 60 + (rng(&mut seed) % 140) as u32;
                    let sb = Bytes::from_slice(&env, &secret);
                    let (sender, amount) = (pays[pi].sender, pays[pi].amount);
                    let id = client.create(&actors[sender], &token_addr,
                        &amount, &expiry, &nonce,
                        &commitment(&env, &sb, nonce));
                    pays[pi].gens.push(Gen { id, secret, expiry,
                        status: MStatus::Open, commits: vec![] });
                    c.reissues += 1; c.generations += 1; c.succeeded += 1;
                } else { c.refused += 1; }
            }
            85..=92 => { // refund
                let g = &pays[pi].gens[gi];
                let predict = g.status == MStatus::Open && now > g.expiry;
                let res = client.try_refund(&g.id);
                assert_eq!(res.is_ok(), predict, "refund prediction");
                if predict {
                    if gi == 0 && pays[pi].leaked { c.race_refund += 1; }
                    pays[pi].gens[gi].status = MStatus::Refunded;
                    c.succeeded += 1;
                } else { c.refused += 1; }
            }
            _ => { // advance ledger
                env.ledger().set_sequence_number(
                    now + 1 + (rng(&mut seed) % 5) as u32);
                c.succeeded += 1;
            }
        }
        check(&pays, c);
    }
    // drain: past every expiry, refund whatever is still open
    let max_expiry = pays.iter().flat_map(|p| p.gens.iter())
        .map(|g| g.expiry).max().unwrap_or(now_max(&env));
    env.ledger().set_sequence_number(max_expiry + 1);
    for p in pays.iter_mut() {
        for g in p.gens.iter_mut() {
            if g.status == MStatus::Open {
                client.refund(&g.id);
                g.status = MStatus::Refunded;
            }
        }
    }
    check(&pays, c);
    assert_eq!(tok.balance(&contract_id), 0, "escrow drains to 0");
}
fn now_max(env: &Env) -> u32 { env.ledger().sequence() }

#[test]
fn sisir49_recovery_interleaving_generations() {
    let mut c = Counts::default();
    for seed in [49u64, 4901, 4902, 4903, 4904, 4905] {
        run_seed(seed.wrapping_mul(0x9E3779B97F4A7C15), 350, &mut c);
    }
    assert_eq!(c.stale_reveal_attempts, c.stale_reveal_refused,
               "every stale-secret reveal refused");
    assert!(c.stale_reveal_attempts > 0, "stale path exercised");
    assert!(c.reissues > 0, "reissue path exercised");
    println!("TitipKlaim sisir49 recovery interleaving fuzz (local Soroban host, shipped contract+SAC, not stellar-core/RPC/live)");
    println!("6 seeds x 350 ops: ops={} succeeded={} refused={} invariant_checks={} payments={} generations={} reissues={} reissue_after_claim_blocked={}",
        c.ops, c.succeeded, c.refused, c.invariant_checks, c.payments,
        c.generations, c.reissues, c.reissue_after_claim_blocked);
    println!("leaked gen0 race: attacker_first={} cancel_first={} legit_first={} refund={} | attacker_claims={} legit_claims={} legit_after_reissue={} | stale_reveals refused {}/{} wrong_guess_refused={} | escrow 0",
        c.race_attacker_first, c.race_cancel_first, c.race_legit_first,
        c.race_refund, c.attacker_claims, c.legit_claims,
        c.legit_claims_after_reissue, c.stale_reveal_refused,
        c.stale_reveal_attempts, c.wrong_guess_refused);
    println!("transcript-hash fnv1a64={:016x} seeds=[49,4901,4902,4903,4904,4905] (sisir50: replay + diff this hash)", c.transcript_hash);
    // sisir51 SHA-256 re-pin (standard-tool verifiable, FNV kept):
    // SHA-256 over the exact canonical transcript bytes above.
    let env = Env::default();
    let digest: BytesN<32> = env.crypto()
        .sha256(&Bytes::from_slice(&env, &c.transcript_bytes)).into();
    let hex: String = digest.to_array().iter()
        .map(|b| format!("{b:02x}")).collect();
    println!("transcript-sha256={hex} bytes={} (sisir51)", c.transcript_bytes.len());
    println!("INTERLEAVE FUZZ PASS");
}
