#![no_std]
// TitipKlaim escrow v3 — send now, claim later, cancel before claim.
// v3 adds sender cancel (SISIR21): the sender may reclaim an Open
// envelope any time up to expiry; reveal and cancel race atomically
// and exactly one principal transfer lands. Cancel is deliberately
// NOT "pre-commit only": commits are per-recipient and unenumerable,
// so gating cancel on "no commit exists" would let any funded
// account grief every envelope with a garbage commit and re-lock the
// sender until expiry — the exact failure cancel exists to fix.
// A recipient who has committed but not revealed loses nothing of
// their own (activation float is sender-funded); a landed reveal is
// final and cancel after it reverts.
// Canonical encodings (must match src/claim.js byte-for-byte):
//   commitment = sha256("titipklaim/commitment/v2:" || secretBytes || ":" || nonce u64be)
// nonce is sender-chosen random u64 stored on-chain: binding to the sequential
// claim_id instead forced the sender to predict NextId, and any interleaved
// create made the claim unclaimable until expiry (battery finding, 14 Dec).
//   commitHash = sha256("titipklaim/commit/v2:" || secretBytes || ":" || recipient StrKey utf8)
// The PIN never touches the chain: it encrypts the secret inside the claim
// link off-chain (PBKDF2 + AES-GCM), because a 4-6 digit PIN inside a public
// sha256 commitment is brute-forceable offline in seconds.
// commit posts ONLY commitHash. (v1 posted secret+PIN in plaintext tx args:
// any observer could overwrite the commit and reveal to themselves.)
// Commits live per (claim, recipient) and only that recipient can write
// their entry, so a garbage commit can never block the real recipient
// (panel finding, 14 Dec). Reveal must land inside the
// window and at least MIN_COMMIT_AGE ledgers after commit, so a copier who
// learns the secret from a reveal tx cannot produce an older commit bound
// to their own address, nor overwrite the victim's active commit.
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, token, Address, Bytes, BytesN, Env};

const MIN_COMMIT_AGE: u32 = 2;
const COMMIT_WINDOW: u32 = 100; // ~8 min at ~5s/ledger
const MIN_DURATION: u32 = 12;
const MAX_DURATION: u32 = 518_400; // ~30 days
const TTL_BUFFER: u32 = 17_280; // ~1 day past expiry so refund stays callable

#[contracttype]
#[derive(Clone, PartialEq)]
pub enum Status { Open, Claimed, Refunded, Cancelled }

#[contracttype]
#[derive(Clone)]
pub struct Claim {
    pub sender: Address,
    pub token: Address,
    pub amount: i128,
    pub expiry_ledger: u32,
    pub nonce: u64,
    pub commitment: BytesN<32>,
    pub status: Status,
}

#[contracttype]
#[derive(Clone)]
pub struct Commit { pub hash: BytesN<32>, pub ledger: u32 }

#[contracttype]
pub enum DataKey { Claim(u64), Commit(u64, Address), NextId }

fn hash2(env: &Env, domain: &[u8], a: &Bytes, b: &Bytes) -> BytesN<32> {
    let mut buf = Bytes::from_slice(env, domain);
    buf.append(a);
    buf.append(&Bytes::from_slice(env, b":"));
    buf.append(b);
    env.crypto().sha256(&buf).into()
}

fn load(env: &Env, id: u64) -> Claim {
    env.storage().persistent().get(&DataKey::Claim(id)).expect("no claim")
}
fn save(env: &Env, id: u64, claim: &Claim) {
    let key = DataKey::Claim(id);
    env.storage().persistent().set(&key, claim);
    // Persistent entries archive when their TTL lapses; an archived claim
    // would strand escrowed funds behind a restore. Keep TTL past expiry.
    let now = env.ledger().sequence();
    let ttl = claim.expiry_ledger.saturating_sub(now).saturating_add(TTL_BUFFER);
    env.storage().persistent().extend_ttl(&key, ttl, ttl);
    // Instance must outlive the claim too: extending it only in create() let it
    // archive right at expiry, blocking refund behind a restore.
    env.storage().instance().extend_ttl(ttl, ttl);
}

#[contract]
pub struct TitipKlaim;

#[contractimpl]
impl TitipKlaim {
    pub fn create(env: Env, sender: Address, token_addr: Address, amount: i128,
                  expiry_ledger: u32, nonce: u64, commitment: BytesN<32>) -> u64 {
        sender.require_auth();
        let now = env.ledger().sequence();
        assert!(amount > 0, "amount must be > 0");
        assert!(token_addr != env.current_contract_address(), "token cannot be escrow itself");
        assert!(sender != env.current_contract_address(), "sender cannot be escrow itself");
        assert!(expiry_ledger >= now.saturating_add(MIN_DURATION), "expiry too soon to claim");
        assert!(expiry_ledger <= now.saturating_add(MAX_DURATION), "expiry too far (max ~30 days)");
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &id.checked_add(1).expect("id overflow"));
        // Effects before interaction; tx atomicity reverts all on failure.
        save(&env, id, &Claim {
            sender: sender.clone(), token: token_addr.clone(), amount, expiry_ledger,
            nonce, commitment, status: Status::Open,
        });
        // Pooled escrow: a fee-on-transfer / rebasing token that delivers less
        // than `amount` would let this claim drain other claims' balances.
        // Require the exact balance delta.
        let client = token::Client::new(&env, &token_addr);
        let before = client.balance(&env.current_contract_address());
        client.transfer(&sender, &env.current_contract_address(), &amount);
        assert!(client.balance(&env.current_contract_address()) == before.checked_add(amount).expect("balance overflow"),
                "token delivered != amount");
        env.events().publish((symbol_short!("create"), id), amount);
        id
    }

    pub fn commit(env: Env, id: u64, recipient: Address, commit_hash: BytesN<32>) {
        recipient.require_auth();
        let c = load(&env, id);
        let now = env.ledger().sequence();
        assert!(c.status == Status::Open, "not open");
        assert!(now.saturating_add(MIN_COMMIT_AGE) <= c.expiry_ledger, "too close to expiry");
        let key = DataKey::Commit(id, recipient);
        env.storage().persistent().set(&key, &Commit { hash: commit_hash, ledger: now });
        let ttl = c.expiry_ledger.saturating_sub(now).saturating_add(TTL_BUFFER);
        env.storage().persistent().extend_ttl(&key, ttl, ttl);
        env.storage().instance().extend_ttl(ttl, ttl);
        env.events().publish((symbol_short!("commit"), id), now);
    }

    pub fn reveal(env: Env, id: u64, recipient: Address, secret: Bytes) {
        recipient.require_auth();
        let mut c = load(&env, id);
        let now = env.ledger().sequence();
        assert!(c.status == Status::Open, "not open");
        assert!(secret.len() >= 16 && secret.len() <= 32, "secret must be 16-32 bytes");
        assert!(now <= c.expiry_ledger, "expired");
        let commit: Commit = env.storage().persistent()
            .get(&DataKey::Commit(id, recipient.clone())).expect("commit step required first");
        assert!(now >= commit.ledger.saturating_add(MIN_COMMIT_AGE), "commit too fresh");
        assert!(now <= commit.ledger.saturating_add(COMMIT_WINDOW), "commit window passed: re-commit");
        let nonce_bytes = Bytes::from_slice(&env, &c.nonce.to_be_bytes());
        assert!(hash2(&env, b"titipklaim/commitment/v2:", &secret, &nonce_bytes) == c.commitment, "wrong secret");
        // soroban_sdk::String has no to_bytes; StrKey is 56 chars.
        let mut recv_buf = [0u8; 56];
        recipient.to_string().copy_into_slice(&mut recv_buf);
        let recv_bytes = Bytes::from_slice(&env, &recv_buf);
        assert!(hash2(&env, b"titipklaim/commit/v2:", &secret, &recv_bytes) == commit.hash, "commit mismatch");
        c.status = Status::Claimed;
        save(&env, id, &c);
        token::Client::new(&env, &c.token)
            .transfer(&env.current_contract_address(), &recipient, &c.amount);
        env.events().publish((symbol_short!("reveal"), id), c.amount);
    }

    /// Sender-only reclaim while Open and not past expiry. After
    /// expiry the permissionless refund path owns the return, so the
    /// two exits never blur. Funds return only to the sender.
    pub fn cancel(env: Env, id: u64, sender: Address) {
        sender.require_auth();
        let mut c = load(&env, id);
        assert!(c.status == Status::Open, "not open");
        assert!(sender == c.sender, "only the sender can cancel");
        assert!(env.ledger().sequence() <= c.expiry_ledger, "expired: use refund");
        c.status = Status::Cancelled;
        save(&env, id, &c);
        token::Client::new(&env, &c.token)
            .transfer(&env.current_contract_address(), &c.sender, &c.amount);
        env.events().publish((symbol_short!("cancel"), id), c.amount);
    }

    /// Permissionless: funds can only ever return to the original sender.
    pub fn refund(env: Env, id: u64) {
        let mut c = load(&env, id);
        assert!(c.status == Status::Open, "not open");
        assert!(env.ledger().sequence() > c.expiry_ledger, "not expired yet");
        c.status = Status::Refunded;
        save(&env, id, &c);
        token::Client::new(&env, &c.token)
            .transfer(&env.current_contract_address(), &c.sender, &c.amount);
        env.events().publish((symbol_short!("refund"), id), c.amount);
    }

    pub fn get(env: Env, id: u64) -> Option<Claim> {
        env.storage().persistent().get(&DataKey::Claim(id))
    }
    pub fn next_id(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};
    use soroban_sdk::{token, Address, Bytes, Env};

    fn setup() -> (Env, TitipKlaimClient<'static>, Address, Address, Address, Bytes) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_sequence_number(100);
        let contract_id = env.register(TitipKlaim, ());
        let client = TitipKlaimClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let token_addr = sac.address();
        let sender = Address::generate(&env);
        token::StellarAssetClient::new(&env, &token_addr).mint(&sender, &1_000_000);
        let secret = Bytes::from_slice(&env, &[7u8; 16]);
        (env, client, token_addr, sender, contract_id, secret)
    }
    fn commitment(env: &Env, secret: &Bytes, nonce: u64) -> BytesN<32> {
        hash2(env, b"titipklaim/commitment/v2:", secret, &Bytes::from_slice(env, &nonce.to_be_bytes()))
    }
    fn commit_hash(env: &Env, secret: &Bytes, recipient: &Address) -> BytesN<32> {
        let mut buf = [0u8; 56];
        recipient.to_string().copy_into_slice(&mut buf);
        hash2(env, b"titipklaim/commit/v2:", secret, &Bytes::from_slice(env, &buf))
    }

    #[test]
    fn happy_path_and_double_claim_blocked() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
        assert!(client.try_refund(&id).is_err());
    }

    #[test]
    fn attacker_commit_does_not_block_recipient() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let attacker = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &attacker, &commit_hash(&env, &secret, &attacker));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
    }

    #[test]
    fn interleaved_create_does_not_break_commitment() {
        // Regression: commitment bound to sender-chosen nonce, not predicted id.
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let _other = client.create(&sender, &token_addr, &1, &1000, &7, &commitment(&env, &secret, 7));
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        assert_eq!(id, 1);
        assert!(client.get(&999).is_none());
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
    }

    #[test]
    fn refund_after_expiry_only() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        assert!(client.try_refund(&id).is_err());
        env.ledger().set_sequence_number(1001);
        client.refund(&id);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 1_000_000);
    }

    // --- Adversarial battery (14 Dec improve3): every guard in create /
    // commit / reveal / refund exercised at its boundary. Test-only code;
    // deployed contract logic unchanged.
    #[test]
    fn reveal_without_commit_and_wrong_secret_blocked() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        env.ledger().set_sequence_number(103);
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "no commit");
        // Commit bound to a different secret: reveal of the real one mismatches.
        let other = Bytes::from_slice(&env, &[9u8; 16]);
        client.commit(&id, &recipient, &commit_hash(&env, &other, &recipient));
        env.ledger().set_sequence_number(106);
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "commit mismatch");
        // Correct commit, wrong secret: commitment check blocks it.
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(109);
        assert!(client.try_reveal(&id, &recipient, &other).is_err(), "wrong secret");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 0);
        client.reveal(&id, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
    }

    #[test]
    fn reveal_too_fresh_window_passed_then_recommit_succeeds() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient)); // ledger 100
        env.ledger().set_sequence_number(101);
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "commit age 1 < 2");
        env.ledger().set_sequence_number(201); // 100 + COMMIT_WINDOW + 1
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "window passed");
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(203);
        client.reveal(&id, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
    }

    #[test]
    fn double_reveal_and_refund_after_claim_blocked() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &recipient, &secret);
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "double claim");
        env.ledger().set_sequence_number(2000);
        assert!(client.try_refund(&id).is_err(), "refund after claim");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
    }

    #[test]
    fn create_guards_amount_expiry_and_self() {
        let (env, client, token_addr, sender, cid, secret) = setup();
        let c = commitment(&env, &secret, 42);
        assert!(client.try_create(&sender, &token_addr, &0, &1000, &42, &c).is_err(), "zero");
        assert!(client.try_create(&sender, &token_addr, &-5, &1000, &42, &c).is_err(), "negative");
        assert!(client.try_create(&sender, &token_addr, &500, &111, &42, &c).is_err(), "expiry < now+12");
        assert!(client.try_create(&sender, &token_addr, &500, &(100 + 518_401), &42, &c).is_err(), "expiry > 30d");
        assert!(client.try_create(&sender, &cid, &500, &1000, &42, &c).is_err(), "token == escrow");
        assert!(client.try_create(&cid, &token_addr, &500, &1000, &42, &c).is_err(), "sender == escrow");
        assert_eq!(client.next_id(), 0, "failed creates consume no id");
    }

    #[test]
    fn commit_too_close_to_expiry_and_expired_reveal_then_refund() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &112, &42, &commitment(&env, &secret, 42));
        env.ledger().set_sequence_number(111); // 111 + MIN_COMMIT_AGE > 112
        assert!(client.try_commit(&id, &recipient, &commit_hash(&env, &secret, &recipient)).is_err());
        env.ledger().set_sequence_number(113);
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "expired");
        client.refund(&id);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 1_000_000);
        assert!(client.try_refund(&id).is_err(), "double refund");
    }

    #[test]
    fn pooled_isolation_between_claims() {
        // One claim paying out must not touch another claim's escrow.
        let (env, client, token_addr, sender, cid, secret) = setup();
        let recipient = Address::generate(&env);
        let a = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        let b = client.create(&sender, &token_addr, &300, &1000, &43, &commitment(&env, &secret, 43));
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 800);
        client.commit(&a, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&a, &recipient, &secret);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 300);
        env.ledger().set_sequence_number(1001);
        client.refund(&b);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 0);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 1_000_000 - 500);
    }

    #[test]
    fn secret_length_bounds_enforced() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        assert!(client.try_reveal(&id, &recipient, &Bytes::from_slice(&env, &[7u8; 15])).is_err(), "15 bytes");
        assert!(client.try_reveal(&id, &recipient, &Bytes::from_slice(&env, &[7u8; 33])).is_err(), "33 bytes");
        client.reveal(&id, &recipient, &secret);
    }

    // --- Expiry race battery (SISIR16): boundary ledgers named exactly.
    #[test]
    fn race_at_expiry_reveal_wins_refund_blocked() {
        // Commit at expiry-2 (last legal), reveal AT expiry wins;
        // refund at expiry and after is blocked: one principal only.
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &112, &42, &commitment(&env, &secret, 42));
        env.ledger().set_sequence_number(110); // expiry - MIN_COMMIT_AGE
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        assert!(client.try_refund(&id).is_err(), "refund before expiry");
        env.ledger().set_sequence_number(112); // expiry itself
        assert!(client.try_refund(&id).is_err(), "refund AT expiry: recipient still wins");
        client.reveal(&id, &recipient, &secret);
        env.ledger().set_sequence_number(113);
        assert!(client.try_refund(&id).is_err(), "refund after claim");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 999_500);
    }

    #[test]
    fn race_past_expiry_refund_wins_reveal_blocked_and_two_recipients_one_principal() {
        let (env, client, token_addr, sender, cid, secret) = setup();
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        // Two holders of the same envelope both commit; first reveal
        // takes the principal, second reveal + refund both blocked.
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        client.commit(&id, &a, &commit_hash(&env, &secret, &a));
        client.commit(&id, &b, &commit_hash(&env, &secret, &b));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &a, &secret);
        assert!(client.try_reveal(&id, &b, &secret).is_err(), "second holder");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&a), 500);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&b), 0);
        // Unclaimed twin: commit at expiry-1 blocked, refund at
        // expiry blocked, refund at expiry+1 wins, late reveal blocked.
        let id2 = client.create(&sender, &token_addr, &300, &115, &43, &commitment(&env, &secret, 43));
        env.ledger().set_sequence_number(114); // expiry - 1
        assert!(client.try_commit(&id2, &b, &commit_hash(&env, &secret, &b)).is_err(),
            "commit at expiry-1 too late");
        env.ledger().set_sequence_number(115);
        assert!(client.try_refund(&id2).is_err(), "refund AT expiry");
        env.ledger().set_sequence_number(116); // expiry + 1
        client.refund(&id2);
        assert!(client.try_reveal(&id2, &b, &secret).is_err(), "reveal after refund");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 0);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 999_500);
    }

    // --- Sender cancel battery (SISIR21 v3).
    #[test]
    fn cancel_returns_principal_and_kills_link() {
        let (env, client, token_addr, sender, cid, secret) = setup();
        let recipient = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        // Garbage commit by a stranger must NOT grief-block cancel.
        let griefer = Address::generate(&env);
        client.commit(&id, &griefer, &commit_hash(&env, &secret, &griefer));
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.cancel(&id, &sender);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 1_000_000);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 0);
        assert!(client.get(&id).unwrap().status == Status::Cancelled);
        // Link is dead: reveal and refund and re-cancel all revert.
        assert!(client.try_reveal(&id, &recipient, &secret).is_err(), "reveal after cancel");
        assert!(client.try_cancel(&id, &sender).is_err(), "double cancel");
        env.ledger().set_sequence_number(1001);
        assert!(client.try_refund(&id).is_err(), "refund after cancel");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 0);
    }

    #[test]
    fn cancel_guards_non_sender_after_claim_and_after_expiry() {
        let (env, client, token_addr, sender, _cid, secret) = setup();
        let recipient = Address::generate(&env);
        let stranger = Address::generate(&env);
        let id = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        assert!(client.try_cancel(&id, &stranger).is_err(), "non-sender");
        assert!(client.try_cancel(&id, &recipient).is_err(), "recipient cannot cancel");
        client.commit(&id, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&id, &recipient, &secret);
        assert!(client.try_cancel(&id, &sender).is_err(), "cancel after claim");
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
        // Past expiry, cancel yields to refund (status stays Refunded).
        let id2 = client.create(&sender, &token_addr, &300, &200, &43, &commitment(&env, &secret, 43));
        env.ledger().set_sequence_number(201);
        assert!(client.try_cancel(&id2, &sender).is_err(), "cancel after expiry");
        client.refund(&id2);
        assert!(client.get(&id2).unwrap().status == Status::Refunded);
    }

    #[test]
    fn cancel_reveal_race_one_principal_and_pooled_isolation() {
        let (env, client, token_addr, sender, cid, secret) = setup();
        let recipient = Address::generate(&env);
        // Reveal lands first: cancel blocked, recipient keeps principal.
        let a = client.create(&sender, &token_addr, &500, &1000, &42, &commitment(&env, &secret, 42));
        // Cancel lands first on the twin: reveal blocked, sender whole.
        let b = client.create(&sender, &token_addr, &300, &1000, &43, &commitment(&env, &secret, 43));
        client.commit(&a, &recipient, &commit_hash(&env, &secret, &recipient));
        client.commit(&b, &recipient, &commit_hash(&env, &secret, &recipient));
        env.ledger().set_sequence_number(103);
        client.reveal(&a, &recipient, &secret);
        assert!(client.try_cancel(&a, &sender).is_err());
        client.cancel(&b, &sender);
        assert!(client.try_reveal(&b, &recipient, &secret).is_err());
        assert_eq!(token::Client::new(&env, &token_addr).balance(&cid), 0);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&recipient), 500);
        assert_eq!(token::Client::new(&env, &token_addr).balance(&sender), 999_500);
        // Cancel AT expiry still wins over refund-at-expiry+1 path.
        let c = client.create(&sender, &token_addr, &100, &115, &44, &commitment(&env, &secret, 44));
        env.ledger().set_sequence_number(115);
        client.cancel(&c, &sender);
        assert!(client.get(&c).unwrap().status == Status::Cancelled);
    }
}
