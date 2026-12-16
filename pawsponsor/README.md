# PawSponsor — ranked micro-sponsorship for shelter animals

Entry for PetFinder.my x Kaggle "AI Fur Good" ($50k, deadline
1 Mar 2027; joined as ninochaan, not yet submitted).

A shelter profile goes in. A ranked sponsorship campaign comes out:
conversion + urgency scores from small models running entirely on the
visitor's phone, priced amount tiers that state days of care, a budget
splitter for monthly donors, bulk CSV import for shelters, an honesty
flag when an animal falls outside the training data, and a share card.
No paid APIs, no server inference, about RM0 per 1,000 visitors. The
shelter keeps the money through its own payment provider; PawSponsor
never holds funds.

## Live demo

**https://ninochaan.github.io/pawsponsor/** — static, client-side,
no login. Open it on a phone: add a fresh animal (try Mochi, cat,
8 months, 120 days waiting, RM180/month, ongoing treatment) and score it.

Demo video: the 2:40 mp4 (`pawsponsor-demo-v1.mp4`) is currently a
project-workspace file only — it is not hosted in this repo and has
no public video URL yet. Its captions are included here at
`video/pawsponsor-demo.srt`.

## Run it
Open `app/index.html` in any browser, or serve the folder:
`python3 -m http.server -d app 8000`. No build step, no keys.

## Model
Pairwise-interaction ordinal refit on the Kaggle starter data
(n=14,993; protocol frozen before join). Val AUC 0.7061, test 0.6955,
RescuerID group-CV OOF 0.6777. Features the starter cannot identify
(photo quality, wait, care cost) keep documented centred priors; the
fix bundle headlines the starter-measured gain and gates on it
(zero-prior gate: 66% of held-out listings pass, cluster-bootstrap
95% CI 63–69%).

## Consolidated gate ablation (sisir45)
One surface (held-out val+test n=4,499), paired RescuerID
cluster-bootstrap CIs (10,000x, 2,395 clusters); ship rules were
predeclared. NB = model-counterfactual points minus effort cost
c/recommendation, not causal lift.

| Policy | Rec. share | NB diff c=0.5 (95% CI) | NB diff c=0.25 (95% CI) | Medical drop |
|---|---|---|---|---|
| τ=0 warning-only | 66.3% | — | — | — |
| Abstain medical/senior | 62.6% | −0.073 (−0.100–−0.051) | −0.082 (−0.110–−0.059) | 49.4pp |
| τ=0.5 | 55.2% | +0.024 (+0.021–+0.026) | −0.004 (−0.006–−0.003) | 7.1pp |
| Suppress marginal 6+-photo | 62.3% | +0.009 (+0.007–+0.011) | −0.001 (−0.002–0.000) | 2.0pp (CI 0–4.4) |
| Guardrail: suppress, medical/senior exempt (shipped) | 62.4% | +0.009 (+0.007–+0.010) | −0.001 (−0.002–−0.001) | 0pp by construction |

The guardrail arm is post-hoc against plain suppression's medical-bar
failure, faced a stricter predeclared bar, and passed both splits
(c=0.5 gain +0.010/+0.008 val/test, c=0.25 loss 0.001, retains 96% of
suppression's gain). Reused holdouts limit confirmation; nested
group-CV policy audit is the next validation step.

## Honest limits
Demo animals are synthetic; no real payment is taken; no live
PetFinder.my data is scraped or queried. Senior pool-include shipped sisir50 (senior slot share
5.29%->6.29% on 500 real boards, expected conversion -0.81%).
No shelter pilot yet — a named cap, not hidden.

## Tests
`node app/tests/model.test.js` (47/47) and
`python3 -m unittest discover -s model/tests` (11 tests; 1 starter-data test skips without the Kaggle starter download);
phone playthrough 390x844 in `app/tests/playthrough.mjs`.

## License
MIT — see `LICENSE`.
