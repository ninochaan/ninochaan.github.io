.PHONY: prove prove-cleanroom abuse-walkthrough abuse-contract seqfuzz-contract mutation-contract reviewer-bundle test verify serve
prove:
	node tools/prove.mjs
prove-cleanroom:
	node tools/cleanroom-prove.mjs
abuse-walkthrough:
	node tools/abuse-walkthrough.mjs
abuse-contract:
	cd contract && cargo test --offline --test sisir43_abuse -- --nocapture
seqfuzz-contract:
	cd contract && cargo test --offline --test sisir44_seqfuzz -- --nocapture
mutation-contract:
	node tools/mutation-check.mjs
reviewer-bundle:
	node tools/reviewer-bundle.mjs
test:
	node --test
verify:
	node tools/judge-verify.mjs
serve:
	python3 -m http.server 4173 --directory web
recovery-contract:
	cd contract && cargo test --offline --test sisir48_recovery -- --nocapture
interleave-contract:
	cd contract && cargo test --offline --test sisir49_interleave -- --nocapture
race-regression-contract:
	cd contract && cargo test --offline --test sisir50_race_regression -- --nocapture
