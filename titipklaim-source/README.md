# TitipKlaim — send now, claim later (Stellar)

Send money to someone who does not have a wallet yet. The sender locks funds in
a Soroban escrow and shares a QR/link plus a PIN or claim code (separately).
The recipient claims to a fresh wallet created for them in the browser;
unclaimed funds refund to the sender after the deadline.

Built for Stellar Hacks: Full Orbit. **Testnet only — no mainnet, no real funds.**

## Try it in 60 seconds (judges)

0. `make prove` (or `npm run prove`) — one command re-executes the
   evidence offline instead of trusting stale result files: label gate
   (simulated/mock can never read as live), sisir38 replay regenerated
   47/47, sisir39 replay regenerated 44/44, full JS suite, judge-verify
   on the fresh records; emits one CI artifact
   (validation/prove-artifact.json + prove-summary.md, sha256 per
   judge-facing surface, hand-edited records show as drift).
   `make prove-cleanroom` re-runs prove in a fresh temp copy with
   no prove artifact and no sisir38/39 records, proxy env scrubbed,
   and compares counts + judge-surface sha256 to the source
   (validation/cleanroom-artifact.json; mock replays labelled,
   not stellar-core/RPC/live).
   `npm run verify` alone is the offline proof bundle (41 checks:
   contract/tx constants agree across README + pages, WA text can
   never carry a PIN, history CSV carries no link/code, pooled-180
   claim embedded + skew claim retired).
   Then open `web/proof.html` via the server below: every E2E/batch
   transaction, explorer-linked — click, don't trust. Or tap **Recount
   all races from chain (one tap)** at the top of that page: it fetches
   560 unique race txs from Horizon and re-derives 60 exit races +
   61 fee-isolation + 40 firing-order + pooled 180 equal-bid, with the
   reveal-skew verdict computed in your browser from chain wins.
1. `npm run serve`, open http://localhost:4173 on a phone-size viewport.
2. Fastest: tap **Try it in 60 seconds** on the landing page — it creates a
   25 XLM demo envelope for you. Tap **Open recipient view**: the PIN field
   and claim button are on the first phone screen (390×844 measured: PIN
   y=470, claim y=535, no scroll), with the demo PIN `654321` named on that
   page — try a wrong PIN first (rejected), then claim. 3 taps + PIN to a
   claimed envelope; no wallet, no install, no manual mode/PIN setup.
   Proof page: first tx link y=275, 5 tx links above the fold (44 total).
   Or tap **Watch auto-refund**: a 20-second demo envelope nobody claims —
   at the deadline the 25 XLM returns to the sender with no button press,
   and the recipient link goes dead. Or tap **Claim stablecoin with no
   wallet**: a 25 USDX demo envelope (sender locks 25 USDX + 2.6 XLM
   activation float); the recipient page starts at *no wallet / 0 XLM /
   no USDX trustline*, and claiming flips it to a created wallet holding
   25 USDX + ~2.59 XLM, trustline sponsored, zero friendbot — the
   sponsored-activation differentiator, experienced instead of footnoted
   (simulation labelled; live claims #16/#17 on the proof page).
3. Real chain: stay on **Stellar testnet**, *Create testnet wallet*
   (friendbot-funded), lock 5 XLM, open the claim link, claim to a fresh
   wallet. Commit → 2-ledger wait → reveal runs on testnet; every step links
   to stellar.expert.
4. Stablecoin: pick **USDX** (test stablecoin), *Get 100 test USDX* (faucet:
   trustline + 100 USDX, one press), lock 25 USDX + 2.6 XLM activation float,
   claim to a fresh wallet — wallet and USDX trustline are created and
   sponsored for the recipient, zero friendbot, zero recipient XLM.

| Landing (three one-tap paths) | QR card | Claimed | Auto-refunded | Walletless stablecoin |
|---|---|---|---|---|
| ![Landing](screenshots/sender.png) | ![QR](screenshots/qr.png) | ![Claimed](screenshots/claimed.png) | ![Refunded](screenshots/refunded.png) | ![Walletless](screenshots/walletless.png) |

Architecture: `web/index.html` + `web/claim.html` (phone UI) → `web/stellar.js`
(Soroban RPC, vendored SDK) → `contract/src/lib.rs` (escrow state machine).
`src/claim.js` is the same state machine in JS for tests; `web/demo.js` is the
offline mirror. All three share canonical hash encodings, pinned by vectors.

## How it works

1. **Send** (`web/index.html`, phone-first): connect Freighter, or create an
   in-page testnet wallet funded by friendbot. Enter amount, label, deadline,
   and choose the unlock factor: a 6-digit PIN (easy to tell family) or a
   generated 12-character strong claim code (~60 bits, safer if the link
   leaks). Funds lock in the escrow contract; you get a QR + link to share
   (copy / share sheet / WhatsApp). The PIN/code goes separately, never in
   the link.
2. **Claim** (`web/claim.html#t.<id>.<blob>`): the recipient sees the amount,
   status and deadline read from the chain, enters the PIN/code, and claims
   to a fresh wallet made for them (created by sender-funded activation,
   secret shown once for
   backup) or to their Freighter wallet. Three on-chain steps run for them:
   commit → wait ≥2 ledgers → reveal.
3. **Refund**: after the deadline anyone can trigger refund; it can only pay
   the original sender. The sender page lists claims with live on-chain
   status and a refund button, plus **Refund all expired** — one press
   refunds every expired-open claim (batch envelopes included), re-reading
   chain status before each send so a re-run never double-refunds.
   Activation leftovers stay reclaimable per row with that envelope's
   code. Single and batch each pick their own deadline (2-minute testnet
   trial so expiry→refund can be watched in one sitting, 1 hour, or
   1–30 days); the batch deadline no longer silently follows the
   single-send select.

4. **Batch amplop — distribution desk** (sender page): paste a list
   (`Label, amount` per line, max 10) for THR / payroll / aid. Each person
   gets their **own** escrow claim on the same deployed contract, a unique
   strong claim code, and a printable QR voucher (cut-out sheet, print CSS);
   the organizer gets a manifest CSV and a reconcile line (claimed / open /
   refunded, in the batch asset). The batch asset is selectable: **XLM or
   USDX test stablecoin** — a stablecoin batch plans/checks **two balances
   separately** (principal in USDX; activation + fee reserve in XLM, never
   summed: Sari 10 + Budi 15 = 25 USDX and 5.4 XLM upfront), the batch
   fingerprint includes the asset so an XLM batch can never resume as USDX,
   and manifest/reconcile/agent-plan all carry the asset. Each testnet
   envelope also carries its own sponsored-reserve activation — 1.3 XLM per
   XLM envelope (tiny envelopes carry more so their sweep completes),
   **2.6 XLM per stablecoin envelope** (it also sponsors the recipient
   trustline) (seed code-encrypted in the v2 voucher link) — so batch
   recipients need no friendbot, XLM or trustline either; the preview shows
   the full upfront total (Sari 3 + Budi 2 XLM = 7.8 XLM, was 9.6) and the
   manifest/reconcile account for the activation stroops. Funding is
   sequential with per-envelope status; a retry after partial failure
   skips already-funded envelopes (keyed by batch fingerprint) and
   reuses the same pending activation wallet instead of orphaning or
   double-funding it. Balance is checked before the first envelope funds. A printed voucher is a bearer
   instrument (QR + code together claim) — the UI says so, codes are shown
   once and never stored on the device, and the manifest contains codes so
   it must stay private.

5. **History dashboard + live countdown** (sender page): open/claimed/
   refunded totals in XLM, filter (incl. *Expiring ≤24h*), label/#id search,
   per-claim ticking countdown with urgency tiers, WhatsApp resend per claim
   (amount + deadline in the text; the PIN/code is never in it), and a
   history CSV export that deliberately excludes claim links and codes.
   The claim page shows the same live countdown (from the on-chain expiry
   ledger), friendly error states that name the next action (wrong PIN,
   expired, already claimed, network), and a WhatsApp receipt after claiming.

An **offline demo mode** mirrors the same state machine and hashes with no
network (`#d.<id>.<blob>` links), for trying the flow without testnet.

## Why this, against the field

Most hackathon entries assume the recipient already has a wallet, an app, or
an agent. TitipKlaim is for the person who has none of those — a parent in
the village, a THR/payroll/aid recipient — reachable only by QR, a link, and
a PIN told separately. The organizer side is a distribution desk (batch
amplop, reconcile, expiring-soon history), not a single transfer. Everything
claimed above is clickable on the proof card or runnable offline.

Thesis map (2026 surface, honestly labelled): commit-reveal claim =
recipient-bound authorization without a pre-existing account (smart-account
adjacent, not ZK — no zero-knowledge proof is claimed); agent distribution
desk = agent payments with a human approval gate (agents propose a
policy-checked plan, humans fund, claim codes never enter the plan);
batch amplop + sponsored activation = gig/THR/aid payout rails for people
with no wallet, no trustline, and no friendbot. Fresh live proof
16 Dec 2026: claim #510 create
`2dcec53067df183944a9b0f27b04a79a0806d9a1fd43ae4b64d34172ebca6afb` →
commit `c7c04f03bc5cb0fff3b47ffc26a1e76c9a615302bc3e378d26f855b11f7058ba`
→ reveal `6cf3af1852f4cffb74af71d6abfa101fb6c401800535d8ac7b536fdf34119c9f`
(1 XLM, status Claimed on-chain; contract next_id was 510 before it —
510 envelopes created on this testnet deployment to date).

## Why Stellar

Low fees and ~5s finality make small claim-later transfers practical; Soroban
holds the escrow state machine (`create → commit → reveal | refund`), and a
fresh recipient wallet needs only a tiny XLM reserve to receive. This is the
remittance pattern: sender has a wallet, recipient does not — yet.

## Security design

- 128-bit claim secret. The PIN/code **never touches the chain**: it encrypts
  the secret inside the link fragment (PBKDF2-HMAC-SHA256, 600k iterations +
  AES-256-GCM). A PIN inside a public on-chain hash would be brute-forceable
  offline in seconds; here each guess costs 600k KDF iterations. A 6-digit
  PIN is still only ~20 bits if the link itself leaks — that is what the
  strong claim code option is for, plus short deadlines.
- On-chain commitment is
  `sha256("titipklaim/commitment/v2:" ‖ secret ‖ ":" ‖ nonce_u64be)` with a
  sender-chosen random nonce stored on-chain (binding to the sequential claim
  id forced predicting NextId; an interleaved create made the claim
  unclaimable until expiry). Canonical byte encoding is shared by
  `src/claim.js`, `web/demo.js` and `contract/src/lib.rs`, pinned by test
  vectors in all three.
- Anti front-run: the recipient first commits only
  `sha256("titipklaim/commit/v2:" ‖ secret ‖ ":" ‖ recipient)` (never the
  secret), waits ≥2 ledgers, then reveals inside a 100-ledger window. Commits
  are per (claim, recipient), so a link copier cannot steal and a garbage
  commit cannot block the real recipient.
- Pooled-escrow guard: `create` requires the exact token balance delta, so a
  fee-on-transfer token cannot underfund a claim and drain other claims.
- No admin, no upgrade key, no pause. Refund is permissionless but pays only
  the original sender. Persistent + instance TTL extend past expiry so
  entries cannot archive and strand funds. Amounts are integer stroops only.
- A failed reveal still exposes the secret on-chain while the claim stays
  open, so the claim page preflights the recipient account, keeps the same
  fresh wallet across retries, and offers an immediate reveal-retry inside
  the commit window.
- QR is rendered locally; the claim link never leaves the device except where
  the sender shares it. Wallet secrets live in `sessionStorage` only and are
  shown once for backup. The Stellar SDK and Freighter API are vendored
  pinned builds (`web/vendor/`, see NOTICE) — no CDN dependency.

## Run

```bash
make prove        # re-execute all evidence + label gate, one CI artifact (offline)
npm run verify    # judge proof bundle, offline (40 checks)
npm test          # core logic, QR, hash parity, batch, history, agent, rescue, i18n, preflight, activation, stablecoin, move-out, recovery, close-out, journal, checkpoints, wallet-restore
npm run serve     # http://localhost:4173 — sender page; claim links open claim.html
```

Open the sender page, pick **Stellar testnet** (real escrow, testnet XLM) or
**Offline demo** (no network). Contract: `contract/` (Soroban/Rust, 11 unit
tests incl. adversarial boundary battery: `cargo test --offline`). Build the WASM with
`cargo build --release --target wasm32v1-none` (wasm32-unknown-unknown from
newer rustc is rejected by Soroban's VM) and deploy with the Stellar CLI.

## Testnet deployment (14 Dec 2026)

- Contract v3 (current, sender-cancel): `CBI7TP7FHFL4T6SLJF5QWOAWNFRXVEA2XO535NKXMTVQMM4SHWFOZTW4`
- Legacy v2 (pre-cancel links/rows/manifests still served): `CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU`
- WASM hash: `f38a1087ffb45653baa6a5e798ec3712a5755489047d9a7291e3936aaf43a014`
- Deploy tx: `74bc69f8efeca5e024dd3a2bbf36d4f81cb19b82da78504ce210a9957f9036f0`
- Live E2E, native XLM SAC: create 5 XLM
  `0da61e00373a31639626f597310b860000e7affc8e2c93a2121d1b9f7784d34a`
  → commit `5b115c7b9e23e9efe171e775d5fa251f433a98ba62aab7569c93c9fe8a92b4f9`
  → reveal `a0616df75a41a68544dbcb068a20360c61ac21f11706901f7ce938dcb59592ba`
  (recipient +5 XLM, status Claimed, double-claim rejected); second claim
  1 XLM expired → permissionless refund
  `e4371bd8e7379adc9120ccd17fa4318b288efc9cc4a0a89025befac07b16d362`
  (status Refunded).

## Validation

- JS suite **387/387** (incl. 3 sisir77 homoglyph label identity: Cyrillic/Greek lookalike twin = same fingerprint/duplicate caught, case-invariance panel, display untouched; 16 Dec publish freeze: applyTimebounds SDK-signature fix — setTimebounds(min,max) two numbers, object form crashed all 3 tx builds, caught by sisir38/39 replay re-run; +1 real-SDK build test; incl. 2 sisir76 label-first space decimal-comma hard-error, reconstruction rejected panel — "Ibu Sari 50,5"/"Peserta 1,50"/"Batch Juni 2026,5" never amount=fraction, attached-digit/CSV/dash safe forms unchanged; 5 agy-r2 ambiguous-row explicit-error; 2 sisir75 amount-first decimal-comma separator variants hard-error general rule panel; 2 sisir74 amount-first decimal-comma space form hard-error: "50,5 Ibu Sari" no longer misfunds amount 50 label "5 Ibu Sari", label-digit collision refused not reconstructed; 3 sisir73 decimal-comma dash/colon batch paste: "Ibu Sari: 50,5" no longer misfunds amount 5, ambiguous ,500/digit-label/thousand-dot error; 5 sisir72 amount-first+note/phone/header-bound order/WA dash-colon batch paste: phone never funded as amount, header declares columns, 1..N sequence proof, two-money/leading-zero/address-label refuse; 2 agy-work amount-not-eaten-as-index; 4 sisir71 amount-first column order batch paste: Jumlah,Nama sheet swaps unambiguous, echoed, leading-zero code never swaps, same fingerprint; 5 sisir70 spreadsheet-column batch paste: index/note/phone columns ignored+echoed, unit header first-line surfaced, two amounts refuse, sheet==plain fingerprint; 4 sisir69 batch order-insensitive identity: permuted list = same fingerprint, resume identity-match consumed once, complete pre-69 batch reordered still found, agent idempotency row-keys stable under reorder; 4 sisir68 invisible-format label identity: ZWSP/ZWJ/SHY/WJ variants = same fingerprint, duplicate twin caught, display strips non-joiner invisibles; 4 sisir67 CSV formula guard: manifest+history labels guarded like closeout receipt, re-import strips one apostrophe byte-for-byte; 4 sisir66 label canonicalisation: case/space/NBSP/full-width re-paste = same fingerprint, canonical duplicates, legacy fingerprint recognised on resume/agent-import; 4 sisir65 enumerated/bulleted batch paste: marker stripped delimiter+letter-gated, numbered==plain fingerprint, numeric-leading labels untouched; 4 sisir64 batch ticker rows under selected asset (UI+agent threaded, mismatch named, canonical amount+asset pair, resume-match canonicalised); 4 sisir63 copy-pasted amount: script digits + matching-ticker-only, mismatch named; 4 sisir62 grouped/full-width/Arabic-Indic PIN canonicalisation web+src+weak-guard, old blobs decrypt grouped; 4 sisir61 claim-link parser domain: huge claimId rejected exact, src mirror 123-char v2 blob; 4 sisir60 secure-context guard: crypto.subtle absent (http LAN/preview, restricted frame) refuses by name EN/ID before secret generation, decrypt correct-PIN never masked as wrong PIN, AES-GCM failure = wrong PIN or damaged link; 4 sisir59 blocked-storage resilience: safeGet/safeSet/safeRemove never throw, memory fallback per area, remove clears both stores, corrupt sent/claims JSON degrades, 0 bare storage sites; 4 sisir58 copy/share resilience: copyText never throws, clipboard-undefined/rejected falls back to legacy execCommand with secret textarea removed + focus/selection restored, feedback label on all 5 copy sites, share AbortError = cancel not error, 0 bare navigator.clipboard/share left; 4 sisir57 device-clock skew correction: Horizon Date-header offset, applyTimebounds setTimebounds(0, correctedNow+120) at all 3 builds (real vendored-SDK build test), garbage header falls back offset 0; 3 sisir56 network-stall bounds: SDK script load timeout 25s/attempt + remove/retry, all 11 fetch sites bounded 15s reads / 30s submit POST into ambiguous-reconcile, hanging fetch rejects as named timeout; 5 sisir55 QR resilience: encoder loads on demand (56,694B off first paint, no sync <head> script), claim link/share render before QR, missing/stalled/throwing encoder = visible fallback + late upgrade, batch vouchers same; 4 sisir54 boot resilience: ES5 watchdog banner if the module graph never signals ready (broken-import drill in headless Chrome: banner shown; intact page: none), modulepreload set pinned exactly to each page import graph 16/12/1, ready signals wired, watchdog ES5-pinned; 3 sisir51 transcript SHA-256 re-pin: race regression transcript-sha256=b152bcaced0e3766f9d89cdfca9a84a87e78ee4c54969ec9d1cc51a0107735fc (586 bytes, independently recomputed) + sisir49 interleave transcript-sha256=dd9958a93319191a21d75e5d7f17d2492e8f313e2b53d9446bb902d2d63eaf8f (619786 bytes), FNV pins kept, proof/reviewer/label-gate/judge-verify wired, clean-room prove full re-run sisir51; 3 sisir50 attacker-first loss boundary: `make race-regression-contract` shipped contract+SAC on local Soroban host not live — 6 deterministic scenarios (earliest/near-expiry/both-committed attacker-first, leaked beside unleaked, cancel-before-reveal saves, reissue-after-claim +0/+1/+10/+1000 blocked 4/4), max loss = leaked envelope amount exactly in stroops (attacker gain == sender loss == amount, recipient 0, escrow 0, other envelopes untouched), transcript-hash fnv1a64=a6776e872a228688 and sisir49 interleave fnv1a64=c153fbbeaf1cd7de in reviewer bundle REVIEWER.md + clean-room hash-pinned; 3 sisir49 recovery interleaving fuzz: `make interleave-contract` shipped contract+SAC on local Soroban host not live — 6 seeds x 350 random ops, 84 payments/150 generations/66 reissues, gen0 leaked ~70%, model predicts every success/refusal (755/1,314, 2,106 invariant checks: escrow=sum Open, conservation, one claimed generation per payment, terminal monotonic), leaked race counted attacker-first 4 / cancel-first 39 / legit-first 13, stale-secret reveals refused 52/52, legit after reissue 9, reissue-after-claim blocked 31 by route guard, threat boundary consolidated on proof page; 3 sisir48 recovery race E2E: `make recovery-contract` shipped contract+SAC on local Soroban host not live — sender cancel-first after QR+PIN leak refuses attacker reveal, sender exact, stale old secret refused on reissued envelope, new secret exact; attacker claim-first refuses sender cancel (race window named); 50 wrong guesses refused, legit claims exact, no on-chain wrong-PIN throttling shipped because claim-id throttling = copied-QR grief-lock and PIN never touches chain; 3 sisir47 PIN-loss / copied-QR recovery route on the claim page: forgotten PIN / copied QR routes to the one safe next step by chain status + link mode + wrong attempts — stop guessing after 3 wrong PINs (guidance, not a lockout), sender resends PIN separately or cancels + reissues with a new PIN on v3 links, expiry auto-refund + reissue on legacy links, urgent cancel/claim-now when QR+PIN both leaked, EN/ID, offline labelled mock not live network, page never recovers or shows the PIN; 3 sisir46 reviewer self-run bundle: `make reviewer-bundle` packs app + validation records + REVIEWER.md + SHA256SUMS into a checksummed tar.gz, secret scan 0 unlabelled hits, fresh extract verifies every checksum, one-byte tamper detected, JS suite + judge-verify + label gate run inside the extract proxy-scrubbed — local bundle only not published, publish gated; 3 sisir45 mutation testing: `make mutation-contract` seeds 8 bugs into a copy of the shipped contract (payout skim, cancel-auth skip, replay, early refund, commit-age zero, wrong-secret, reveal-after-expiry, zero-amount) vs deterministic oracle on local Soroban host not live — first pass 6/8 killed, replay + wrong-secret survivors exposed oracle blind spots (lone claim cannot fund replay; wrong-secret vs right-secret commit fails commit-hash anyway), oracle strengthened with pooled twin + guessed-secret commit, now 8/8 killed control pass shipped restored; 3 sisir44 stateful sequence fuzzing: `make seqfuzz-contract` 5 seeds x 300 interleaved ops vs shipped contract+SAC on local Soroban host not live, independent model predicts every success/refusal, invariants after every op (escrow=sum Open, conservation, attacker 0, terminal monotonic, exactly-once exact payout), 292 claims/1,792 invariant checks/1,269 predicted refusals/563 successes/292 terminal payouts/escrow 0; 3 sisir43 contract-level abuse execution: `make abuse-contract` shipped contract+SAC on local Soroban host not live, 210/210 attacks refused — 200 secret guesses, trunc/ext/empty, copied-secret front-run, grief, replay; attacker 0, legit exact claim after, no lockout; 3 sisir42 adversarial PIN/QR abuse walkthrough: `make abuse-walkthrough` 20/20 offline labelled mock — hostile-host fragment-only, truncated/oversized/homoglyph refused, duplicate-fragment no-swap, weak PINs refused, share text PIN-free; 3 sisir41 clean-room prove: regenerated files start absent + proxy env scrubbed, wiring Makefile/npm/proof/README, artifact all-pass hashes 10/10; 7 sisir40 prove+label-gate: gate passes real surfaces and bites on simulated-as-live, mainnet/production claims, stripped sisir39 label, stripped/missing record surface; prove wiring Makefile/npm/proof/README; artifact all-pass; 6 sisir39 exhaustion+recovery: persistent seq/ambiguous faults exhaust one shared rebuild budget exactly 4 POSTs typed retry-safe + exactly-once recovery, surge fee ladder 300→600→1200 stroops, hash-index-lag blind-rebuild bug caught+fixed — rebuild only on positively identified competing tx, idempotent already-funded/already-activated step recovery 0 extra POSTs, int64 sequence exhaustion refused pre-POST; local mock Horizon replay 44/44 checks/7 scenarios labelled not stellar-core/RPC/live, node validation/sisir39-exhaustion.mjs; 5 sisir38 submit guard: sequence-conflict rebuild + ambiguous-timeout hash reconciliation on sponsored fresh-wallet flow, local mock Horizon replay 47/47 checks/7 scenarios labelled not stellar-core/RPC/live, node validation/sisir38-submit-guard.mjs, SDK17 Uint8Array hash hex bug caught+fixed; 3 sisir37 mixed-fault replay vs shipped contract on local Soroban host + independent oracle: 5 seeds x120, 600/600 exactly one terminal, 3622/3622 injected faults refused, escrow 0, cargo test --test sisir37_mixed_fault; 4 sisir36 mixed-sequence fuzz + failed-key retry fix: transient failure no longer poisons its envelope in-session, 5 seeds x120 claim/cancel/refund/crash/tamper 600/600 settle-once conservation exact stroops, deterministic one-command judge replay validation/sisir36-mixed-fuzz.mjs, simulated ledger labelled; 5 sisir35 journal integrity: v2 checksummed snapshot, tampered/corrupt restore refused fail-closed 200/200 single-key tampers, malformed 7/7, clean restore 0 re-run/50 resumed, legacy flagged; 4 sisir34 surge stress: fee-pressure bounded retry with rising bid, journal snapshot/restore dedupes settled + resumes pending after kill, simulated-congestion 3 seeds x100 kill-at-50/restore 300/300 settle-once 113 bad-seq + 531 fee retries conservation exact labelled simulated, proof wiring; 4 sisir33 contention: settle-queue same-source serial/distinct parallel/duplicate dedupe, bad-seq bounded retry, close-out wiring, live shuffled-100 replay results conservation/peak/deduped-100; 2 sisir32 live-drill: 100-envelope exhaustion results conservation/peak/settle counts + proof wiring; 4 sponsor-reserve exhaustion/shuffle-replay sisir31: sponsor lock 1 XLM/envelope quoted in batch+single-send, capacity wall 100x3 XLM = 541 XLM balance, 101st refused shortfall 5.4, exact-stroop 100-claim stress conservation, pooled recount shuffle 100/100 identical + tamper 25/25 each; 4 pooled-180: racestats Wilson/binomial known values, 180-pair claim cells EQ21·RF80·CF79, recount verdict + tamper, one-tap wiring + no live skew claim; pre-registered final 119 equal-bid races reveal 53/119, first-fired 62/119, pooled reveal 84/180 = 46.7% CI 39.5–53.9 p=0.412 — no detectable skew, claim retired, 180/180 exactly one 3 XLM principal, one-tap recount of 560 unique txs on proof page + 3 firing-order isolation + 3 judge recount + 3 fee-isolation; fee isolation live 61/61, high-bid side won only 15/40 — bid does not buy ordering on uncongested testnet; 90-second verification runbook) incl. 5 resumable-claim journal (claim-secret encryption, PIN cannot open, resume matrix reveal-only/recommit/restore/delete, wiring) + 7 sender-cancel (mirror guards, race gate, v/t link modes, manifest contract mode, cancelled totals, wiring) + 5 judge-path (PIN/claim above fold, demo PIN hint, claimed scroll, proof first-screen txs, hero labels) + 6 mistake-proof send (ambiguous 1.000 refused, decimal comma 0,5 parses, weak PINs refused, read-back words, batch guard, two-step wiring) + 11 expiry-race gate (exact expiry-2/-1/expiry/+1 boundaries for start/commit/reveal/refund, double-holder blocked by name, malformed chain state blocks, EN/ID copy, fresh-gate wiring before activation spend) + 11 ambiguous-kill reconcile (refund-event/merge-ops hash+float recovery unique-or-null, stale-batch journal never resurrects, disjoint merge no pollution, final row never regresses, cross-tab lock wiring) + 10 mid-envelope checkpoint/wallet-restore (write-ahead refunding/refunded/reclaiming stages, receipt counts principal only once landed, journal seq + dual-store pick, resume merge keeps pre-death hash, secret-input gate, wiring) + 8 close-out interruption journal (whitelist storage shape, refund-then-die resume, poisoned-storage strip, receipt CSV no-codes/formula-guard, interruption drill, fresh-ledger race wiring) + 7 batch close-out (manifest transient codes, expired refund+reclaim plan, claimed/unexpired/sender-mismatch untouched, strict expiry boundary, summary, wiring) + 7 organizer-recovery (manifest/history round-trip, codes dropped never stored, link/id mismatch + foreign link rejected, re-import no-op, conflict named, wiring) + 11 post-claim move-out (spendable math,
  close-and-recover-reserve both assets, blocked named, backup guard,
  refresh restore, preview-before-send wiring) + 8 stranded-activation-rescue (stable net
  1.05/2.6, XLM top-up net 0.25/1.3, trustline-only, drained/unknown
  blocked named, Horizon-ops recipient discovery, preview-before-PIN
  wiring) + 5 batch-amplop + 7 history/countdown/WA/error +
  6 agent-plan + 5 claim-rescue + 4 agent-import + 3 recipient-i18n +
  6 destination-preflight + 7 sender-funded-activation + 7 batch-activation +
  7 expiry-desk + 7 sponsored-reserve (float math, mode/sweep from chain
  state, tiny-claim sizing, wiring) + 7 walletless-stablecoin (asset/SAC
  registry, trustline verdicts, sponsored-trustline sweep order, totals
  never mix assets, WA asset, i18n, wiring) + 7 batch-stablecoin
  (two-balance plan/affordability, fingerprint per asset, manifest/
  reconcile/agent-plan asset-aware, wiring) tests,
  Rust **16/16** (3 sender-cancel: garbage-commit grief cannot block, non-sender/after-claim/after-expiry blocked, cancel-vs-reveal one principal + 4 happy/attacker paths
  + 7 adversarial boundary tests + 2 expiry-race tests: reveal at expiry beats refund, refund at expiry+1 beats reveal, two recipients one envelope exactly one principal: reveal without commit, wrong secret,
  commit too fresh / window passed / re-commit, double reveal, create
  guards, commit-too-close-to-expiry, pooled-escrow isolation, secret
  length bounds), `npm run verify` **41/41**, `make prove` all-pass (47/47 + 44/44 regenerated + label gate + JS 260/260 + verify 41/41, one artifact), `make prove-cleanroom` all-pass from a fresh copy with prove outputs absent (42.6s, hashes 10/10).
- Walletless-stablecoin playthrough (`../validation/sisir7-playthrough.py`,
  390×844, **live testnet 9/9**): sender picks USDX test stablecoin, faucet
  trustline + 100 USDX in one press, locks **25 USDX + 2.6 XLM float**
  (claim #17, PIN) → recipient page in Bahasa Indonesia names the sponsored
  trustline, wrong PIN rejected → claim to a nonexistent wallet: activation
  sponsors account + USDX trustline in the create tx, zero friendbot →
  sweep pay-excess→revoke-trustline→pay-excess→revoke→merge → Horizon
  **25.0000000 USDX + 2.5902472 XLM**, recipient `num_sponsored` 0, sender
  sponsoring 0, activation 404. Experiment first (claim #16, same numbers:
  25 USDX + 2.5912865 XLM) proved the float sizing and sweep order, and
  that a fresh classic asset's SAC must be deployed before escrow create
  (`Storage MissingValue` otherwise — the faucet ensures it). Screenshots
  34–36.
- Batch-stablecoin playthrough (`../validation/sisir8-playthrough.py`,
  390×844, **live testnet 9/9**): batch asset USDX, Sari 10 + Budi 15
  previewed as two balances (**25 USDX + 5.4 XLM** upfront, 2.6/envelope)
  → faucet 100 USDX → both envelopes funded (claims #18/#19, reconcile
  2 open 25 USDX, activation funded 5.2 XLM) → Sari voucher code (wrong
  code rejected first) claimed to a nonexistent wallet, account+trustline
  sponsored, zero friendbot → Horizon **10.0000000 USDX + 2.5899875 XLM**,
  recipient `num_sponsored` 0, her activation 404, sender still sponsoring
  2 entries (Budi envelope #19 alive). Screenshots 37–39.
- Sponsored-reserve playthrough (`../validation/sisir6-playthrough.py`,
  390×844, **live testnet 9/9**): batch Sari 3 + Budi 2 previews
  **7.8 XLM upfront** (was 9.6) → both envelopes funded with sponsored
  activation (1.3 each) → voucher 1 (claim #14) claimed to a nonexistent
  wallet created by sponsored reserve (0.15 XLM headroom, zero friendbot)
  → sponsorship revoked, leftover merged, Horizon balance
  **4.2904362 XLM** (3 + 1.3 − fees), recipient `num_sponsored` 0,
  activation 404, sender sponsors only envelope 2. Screenshots 31–33.
  Experiment first proved the edge rules live: revoke below reserve =
  `op_low_reserve`, merge while sponsoring = `op_is_sponsor` — hence
  pay-excess→revoke→merge sweep and bigger float for tiny claims.
- Improve playthrough (`../validation/improve-playthrough.py`, 390×844,
  **11/11**): history totals/filter/search, ticking countdown on both pages,
  WA resend + receipt with PIN provably absent, friendly wrong-PIN error,
  proof card. Screenshots 12–14.
- Batch-expiry playthrough (`../validation/sisir5-playthrough.py`,
  390×844, **live testnet 9/9**): batch Sari 3 + Budi 2 on its own
  2-minute trial deadline → both envelopes funded (claims #12/#13) →
  chain passed both expiry ledgers (waited 137s) → one press
  *Refund all expired*: 2 refunded, 5 XLM back to sender, 2 activation
  leftovers named → envelope #12 activation reclaimed with its voucher
  code, merged back, activation account 404 on Horizon → sender net
  spent **2.2293844 XLM** (envelope #13's still-reclaimable 2.2
  activation + fees). Screenshots 28–30.
- Batch-activation playthrough (`../validation/sisir4-playthrough.py`,
  390×844, **live testnet 7/7**): preview 5 + 4.4 activation + 0.2 reserve
  = 9.6 XLM needed upfront → 2 vouchers funded (blob 123 each, 2 activation
  txs, reconcile activation 4.4) → voucher 1 claimed to a fresh nonexistent
  wallet created by activation, zero friendbot on the recipient path →
  Horizon balance **5.1908196 XLM** (3 + 2.2 − fees), activation account
  404 after merge; history reclaim buttons on both batch rows.
  Screenshots 25–27.
- Batch playthrough (`../validation/newdoors-playthrough.py`, 390×844):
  list → preview totals → 3 vouchers with QR + unique codes → retry does
  not double-fund → voucher claimed to win state → ledger 1 claimed /
  2 open; batch-label XSS inert, no overflow. Screenshots 08–09.
- Phone-size playthrough (390×844, headless Chrome/CDP,
  `../validation/playthrough.py`): sender → QR (decoded back to the exact
  link) → recipient wrong-PIN rejection → claim, for both PIN and strong
  code, plus stored-XSS label check and no-horizontal-overflow checks.
  Screenshots in `../validation/screenshots/`.

## License

MIT — see `LICENSE`. Vendored browser builds keep their own notices
(`web/vendor/NOTICE`).

## Status (honest)

Working: contract deployed + E2E-verified on testnet, sender/recipient UI
with Freighter + in-page wallet, sponsored-reserve recipient activation (1.3 XLM float, no
friendbot on single-claim or batch-voucher recipient paths), QR/link sharing, on-chain status/refund,
batch amplop distribution with per-envelope sender-funded activation
(demo + testnet validated: batch claims #6/#7/#8 on testnet, #6 claimed;
batch-activation voucher claimed live, balance 5.1908196 XLM; batch expiry
bulk-refund + activation reclaim proven live, claims #12/#13;
sponsored-reserve batch claim #14 live, balance 4.2904362 XLM), walletless
stablecoin single claim (USDX test stablecoin, sponsored trustline, claims
#16/#17 live, 25 USDX + ~2.59 XLM) and **batch stablecoin envelopes**
(two-balance plan/manifest/reconcile/agent-plan), history dashboard + live expiry
countdown + WA resend/receipt + friendly errors + organizer recovery
(manifest/history CSV import on a new device), judge proof card
(`web/proof.html`), offline demo. Not built (roadmap, not claimed): mainnet
(USDC + real issuer), anchor cash-out to IDR, native app.

## Claim-link rescue (recipients with a broken link)

Recipients rarely arrive with a clean link: it is forwarded inside a chat
message, copied half-way, or printed on a voucher whose QR will not scan.
Opening `claim.html` without a fragment is no longer a dead end — paste the
link (surrounding chat text is fine) or scan the voucher QR with the camera
(`BarcodeDetector`, where the browser supports it; paste always works). Only
the `#t.`/`#d.` fragment is extracted and applied on the same page, so a
pasted link can never redirect the recipient to another host; a truncated
link is named as cut off with the next action instead of failing silently.

## Agent distribution desk (agents propose, humans approve)

An AI agent or payroll script proposes a distribution and gets back a
policy-checked, machine-readable **dry-run plan** — budget cap,
per-envelope cap, fee reserve, expiry bounds, duplicate labels,
affordability — with a stable fingerprint and per-envelope idempotency
keys, so a retrying agent can never double-fund. The plan contains **no
claim codes, secrets or links** and `approved: false`: codes are generated
only when a human funds the plan in the Batch amplop flow.

```sh
printf 'Ibu Sari, 25\nPak RT, 10\nBudi, 5\n' | node tools/agent-plan.mjs - --balance 100 --budget-cap 60
# exit 0 = plan ok · exit 2 = violations (JSON still printed) · nothing is funded
```

Same plan from the UI: **Agent plan (JSON, dry-run)** under Batch amplop.
The loop closes with **Import agent plan (human approve)**: the imported
plan is re-derived from its envelopes and must match its own fingerprint,
totals and idempotency keys under its stated caps — a tampered amount, a
self-approved (`approved: true`) plan, or a plan smuggling claim codes /
secrets / links is rejected whole and the batch list stays untouched.
Import only fills the list for human review; funding is still the human's
button press, and codes are generated then, never imported.

## Recipient page in Bahasa Indonesia

The recipient is often a parent in the village, not an English-speaking
crypto user. The sender picks the recipient-page language (Bahasa
Indonesia by default); claim links carry `?lang=id` in the query with the
encrypted-secret fragment untouched, the claim page offers an EN/ID
toggle that sticks on the device, and every recipient string (rescue,
steps, countdown, errors, win state) exists in both languages — pinned
by a test that the two string tables have identical keys.

## Truly walletless: destination preflight

On Stellar a fresh `G...` address does not exist until it holds the base
reserve (0.5 XLM × (2 + subentries + sponsoring − sponsored) = 1 XLM for a
plain account). The claim page therefore checks the destination wallet
**before commit** (`web/preflight.js`, Horizon account read): missing
(404) or below reserve + 0.05 XLM fee buffer is blocked with the next
action named in the recipient's language ("use *Claim to a new wallet for
me*, or fund that wallet first — nothing was committed"), malformed
payloads read as unknown and never wave through, and the new-wallet path
polls briefly after friendbot funding. The claim card also explains the
reserve up front ("Belum punya dompet? Tidak apa-apa."). Boundary is
stroop-exact and unit-tested (1.0000000 XLM = low, 1.0500000 = ready,
subentries raise the minimum, sponsored lowers it). Live Horizon check
14 Dec 2026: funded account → `ready`, fresh random `G...` → HTTP 404 →
`missing` (`../validation/sisir2-horizon-preflight.json`).

## Sponsored-reserve activation (no friendbot, float 2.2 → 1.3 XLM)

Friendbot does not exist on mainnet, so neither the single-claim nor
the batch-voucher recipient path leans on it. At send time the sender
**sponsors the reserve** of a one-claim activation wallet and funds it
**1.3 XLM** (was 2.2 before sponsored reserves: the activation wallet no
longer needs its own 1 XLM reserve on top); the sender page shows the
full upfront total (claim + 1.3, plus small fees) before locking. Tiny
claims (<0.72 XLM) carry a bigger float (`2.02 − amount`) so the final
sweep can always revoke the sponsorship and merge. The activation seed rides
PIN-encrypted in the claim link next to the claim secret (payload v2,
123-char blob; v1 demo/old links still work), so a copied link alone can
neither claim nor drain it. At claim time the activation wallet
sponsors the recipient's reserve and `createAccount`s them with
0.15 XLM fee headroom (minimum balance 0 while sponsored), or tops up a
low Freighter wallet by its exact shortfall; malformed preflight
(`unknown`) never spends activation money. Legacy pre-sponsored links
(activation funded 2.2 unsponsored) still claim via the old 1.15 create
— the claim page reads the activation account from Horizon and picks
the path by chain state, never by guessing. After the reveal the
sponsorship is revoked once the recipient balance covers its own
reserve (pay-excess first for tiny claims) and the activation leftover
is `accountMerge`d into the recipient —
the activation money is not burned, it lands with them (1 XLM of it stays
locked as their own reserve). If a claim is never made, the activation
funds stay in the activation wallet; the sender reclaims them from the
history row (*Reclaim activation*, PIN/code decrypts the seed on-device;
batch rows included), the escrow itself still refunds to the sender after
expiry. Batch: the organizer preview shows principal + 1.3 XLM/envelope sponsored
activation + fee reserve as one upfront total, agent-plan totals and
budget cap include activation, and a retry reuses the pending activation
wallet keyed by batch fingerprint + index.

## Walletless stablecoin (sponsored trustline, float 2.6 XLM)

Remittance recipients should receive dollars, not volatile XLM — but a
classic Stellar asset needs a trustline, and a trustline needs a 0.5 XLM
reserve a walletless recipient does not have. TitipKlaim's activation
wallet now sponsors **both** the recipient account and its USDX trustline
in the same transaction that creates the wallet, so the recipient needs
no wallet, no XLM and no friendbot; the claim page reads the asset from
the escrow's on-chain token (SAC) address and blocks unknown tokens and
missing trustlines **before** commit, so a reveal can never fail on a
missing trustline after the secret is exposed. Float is **2.6 XLM** per
stablecoin envelope (vs 1.3 XLM for an XLM claim): the activation must
stay above its 1.5 XLM minimum while sponsoring three entries, and the
recipient must end holding the 1.5 XLM account+trustline reserve before
the last sponsorship revokes — sweep order pay-excess → revoke-trustline
→ pay-excess → revoke-account → merge, proven live twice (claims #16
experiment, #17 through the UI: 25 USDX + 2.5902472 XLM, sponsorships
fully revoked, activation 404). USDX is a worthless testnet stablecoin
with an in-page faucet (trustline + 100 USDX, SAC ensured) so judges can
run the path end to end; the faucet issuer key in `web/stellar.js` is a
labelled testnet-only key. On mainnet this slot is USDC and its real
issuer — same escrow, same sponsored-trustline activation. Batch
envelopes carry the same asset choice (see Batch amplop above): principal
in USDX, 2.6 XLM float per envelope, two balances planned and checked
separately before the first envelope funds.

## Stranded-activation rescue (created but never revealed)

The one named trap left in activation: the recipient wallet gets created
(activation sponsors its account, plus trustline for stablecoin) but the
claim is never revealed — tab closed, envelope expired unclaimed. Merge
while sponsoring fails `op_is_sponsor` and revoke below the recipient
reserve fails `op_low_reserve`, so the whole float (~1.15 of 1.3 XLM,
~2.45 of 2.6) used to strand. *Reclaim activation* now previews exact
numbers from chain state **before** asking the PIN — the sponsored
recipient is discovered from the activation wallet's own Horizon
operations, since the sender page never learned that address — then
rescues: lift the recipient to their own reserve + 0.05 fee buffer (a
still-open claim stays claimable), revoke the sponsorship(s), merge the
rest back to the sender. Stablecoin shape interleaves pay-excess →
revoke-trustline → pay → revoke-account → merge and nets **~1.05 of
2.6 XLM** back, recipient keeps 1.55. XLM shape is a genuine deadlock
(activation holds ~1.15 with a 1.0 minimum while sponsoring, recipient
shortfall is 0.90), so the sender temporarily tops the activation
wallet up 0.752 XLM — named in the preview — and nets **0.25 of 1.3**
back, recipient keeps 1.05. The locked principal escrow is never
touched; drained floats and unknown sponsoring shapes block named
instead of burning fees.

Live proof (15 Dec 2026, `../validation/sisir9-rescue-live.mjs`, real
`web/stellar.js` executor, **10/10**): both stranded shapes built on
testnet (activation sponsoring 3 / 2, recipient never revealed, old
sweep-to-sender blocked named), preview discovered the recipient and
quoted net 1.04996 / 0.24997 XLM; after rescue activation accounts are
404, recipients sit at exactly **1.5500000 / 1.0500000 XLM** with
`num_sponsored` 0, sender net deltas **+1.0499100 / +0.2499300 XLM**
(merge txs `96e53fa1028c2c4e4828cbc1471c87394972e143e8ba8210ce3a010ec2cba716` /
`44096263c7ce775aeb2916ba92f4182656ba9c019c82343bd18571a3ebce80a8`).

## Post-claim move-out (use the money, close and recover the reserve)

Claiming used to end at a cliff: balance + secret on screen, no way to
spend from the claim page, and a refresh after claiming never restored
the backup panel. The done panel now carries a backup-confirmation
guard (leaving the tab warns until the secret is confirmed saved or the
money is moved out; refresh restores backup + move-out from the tab's
saved wallet) and a move-out card in the recipient's language: paste a
destination, preview exact numbers from Horizon state (destination
checksum validated, trustline/reserve checked, send disabled until
preview), confirm, send. Partial send keeps the reserve; **send
everything and close** recovers even the reserve — stablecoin is
payment → trustline removal → accountMerge in one tx, XLM close to a
brand-new address is createAccount → merge in one tx. Blocked shapes
(no-trustline destination, missing stablecoin destination, self-send,
over-spendable, other subentries) are named with the next action and
move nothing.

Live proof (15 Dec 2026, `../validation/sisir10-moveout-live.mjs`, real
`web/stellar.js` executor, **9/9**; recipient end-state built via
activation + sweep, egress outage weathered by watcher): USDX recipient
100 USDX + 2.59991 XLM, sponsored 0 → close-move-out
`2d43f35c9573ab94437955fc4bad541be73892df5b26021e65fbd18fd2cd41bb`,
recipient 404, destination +100 USDX exactly and **+2.59988 XLM**
reserve delta (preview 2.59891); no-trustline destination blocked named
with balance untouched. XLM recipient 6.29995 XLM → close to a missing
address `10f3158df920df400a4f9b70a20ccb937ae2ed9135dc3a7e6cf204b9cca64fb5`,
recipient 404, new destination holds **6.29993 XLM** reserve included.

## Organizer recovery (new device, manifest/history import)

Sender history lives in one browser's local storage, so a new phone or
cleared site data used to orphan every envelope — no status check,
refund, WhatsApp resend or activation reclaim — even though the
organizer kept the exported CSV. *Recover history from CSV* in the
history card imports both files this app exports (batch manifest and
history CSV) and restores the desk: rows, totals, QR/WA resend (manifest
links), refund and reclaim buttons. Claim codes inside a manifest are
read past and **never stored** on the new device (the file stays the
only bearer copy); a claim link must point at `claim.html` and its
fragment id must match the row, unknown assets/statuses/amounts and
unfunded rows are rejected with named reasons while good rows import,
existing rows always win, a conflicting duplicate is named not
overwritten, and re-importing the same file adds nothing. Newer
manifests also carry the activation wallet address so activation
reclaim survives recovery (older manifests import without it). The CSV
only restores the desk — *Check status* re-reads status, amount, asset
and expiry ledger from the chain, which also re-enables bulk refund
for recovered rows.
## Batch close-out (one manifest press: refund + reclaim floats)

Closing an expired batch used to be fragmented: *Refund all expired*
returned escrow principal in bulk, but every activation float stayed
behind for a row-by-row reclaim re-typing each envelope's code.
*Close expired batch from manifest CSV* closes the whole batch in one
press: pick the manifest, chain state is re-read per envelope, a
confirm names the totals, then each expired-open envelope refunds its
principal and reclaims its activation float to the sender wallet.
Codes are used in memory for that run only and **never stored**;
claimed envelopes are never touched (any leftover belongs to the
recipient), still-open envelopes are never touched (the recipient may
still claim walletless), the connected wallet must be the on-chain
sender, and re-running the same manifest is idempotent (settled rows
skip by name). *Refund all expired* also backfills recovered rows'
deadlines from chain in the same press. Live testnet playthrough
390×844 **12/12** (`../validation/sisir12-closeout-playthrough.py`):
USDX batch Sari 10 + Budi 15 on a 2-minute deadline (claims #24/#25)
→ chain passed expiry (sender sponsoring 4, 75 USDX) → one manifest
import: 2 refunded (**25 USDX** principal back — first live stablecoin
expiry refund) + 2 activation floats reclaimed (~5.2 XLM net), refund
txs `857adffcf59872c64bac476683133974ab5ed3fe4a33cff67ef9807d078cf9f9` / `2227d1042e9f0546be88b85644be9e0fbd7071858ebc903d39a36e705df392ec`, reclaim txs `e8c9e13dbbb2587c787bf39af4f6e6e840fe1aa300c5c7b4f1b73888a9bc86e6` / `a2ba84a1b98bc16354ce9dfabd5cce657a9fd2d307c6c8812320bc108e7aff06` → sender
100 USDX, sponsoring 0, both activation wallets 404, localStorage
provably code-free, re-run 0 refunded / 2 already gone.


### Interruption-proof close-out + audit receipt

If the browser dies mid close-out (battery, tab closed), a per-row
**journal** persisted after every envelope survives in localStorage —
public facts only (claim id, label, asset, stage, tx hashes, amounts);
a strict whitelist means code/link/seed can never enter it, so the
transient-code rule is unchanged. On reload the sender page shows a
resume banner ("1/2 done, #32 pending — already refunded, only the
activation float is left; re-import the same manifest to resume"),
settled rows skip against chain truth, and each row's expiry is
re-checked against a **fresh ledger** inside the loop (not the
pre-confirm snapshot) so a claim landing mid-run is never raced.
**Download close-out receipt CSV** exports the auditable record for
THR/payroll/aid files: per-envelope stage, principal refunded, float
recovered, refund/reclaim tx hashes, totals — deliberately **no claim
link/code columns**, spreadsheet formula-injection guarded. Local
phone-surface check 390×844 **7/7**
(`../validation/sisir13-ui-check.py`, screenshot 44): seeded
interrupted journal → reload → banner + receipt button, stored
journal code-free, in-browser receipt incomplete with txs, complete
2/2 state, overflow 0. (Journal/receipt are local; the live close-out
itself was proven in SISIR12 12/12.)

### Mid-envelope checkpoints, durable journal, wallet restore (live kill drill)

The journal now checkpoints **inside** each envelope — `refunding`
before the refund tx, `refunded` + tx hash the moment it lands (before
the float reclaim starts), `reclaiming` before the sweep — so dying
mid-envelope no longer leaves the record saying "planned" with the
refund hash lost; the banner names in-flight rows and the receipt
counts principal only once the refund actually landed. The live drill
then found a deeper hole: Chrome commits `localStorage`
asynchronously, and killing the browser seconds after a checkpoint
lost the journal entirely. Checkpoints now also write to
**IndexedDB and await the transaction commit** before the next money
step; on load the newer copy wins by sequence number. And because the
in-page sender wallet lives only in `sessionStorage`, the wallet card
now has **Restore wallet from backed-up secret** (format-gated,
password field cleared on use, secret never in `localStorage`) — the
resume banner's "connect the sender wallet" is actually satisfiable
after browser death. Resuming merges the interrupted journal so the
pre-death refund hash survives into the final receipt.

Live proof (15 Dec 2026, `../validation/sisir14-live-drill.py`, 390×844,
**13/13**, claims #30/#31): USDX batch Sari 10 + Budi 15 expired →
close-out started, row #30 refund landed and checkpointed
(`a7fdddf2…`) → **Chrome process killed** before its float reclaim
(harness delays the code-decrypt KDF 25s only to widen the kill
window; refund, kill and resume are real) → relaunch same profile:
banner "0/2 done, 1 already refunded, only the activation float is
left", session wallet gone → restored sender from backed-up secret
through the UI → re-imported manifest → **1 refunded (row #31 only,
no double-refund) + 2 floats reclaimed**, sender back to 100 USDX,
sponsoring 0, activation wallets 404, receipt complete 25 USDX with
the pre-kill refund hash, `localStorage` free of codes and secret,
screenshot 45. Two earlier drill runs each caught a real bug first
(localStorage loss → IndexedDB; receipt hash loss → resume merge) —
claims #26/#27 and #28/#29 closed the same way on-chain.

### Ambiguous-kill reconciliation + journal lineage guards

Dying *after* a close-out tx is accepted but *before* its hash is
journaled (`refunding`/`reclaiming` stage, no hash) used to leave the
final receipt "complete" with blank hash/float forever — on resume
the chain already moved, so no new tx ever runs. Resume now recovers
the record from public chain data, unique match or nothing: the
refund tx from the contract's `("refund", id)` event (RPC `getEvents`,
exact topic + amount, paged to the latest ledger; older than RPC
retention honestly stays blank), and the float sweep from Horizon's
`account_merge` operation into the sender plus its credited amount in
the tx effects (a merge into the recipient is not a reclaim). Lookups
are best-effort and never block the reclaim. Two lineage guards ride
along: the dual-store journal pick now compares start time before
sequence (seq resets per batch, so a stale IndexedDB copy of an old
batch can no longer resurrect over a new one), resume merge only
merges on overlap and keeps rows missing from the fresh plan, final
rows never regress — and a Web-Locks cross-tab lock refuses a second
concurrent close-out in the same browser with a plain message.

Live proof (15 Dec 2026, `../validation/sisir15-live-reconcile.mjs`,
read-only, **10/10**): pretending the SISIR14 drill hashes were never
journaled, `findRefundTx` recovered both refund txs for claims
#30/#31 exactly from contract events (wrong amount recovers nothing),
`findReclaimMerge` recovered both float-merge txs + 2.5999900 XLM
credit from Horizon (foreign destination recovers nothing). UI check
390x844 **6/6** (`../validation/sisir15-ui-check.py`, screenshot 46):
in-flight banner, stale-batch pick, cross-tab lock refusal with
journal untouched, reconciled receipt complete.

### Expiry-race gate (recipient + refund)

The recipient page used to read chain status + ledger once at load,
then create/fund the wallet (spending the sender's activation float),
preflight and commit with no fresh recheck. Starting 1-2 ledgers
before expiry — commit needs `now+2 <= expiry`, reveal `now <= expiry`,
refund `now > expiry` — or being the second holder of an envelope the
first already claimed, burned float and effort before commit reverted
generically. `web/race.js` is a pure gate consulted with **fresh**
chain state before any money moves (activation spend), again before
commit, and before reveal/retry; the organizer's single refund is
gated the same way. Too-late / already-claimed / already-refunded /
unknown state block by name in English and Bahasa Indonesia ("nothing
was spent"), the last commit/reveal ledgers warn loudly, and malformed
chain state never guesses. Boundary proof: JS 11 tests + Rust 2 tests
(commit at expiry-2, reveal at expiry wins over refund; commit at
expiry-1 blocked, refund at expiry blocked, refund at expiry+1 wins;
two recipients, exactly one principal transfer, escrow ends empty),
UI check 390x844 5/5 (screenshot 47). Honest limit: a concurrent claim
landing *between* the fresh check and the commit tx can still strand
the float in the fresh wallet — recoverable via stranded-activation
rescue, not eliminated; the gate removes the deterministic losses.

## Mistake-proof send (sender-error door)

Cancel exists (v3, below) but a landed claim is final, so the safe
moment is still before locking. Sending is now two steps: **Review before locking** reads the
envelope back — amount in grouped digits *and words* ("500 XLM (five
hundred XLM)", the 50-vs-500 typo catcher), recipient label, deadline,
full upfront total, unlock method, and the cancel-until-claimed warning — and only
the confirm press locks. Editing any field disarms the review.
Amount parsing refuses to guess across locales: Indonesian decimal
comma `0,5` parses as 0.5 and full formats `1.000,50` / `1,000.50`
parse, but `1.000` is refused by name (thousand-grouping in Indonesia,
decimal in crypto — a silent 1000x under-send). Guessable PINs
(123456, 000000, sequences, repeated patterns) are refused with the
reason; 50+ on a 6-digit PIN warns toward the strong claim code.
Batch amounts inherit the same guard (`Ibu Sari; 0,5` works).

## Resumable claim (tab/browser death)

The fresh recipient wallet + claim stage (wallet → activated →
commit-submitted → committed → reveal-submitted) are journaled on
the device, wallet secret encrypted with the 128-bit claim secret
(the 6-digit PIN alone cannot open it; opening needs link+PIN, same
as claiming). Reopening after tab/browser death or network loss
resumes the **same wallet**: a landed commit inside its window goes
straight to the final step (no second activation spend, no second
commit); an unknown commit landing re-commits the same wallet rather
than revealing blind; a claimed envelope restores backup + move-out.
The journal is deleted once the backup is confirmed, or on
refund/cancel. Proven live on testnet (SISIR22): 6 XLM envelope #3,
commit `d0a548fd…`, in-memory wallet dropped, journal reopened the
same wallet, reveal `d59f74f1…` paid 6 XLM.

## Sender cancel (v3 contract)

Wrong amount or wrong person after locking no longer means waiting out
the deadline (up to ~30 days): the sender can cancel any Open envelope
up to expiry and the principal returns immediately; the claim link dies
(recipient page says cancelled, in EN/ID, before any float is spent).
Cancel is sender-only and atomic against reveal — exactly one principal
transfer can land; cancel after a claim, double-cancel, non-sender
cancel, and reveal after cancel all revert. It is deliberately not
"pre-commit only": commits are per-recipient and unenumerable, so gating
cancel on "no commit exists" would let any funded account grief-lock
every envelope with a garbage commit until expiry. A recipient who
committed but has not revealed loses nothing of their own (activation
float is sender-funded and stays reclaimable per row). Past expiry the
permissionless refund owns the return. UI: "Wrong amount or person?
Cancel & reclaim" in the result panel (first screen after create,
y=548/844) and per history row, both behind a fresh chain-state gate,
sender match, and a read-back confirm naming amount/label.

Live on testnet v3 `CBI7TP7FHFL4T6SLJF5QWOAWNFRXVEA2XO535NKXMTVQMM4SHWFOZTW4` (wasm
`25b39efdb3fba6416f07145ac58880f1b69edbe8a8a5348d13c2ff0ab9aded26`):
create 7 XLM `41e7dc2e…` → stranger garbage-commit + recipient commit →
sender cancel `d78bfc41…`, 7 XLM back, status Cancelled; twin 5 XLM
`1a2bf223…` claimed `4e743b60…` with cancel-after-claim reverting.
New envelopes use `#v.` links on v3; legacy `#t.` links, rows and
manifests keep resolving to v2 `CB3I7YSMQEBJ5R4ZHJ2FHMUBGM4ZR3UIDHK2HHRTKMPF6Y3447LTRGGU`.
