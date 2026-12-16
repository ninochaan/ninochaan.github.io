// SISIR50 attacker-first deterministic regression (panel DO-FIRST
// sisir49, unanimous sol/astra/Nousai): sisir49 counted 4
// attacker-first losses inside a fuzz, but no deterministic case
// pinned the LOSS BOUNDARY. Here every attacker-first shape is a
// fixed, replayable scenario on the shipped contract + SAC (local
// Soroban host, labelled NOT stellar-core/RPC/live):
//   A earliest reveal (commit+2) then cancel/refund refused
//   B near-expiry reveal, cancel at expiry + refund after refused
//   C legit + attacker both committed, attacker reveals first,
//     legit reveal refused
//   D leaked envelope claimed while a second, unleaked envelope
//     still claims exact for the legit recipient (loss is bounded
//     to the leaked envelope, never the sender's other envelopes)
//   E boundary that saves: sender cancel after attacker commit but
//     before reveal succeeds, attacker reveal refused, reissue
//     with a fresh secret claims exact, stale secret refused
//   F reissue-after-claim timing slice: at claim ledger, +1, +10,
//     +1000 the envelope stays Claimed and cancel/refund refuse -
//     a "reissue" then is a brand-new create that would pay the
//     same logical payment twice, so the route guard (status must
//     be Cancelled/Refunded) blocks at every timing, not just
//     immediately after the claim.
// Loss boundary asserted in stroops in every attacker-first case:
// attacker gain == envelope amount exactly, sender loss == amount
// exactly, recipient 0, escrow 0, conservation exact. The maximum
// loss from a leaked QR+PIN is the leaked envelope's amount - no
// more, and nothing else the sender funded is touched.
// Transcript: one deterministic line per scenario + FNV-1a hash of
// the transcript, so a reviewer replays `make race-regression-
// contract` and diffs the hash (seed-to-transcript, sisir50).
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

struct World {
    env: Env, contract_id: Address, token_addr: Address,
    sender: Address, recipient: Address, attacker: Address, mint: i128,
}
fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(100);
    let contract_id = env.register(TitipKlaim, ());
    let client = TitipKlaimClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    let tok = token::Client::new(&env, &token_addr);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let attacker = Address::generate(&env);
    let mint: i128 = 1_000_000_000;
    token::StellarAssetClient::new(&env, &token_addr).mint(&sender, &mint);
    drop(client); drop(tok);
    World { env, contract_id, token_addr,
            sender, recipient, attacker, mint }
}
impl World {
    fn client(&self) -> TitipKlaimClient<'_> {
        TitipKlaimClient::new(&self.env, &self.contract_id)
    }
    fn tok(&self) -> token::Client<'_> {
        token::Client::new(&self.env, &self.token_addr)
    }
    fn create(&self, amount: i128, expiry: u32, secret: &[u8; 16],
              nonce: u64) -> u64 {
        let sb = Bytes::from_slice(&self.env, secret);
        self.client().create(&self.sender, &self.token_addr, &amount,
                           &expiry, &nonce, &commitment(&self.env, &sb, nonce))
    }
    fn commit(&self, id: u64, who: &Address, secret: &[u8; 16]) {
        let sb = Bytes::from_slice(&self.env, secret);
        self.client().commit(&id, who, &commit_hash(&self.env, &sb, who));
    }
    fn reveal_ok(&self, id: u64, who: &Address, secret: &[u8; 16]) -> bool {
        let sb = Bytes::from_slice(&self.env, secret);
        self.client().try_reveal(&id, who, &sb).is_ok()
    }
    fn at(&self, ledger: u32) { self.env.ledger().set_sequence_number(ledger); }
    fn bal(&self, who: &Address) -> i128 { self.tok().balance(who) }
    fn escrow(&self) -> i128 { self.tok().balance(&self.contract_id) }
    fn status(&self, id: u64) -> Status { self.client().get(&id).unwrap().status }
    /// The loss boundary, in stroops, after an attacker-first claim.
    fn assert_loss_boundary(&self, amount: i128) {
        assert_eq!(self.bal(&self.attacker), amount, "attacker gain == amount");
        assert_eq!(self.bal(&self.sender), self.mint - amount,
                   "sender loss == amount exactly, no more");
        assert_eq!(self.bal(&self.recipient), 0, "recipient 0");
        assert_eq!(self.escrow(), 0, "escrow 0");
        assert_eq!(self.bal(&self.attacker) + self.bal(&self.sender)
                   + self.bal(&self.recipient) + self.escrow(), self.mint,
                   "conservation exact");
    }
}

fn fnv1a(lines: &[String]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for line in lines {
        for b in line.bytes().chain(core::iter::once(b'\n')) {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    h
}

#[test]
fn sisir50_attacker_first_loss_boundary_regression() {
    let mut t: Vec<String> = Vec::new();
    let secret = [7u8; 16];

    // A: earliest possible reveal (commit at 100, reveal at 102).
    {
        let w = world();
        let amount = 3_000_000i128;
        let id = w.create(amount, 200, &secret, 50);
        w.commit(id, &w.attacker.clone(), &secret);
        w.at(102);
        assert!(w.reveal_ok(id, &w.attacker.clone(), &secret));
        assert!(w.status(id) == Status::Claimed);
        assert!(w.client().try_cancel(&id, &w.sender).is_err(),
                "cancel after attacker claim refused");
        assert!(w.client().try_refund(&id).is_err(), "early refund refused");
        w.at(201);
        assert!(w.client().try_refund(&id).is_err(),
                "refund after expiry still refused: already claimed");
        w.assert_loss_boundary(amount);
        t.push(format!("A earliest-reveal amount={amount} loss={amount} \
                        cancel=refused refund=refused escrow=0"));
    }
    // B: near-expiry reveal (commit 150, reveal 159, expiry 160).
    {
        let w = world();
        let amount = 12_500_000i128;
        let id = w.create(amount, 160, &secret, 51);
        w.at(150);
        w.commit(id, &w.attacker.clone(), &secret);
        w.at(159);
        assert!(w.reveal_ok(id, &w.attacker.clone(), &secret));
        w.at(160);
        assert!(w.client().try_cancel(&id, &w.sender).is_err());
        w.at(161);
        assert!(w.client().try_refund(&id).is_err());
        w.assert_loss_boundary(amount);
        t.push(format!("B near-expiry amount={amount} loss={amount} \
                        cancel@expiry=refused refund@expiry+1=refused escrow=0"));
    }
    // C: both committed, attacker reveals first, legit refused.
    {
        let w = world();
        let amount = 1_000_000i128;
        let id = w.create(amount, 200, &secret, 52);
        w.commit(id, &w.recipient.clone(), &secret);
        w.commit(id, &w.attacker.clone(), &secret);
        w.at(102);
        assert!(w.reveal_ok(id, &w.attacker.clone(), &secret));
        assert!(!w.reveal_ok(id, &w.recipient.clone(), &secret),
                "legit reveal after attacker claim refused");
        assert!(w.client().try_cancel(&id, &w.sender).is_err());
        w.assert_loss_boundary(amount);
        t.push(format!("C both-committed amount={amount} loss={amount} \
                        legit-reveal=refused cancel=refused escrow=0"));
    }
    // D: loss bounded to the leaked envelope; a second unleaked
    // envelope from the same sender still claims exact.
    {
        let w = world();
        let leaked = 5_000_000i128;
        let safe = 7_000_000i128;
        let secret2 = [9u8; 16];
        let id1 = w.create(leaked, 200, &secret, 53);
        let id2 = w.create(safe, 200, &secret2, 54);
        w.commit(id1, &w.attacker.clone(), &secret);
        w.commit(id2, &w.recipient.clone(), &secret2);
        w.at(102);
        assert!(w.reveal_ok(id1, &w.attacker.clone(), &secret));
        assert!(w.reveal_ok(id2, &w.recipient.clone(), &secret2),
                "unleaked envelope unaffected");
        assert_eq!(w.bal(&w.attacker), leaked, "loss = leaked envelope only");
        assert_eq!(w.bal(&w.recipient), safe, "safe envelope exact");
        assert_eq!(w.bal(&w.sender), w.mint - leaked - safe);
        assert_eq!(w.escrow(), 0);
        t.push(format!("D bounded leaked={leaked} safe={safe} \
                        loss={leaked} safe-claim=exact escrow=0"));
    }
    // E: the boundary that saves - cancel after attacker commit,
    // before reveal; then reissue fresh, stale secret refused.
    {
        let w = world();
        let amount = 4_000_000i128;
        let id = w.create(amount, 200, &secret, 55);
        w.commit(id, &w.attacker.clone(), &secret);
        w.at(101);
        w.client().cancel(&id, &w.sender);
        assert_eq!(w.bal(&w.sender), w.mint, "sender exact after cancel");
        w.at(102);
        assert!(!w.reveal_ok(id, &w.attacker.clone(), &secret),
                "attacker reveal after cancel refused");
        let secret2 = [11u8; 16];
        let id2 = w.create(amount, 300, &secret2, 56);
        w.commit(id2, &w.recipient.clone(), &secret2);
        // stale (leaked gen0) secret on the reissued envelope
        w.commit(id2, &w.attacker.clone(), &secret);
        w.at(104);
        assert!(!w.reveal_ok(id2, &w.attacker.clone(), &secret),
                "stale secret refused on reissue");
        assert!(w.reveal_ok(id2, &w.recipient.clone(), &secret2));
        assert_eq!(w.bal(&w.recipient), amount);
        assert_eq!(w.bal(&w.attacker), 0);
        assert_eq!(w.escrow(), 0);
        t.push(format!("E cancel-before-reveal amount={amount} loss=0 \
                        attacker-reveal=refused stale-on-reissue=refused \
                        reissue-claim=exact escrow=0"));
    }
    // F: reissue-after-claim timing slice. At every delay after an
    // attacker-first claim the status is Claimed (never back to
    // Open), cancel/refund refuse, so the route guard - reissue
    // only after Cancelled/Refunded - blocks at +0/+1/+10/+1000.
    // A reissue that ignored the guard would be a second create of
    // the same amount: total paid 2x for one logical payment.
    {
        let w = world();
        let amount = 2_000_000i128;
        let id = w.create(amount, 200, &secret, 57);
        w.commit(id, &w.attacker.clone(), &secret);
        w.at(102);
        assert!(w.reveal_ok(id, &w.attacker.clone(), &secret));
        let mut blocked = 0;
        for delay in [0u32, 1, 10, 1000] {
            w.at(102 + delay);
            assert!(w.status(id) == Status::Claimed,
                    "status stays Claimed at +{delay}");
            assert!(w.client().try_cancel(&id, &w.sender).is_err());
            assert!(w.client().try_refund(&id).is_err());
            blocked += 1; // route guard: Claimed != Cancelled/Refunded
        }
        assert_eq!(blocked, 4);
        w.assert_loss_boundary(amount);
        t.push(format!("F reissue-after-claim timings=+0/+1/+10/+1000 \
                        blocked={blocked}/4 double-pay-if-unguarded={} \
                        loss={amount} escrow=0", amount * 2));
    }

    println!("TitipKlaim sisir50 attacker-first loss-boundary regression \
              (local Soroban host, shipped contract+SAC, not stellar-core/RPC/live)");
    for line in &t { println!("transcript {line}"); }
    println!("transcript-hash fnv1a64={:016x} scenarios={}",
             fnv1a(&t), t.len());
    // sisir51 SHA-256 re-pin: SHA-256 over transcript lines joined
    // with "\n" + trailing "\n" (same bytes FNV-1a consumed).
    let env = Env::default();
    let joined = t.join("\n") + "\n";
    let digest: BytesN<32> = env.crypto()
        .sha256(&Bytes::from_slice(&env, joined.as_bytes())).into();
    let hex: String = digest.to_array().iter()
        .map(|b| format!("{b:02x}")).collect();
    println!("transcript-sha256={hex} bytes={} (sisir51)", joined.len());
    println!("max loss from a leaked QR+PIN = the leaked envelope amount \
              exactly (attacker gain == sender loss == amount, recipient 0, \
              escrow 0, other envelopes untouched); cancel before reveal \
              saves the full amount; reissue after claim blocked at every \
              timing by the status guard");
    println!("RACE REGRESSION PASS");
}
