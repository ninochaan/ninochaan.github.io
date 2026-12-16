# PawSponsor reproducibility lock (sisir39, v0.8.0)

Everything below reruns locally from the Kaggle starter data only.
No scraping, no external calls, publish/submit/host/video = 0
(owner-gated).

## Data

- Source: Kaggle competition starter `train.csv`, downloaded via the
  official Kaggle CLI after joining as ninochaan (rules accepted).
- Local path: `model/data/starter/petfinder-adoption-prediction/train/train.csv`
- Rows: 14,993. SHA-256:
  `589f0edc5cac690b64e123528025f7a5a571ffa096f620260187917b1c7c6e2b`
- Target: `AdoptionSpeed <= 2` (adopted within 30 days), prevalence 0.503.
- No listing-date column exists, so no temporal split (named, not hidden).

## Seeds and splits

- Headline split: stratified 70/15/15, `numpy.random.default_rng(42)`
  per class (train 10,494 / val 2,249 / test 2,250).
- Bootstrap CIs: 2,000 reps, seed 7. Group-CV folds: seed 42,
  inner calibration seeds 100+fold. Lever row-bootstrap: LCG seed 42.

## Environment (measured 16 Dec 2026)

- Python 3.12.3, numpy 1.26.4, scipy 1.11.4 (model scripts use only
  these + stdlib). Node v24.22.1 (app tests/playthrough).
- scikit-learn 1.9.1 was installed only to measure the GBM ceiling
  (val AUC 0.711, ensemble 0.7148, not shipped); no shipped artifact
  depends on it.

## Rerun map (each script prints the headline it reproduces)

| Claim | Command | Expected |
|---|---|---|
| v0.8 test AUC full/default/bare | `python3 model/starter_v6.py` | 0.6955 / 0.6798 / 0.6443 |
| RescuerID group-CV OOF (v0.7 protocol) | `python3 model/group_cv.py` | group full 0.6759, random 0.6862, delta -0.0103 |
| v0.8 group-CV interaction lift | `work/sisir39-20261216/exp_interactions.py` | group full 0.6759 -> 0.6777 |
| Medical/conversion AUC CIs v0.8 | `work/sisir39-20261216/audit_ci_v08.py` | full test CI 0.6741-0.7168 |
| Bundle/lever/sensitivity audits | `node work/sisir39-20261216/audit_bundle.cjs` (+ `audit_levers.cjs`, `audit_sensitivity.cjs`) | bundle mean +6.09pts, supported +1.89 |
| App tests | `node app/tests/model.test.js` | 35/35 |
| Model tests | `python3 -m unittest discover -s model/tests` | 11/11 |
| Judge-path local verify | `bash repo-prep/verify-local.sh` | payload + gzip printed, 0 external URLs |

## Cost table (measured, sisir39)

| Item | Value |
|---|---|
| Static payload (html+js+css) | 222,526 B |
| Gzipped | 74,819 B |
| Inference | client-side only, 0 API calls |
| Score latency (Node, this VM) | 218 µs/score (10,000 scores, full pattern) |
| Marginal cost per 1,000 visitors | ~75 MB static transfer once, then cached; RM0 compute |

## Honesty notes

- Test split has been read once per shipped version (v0.3-v0.8);
  variant selection is always val/group-CV only, and test bootstrap
  CIs that touch 0 are stated as touching 0.
- Photo quality / wait / care cost / breed popularity / shelter
  pressure are not in the starter data; they keep documented centred
  priors in the app, with a zero/half/full sensitivity range shown.
