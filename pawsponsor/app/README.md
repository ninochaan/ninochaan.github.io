# PawSponsor — static web demo

Open `index.html` (or serve this folder) on a phone or desktop. No build step,
no network calls, no paid APIs, no PetFinder data — demo animals are synthetic.

## What a judge can do in under a minute
1. Add a brand-new animal (form, optional local photo) → campaign rank,
   conversion and urgency scores with per-factor explanations and fix-it tips.
2. See three suggested sponsorship amounts anchored to real monthly care cost
   (each states days of care covered), nudged by urgency.
3. Download / share a 1080×1350 PNG share card rendered on a local canvas.
4. Record a pledge (demo only — no payment taken) with local anti-abuse:
   honeypot, too-fast-fill check, rate limit (3 / 10 min), 24 h duplicate
   dedup, amount bounds. Pledges persist in `localStorage` and can be cancelled.
5. See the campaign board re-rank: urgency-weighted, not upload order.

## Model honesty
`model.js` is v0.7.0 (sisir32): proportional-odds cumulative logit
on all five AdoptionSpeed levels, 64 identified features refit on
the Kaggle starter train.csv (n=14,993, joined; test n=2,250),
pattern routing by stated fields (bare 0.644, breed/state-only
0.679, full 0.695; v0.7 adds breed/state listing-supply frequency,
val-selected, test bootstrap CI touches 0 — stated), plus a medical
guardrail: starter medical cases are 3.4% (serious n=34), subgroup
test AUC 0.575 (n=75, val 0.674), so medical scores get a val-fit medical-only Platt
recalibration (test medical log-loss 0.691->0.660, nonmedical
unchanged), a flagged rough read, a guaranteed board slot inside
the urgent quota, an unranked review lane, and a splitter floor
(splitter RM to medical 0%->19.9% synthetic; medical ever shown
50.9%->88.1% over 14 rotation days, -2.7% expected conversion/slot).
Wait/photo-quality/cost/breed-popularity/pressure keep centred
synthetic priors (starter cannot identify them).

## Board policy (measured, synthetic n=4,000, top-10% exposure)
Single blend 0.55·conv+0.45·urg: 28.0% convert, 71.3% urgent.
Quota 30% urgent-reserved + 70% conversion (shipped): **50.7% convert,
42.0% urgent**. Conversion-only: 62.5% convert but urgent collapses to
20.7% and seniors to 0%. Counterfactual levers price each shelter fix in
conversion points; the monthly goal bar shows RM covered / gap.

## Money flow (production)
Pledge here → pay via the shelter's own payment provider → funds land with the
shelter. PawSponsor holds no money and takes no cut of donations. Static
hosting + client-side inference ⇒ running cost ≈ RM0 per 1,000 visitors.

## Tests
```
node tests/model.test.js
```
Playthrough: serve the folder, add an animal, download the card, pledge,
pledge the same amount again (must be blocked as duplicate).

## Sisir20 additions
- Shelter bulk CSV import (paste, ≤50 rows, per-line errors, duplicates
  skipped) + ranked-board CSV export — shelters keep lists, not forms.
- Budget splitter: one monthly budget across ≤3 animals, greedy RM5 steps
  on urgency-weighted sqrt(gap coverage). Synthetic boards of 20, RM100:
  urgent-weighted coverage 0.462 vs 0.174 top-conversion / 0.257 equal;
  51.9% of RM to senior/medical vs 0% top-conversion.
- Out-of-support honesty flag: inputs outside training ranges (or species
  "other") are labelled rough/extrapolation in the result panel.
- Payload now ~58 KB (~19 KB gzipped), still 0 API calls.

## Sisir22–23 additions
- Photo quality measured from uploaded pixels on-device (heuristic, not
  trained CV; slider override). Fixtures: good 9.35 vs blur 7.51 / dark
  6.33 / blown 4.87 / flat 1.50, pairwise 30/30.
- Daily board rotation: 10 slots/day, least-shown first from
  quality-capped pools (3x urgent slots, 2x conversion slots), exposure
  ledger in localStorage, 24-animal synthetic demo shelter button.
  200 boards x 40 animals x 14 days: urgent ever shown 33% -> 77%,
  distinct shown 10.0 -> 22.6/40, expected conversion 56.3 -> 55.6
  (-1.2%). Payload ~161 KB (~53 KB gzipped), still 0 API calls.

## Sisir24 additions
- Shelter statement: active pledges grouped per animal with pledge
  codes, once vs monthly separate, provider fee at the shelter's own
  entered rate (default 0%), net-to-shelter to the sen, CSV export
  with TOTAL row. 2,000 random ledger x fee scenarios reconcile vs
  independent sum, max error RM0.0000; cancelled pledges excluded.

## Sisir25 additions
- Score uncertainty interval: 90% Wald interval (logit scale) from the
  sandwich covariance of the shipped coefficients, shown under the
  scores. Method chosen by coverage simulation vs known synthetic
  ground truth (120 fresh n=3,400 datasets/target x 20 probes):
  diagonal-SE 100% coverage at 21/33pt width, Fisher 95.9%/91.6% at
  8.5/10.3pt, sandwich 89.6%/89.2% at 6.9/9.7pt (nominal 90%).
  Parameter uncertainty of a synthetic-trained model, not a promise
  about an animal. Payload 76,606B, gzip 25,040B (sisir26 edge hardening), 0 API calls.
