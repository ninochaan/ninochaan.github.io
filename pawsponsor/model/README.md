# PawSponsor model — conversion + urgency (v0, synthetic)

DS/Modeling layer for the PetFinder.my × Kaggle "AI Fur Good" entry
(see `../PREP-20261215.md`). The web demo lives in `../app/`.

## Honesty first

The Kaggle starter dataset is **not yet accessible** (join / accept-rules
pending on the parent side), so v0 trains on a **fully documented synthetic
dataset** (`data/synthetic_pets.csv`, 4,000 animals, seed 42). Labels are
drawn from a known logit (`GROUND_TRUTH` in `train.py`) plus unobserved
noise. Held-out metrics therefore prove the pipeline recovers a known
signal — **they are not real-world performance** and must never be quoted
as such in the writeup. When starter data lands: replace
`generate_synthetic()` with a loader emitting the same columns, re-run
everything, report the real numbers even if lower. Nothing here scrapes
or queries PetFinder.my.

## Files

| File | What |
|---|---|
| `train.py` | Canonical pipeline: generator, fixed transforms, L2 logistic regression (numpy only), baselines, metrics, error analysis, JSON export |
| `paw_sponsor.ipynb` | Public-notebook draft, standalone (no import of `train.py`), executed end-to-end with outputs + figures. Code is extracted verbatim from `train.py` by `build_notebook.py` so they cannot drift |
| `paw_sponsor_model.json` | Coefficients + transform spec + web input map for client-side scoring |
| `metrics.json` | Full test metrics, baselines, calibration, subgroup error analysis, coefficient recovery |
| `data/synthetic_pets.csv` | The synthetic dataset |
| `tests/test_paw_sponsor.py` | 11 stdlib-unittest tests (no pytest/sklearn needed) |
| `figures/` | Notebook figures as PNG |

## Run

```bash
python3 train.py            # regenerates CSV + model JSON + metrics
python3 build_notebook.py   # rebuilds + re-executes the notebook
python3 -m unittest discover -s tests -v
```

Only numpy (+ matplotlib/nbformat for the notebook build). No sklearn in
this VM and pip install timed out; the hand-rolled logistic regression is
also a feature — identical code runs locally, on Kaggle, and its
coefficients reproduce exactly in JS (parity verified to float precision).

## Results (synthetic test split, n=600, untouched until final scoring)

| Target | Prevalence | AUC | Prevalence baseline | Heuristic baseline | Log-loss (base) | ECE | Lift@top10% |
|---|---|---|---|---|---|---|---|
| conversion | 0.337 | **0.674** | 0.500 | 0.643 (cute+photo) | 0.595 (0.639) | 0.018 | 1.73× |
| urgency | 0.402 | **0.702** | 0.500 | 0.679 (longest-wait) | 0.598 (0.674) | 0.040 | 2.08× |

Modest AUC is expected: unobserved label noise (SD 0.5–0.6 logit) caps it,
as in real adoption data. Lift is the product-relevant number.

Error-analysis headlines (full detail in `metrics.json` / notebook §3):
- Coefficient signs recover ground truth; magnitudes attenuate (label
  noise + collinear shelter-effort trio photo/count/story splitting one
  latent effect) — coefficients are **not** causal levers.
- `species=other` (~5% of data): conversion over-predicted
  (pred 0.348 vs observed 0.133, test n=30) — pool or collect more before
  trusting that slice.
- Conversion false positives are young, good-photo animals that still
  didn't convert; urgency false negatives are young/low-medical animals
  whose urgency came from unobserved factors.
- Subgroup AUC range: conversion 0.63–0.72, urgency 0.64–0.76.

## Web integration

`paw_sponsor_model.json` carries fixed transforms (no sample mean/std),
intercepts, coefficients, `web_input_map` (camelCase demo fields →
training columns) and `rank = 0.55·conversion + 0.45·urgency` matching
`../app/model.js` weighting. Optional shelter-side fields default
(photo_count 3, story_chars 120, cost RM150, popularity/pressure 0.5,
binaries 0). `../app/model.js` now ships these trained coefficients verbatim
(sisir19, 15 Dec); JS↔Python parity asserted to 1e-12 in app tests.

Demo check: senior medical cat waiting 400d → conversion 0.101,
urgency 0.958, rank 0.487; young healthy great-photo cat → 0.592 /
0.227 / 0.428. The overlooked animal surfaces on urgency — the point.

## Next (after join)

1. Download starter data, read rules (ID eligibility, category awards).
2. Swap loader, check target definition + `days_waiting` leakage timing.
3. Re-validate, subgroup exposure audit (senior/medical must not be
   buried by the conversion head), then freeze coefficients into app.
