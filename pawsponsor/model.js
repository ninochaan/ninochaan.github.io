/* PawSponsor — client-side model. Pure functions, no network, no paid API.
   Coefficients v0.2.0-hybrid (sisir27): features the Kaggle starter
   identifies (age, photo count, story, health, sterilized/vaccinated,
   mixed, species, size) are REFIT on starter train.csv n=14,993
   (../model/starter_eval.py, frozen protocol, test n=2,250: AUC
   0.607 vs shipped-synthetic 0.557, heuristic 0.555, prevalence
   log-loss 0.693 vs refit 0.676). Features starter cannot identify
   (days waiting at listing, photo quality, monthly care cost, breed
   popularity, shelter pressure) keep synthetic-prior coefficients,
   centred so the hybrid equals the refit exactly at neutral defaults.
   Real AUC 0.607 is the headline; synthetic 0.674 is retired as a
   claim. Nothing here scrapes or queries PetFinder.my. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PawModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sigmoid = (z) => 1 / (1 + Math.exp(-z));

  const MODEL_META = {
    version: '0.8.11-senior-pool',
    bundleAudit: { heldOutN: 2250, meanExactPts: 6.09, meanSupportedPts: 1.894, meanPriorPhotoPts: 4.19, syntheticMeanPtsRetired: 8.57, violations: 0, photoPriorShare: 1.0, healthMarkInclusion: 0, trainPhotos6Story300Share: 0.104, appPathHeldOutAuc: 0.6942, appPathExactAuc: 0.6969, appPathExactValAuc: 0.706, sensitivityMeanPts: { zeroPrior: 1.894, halfPrior: 3.998, fullPrior: 6.09, scale15: 8.157 }, zeroPriorPositiveShare: 0.6631, rankingSyntheticQ: { spearmanRank: 0.9944, topDecileOverlapRank: 0.9156 } },
    groupCv: { protocol: '5-fold RescuerID group CV vs 5-fold random CV, same ordinal+Platt protocol, TE/freq refit per fold', rescuers: 5595, shippedTestRescuerInTrainShare: 0.6951, oofAucGroup: { bare: 0.6353, default: 0.6617, full: 0.6759 }, oofAucRandom: { bare: 0.6424, default: 0.6728, full: 0.6862 }, groupMinusRandom: { bare: -0.0071, default: -0.0111, full: -0.0103 }, fullGroupCi95: [0.6547, 0.6936], temporalSplit: 'infeasible: starter has no date column' },
    leverAudit: { heldOutN: 2250, photos: { offeredShare: 0.8413, positiveShareOfOffered: 0.6091, meanDeltaPts: 1.41, bootCi95: [1.21, 1.57], trainSupportShare: 0.1676 }, story: { offeredShare: 0.5871, positiveShareOfOffered: 0.9902, meanDeltaPts: 1.46, bootCi95: [1.43, 1.51], trainSupportShare: 0.403 }, photoPrior: { meanDeltaPts: 4.18, trainSupportShare: null }, vaccinated: { meanDeltaPts: -1.34, inBundleN: 0 }, sterilized: { meanDeltaPts: -10.43, inBundleN: 0 }, note: 'v0.8 re-audit sisir39; row-bootstrap CI only; not coefficient or causal uncertainty. Health-mark deltas confounded, never prescribed.' }, trainedOn: 'Kaggle starter train.csv n=14993 expanded refit (62 identified features incl. breed/state target encoding) + synthetic priors (wait/photo-quality/cost/breed-popularity/pressure)',
    testAucStarter: { conversion: 0.6955, barePattern: 0.6443, defaultPattern: 0.6798, v07Conversion: 0.6945, v07Default: 0.6793, v06Conversion: 0.6923, v06Default: 0.6757, v05Conversion: 0.6906, v05Bare: 0.643, v05Default: 0.6746, v04BareMasked: 0.6009, medicalSubgroup: 0.5816, medicalSubgroupVal: 0.687, medicalNTest: 75, medicalAucCi95Test: [0.4426, 0.7223], medicalAucCi95Val: [0.5646, 0.8034], conversionCi95Test: [0.6741, 0.7168], urgency: 0.6066, v02Conversion: 0.6066, shippedSynthetic: 0.5567, heuristic: 0.555 },
    interactions: { version: '0.8.0', fullPairs: 24, defaultPairs: 16, barePairs: 0, valAucFull: [0.7015, 0.7061], valAucDefault: [0.6897, 0.6941], groupCvOofFull: [0.6759, 0.6777], testBootAucCi95Full: [-0.0023, 0.0045], gbmCeilingVal: 0.711, gbmEnsembleVal: 0.7148, gbmShipped: false, note: 'pairwise interactions among top-12 |coef| features, top-K by train |coef|, lam=1; test bootstrap CI touches 0, ship evidence is val+group-CV. GBM measured but not shipped: export size + factor/interval/supply exactness.' },
    bundleGate: { heldOutN: 2250, recommendShare: 0.6631, priorOnlyShare: 0.3369, meanSupportedAllPts: 1.909, meanSupportedRecommendedPts: 2.878, meanExactPriorOnlyPts: 4.116, rule: 'recommend only if zero-prior gain > 0; else do-not-plan', clusterBoot: { protocol: 'RescuerID cluster bootstrap 10000x seed41, test n=2250 in 1408 rescuer clusters; val replicates', recommendShareCi95: [0.6318, 0.6934], recommendShareRowCi95: [0.6436, 0.6827], meanZeroPriorAllPts: 1.9087, meanZeroPriorAllCi95: [1.7116, 2.1139], meanZeroPriorRecommendedCi95: [2.624, 3.1631], valRecommendShare: 0.6625, valRecommendShareCi95: [0.6314, 0.6926], valMeanZeroPriorAllPts: 1.9028, subgroupRecommendShare: { medical: 0.5467, senior60mo: 0.5977, photoCountLe2: 0.8742, photoCountGe6: 0.3165 }, note: 'cluster CI wider than row CI (rescuer correlation); model-predicted counterfactual gain, not causal lift; coefficient uncertainty not included' }, calibrationSubgroups: { testEceAll: 0.0104, valEceAll: 0.0122, testEceMedical: 0.0939, valEceMedical: 0.0684, testEceSenior60mo: 0.0896, valEceSenior60mo: 0.0754, medicalMeanPminusPrevTest: 0.0862, medicalMeanPminusPrevVal: 0.0072, seniorMeanPminusPrevTest: 0.0528, seniorMeanPminusPrevVal: -0.0218, note: 'small-n subgroups (75-87) flip mean-calibration sign val->test; no subgroup recalibration shipped on that evidence' } },
    abstentionAblation: { sisir: 42, protocol: 'RescuerID group-CV OOF n=14993 full pattern (AUC 0.6759 reproduced) + shipped-model held-out val+test bundle cost n=4499; ship rule predeclared in work/sisir42-20261216/ablation_abstention.py', oofEceOverall: 0.0278, oofEceMedical: 0.0769, oofNMedical: 515, oofEceSenior: 0.0488, oofNSenior: 591, abstainMedOrSenior: { coverage: 0.9301, retainedEce: 0.0278, eceDiffVsWarning: -0.0001, perFoldEceDiff: [0.0011, -0.0011, 0.0009, 0.0019, 0.0036], abstainedAuc: 0.6792, retainedAuc: 0.6746, deniedRecommendShare: 0.056, meanZeroPriorPtsDenied: 2.4593, foregonePtsPerListing: 0.0913 }, shipped: false, decision: 'warning-only kept: abstention fails predeclared ECE bar, denies 167/2982 recommendations averaging +2.46 zero-prior pts' },
    thresholdSensitivity: { sisir: 43, protocol: 'gate tau sweep + effort-cost net benefit on shipped held-out val+test bundle rows n=4499, rescuer-aligned; ship rules predeclared in work/sisir43-20261216/threshold_sensitivity.py', shippedTau: 0, bestTauByVal: 0.5, valNbDiffC05: 0.025, testNbDiffC05: 0.0222, moveTauBar: 0.05, tauMoved: false, marginalShareOfRecommendations: { val: 0.1732, test: 0.1615 }, marginalLabelShipped: true, photoGe6NbC05Tau0: -0.0275, photoGe6MeanGainRec: 0.4143, perRescuerGe5: { n: 123, shareZeroRecommended: 0.065, shareAllRecommended: 0.2602, topDecileGainShare: 0.4565, shareNbC05Negative: 0.0732 }, eceRecommended: 0.0109, eceNotRecommended: 0.0323, note: 'net benefit = model-counterfactual pts minus effort cost c per recommendation, not causal lift; tau=0 kept because tau=0.5 gain +0.025/+0.022 pts/listing is below the predeclared 0.05 bar' },
    suppressionMarginal: { sisir: 44, protocol: 'preregistered suppression of marginal (0<zp<=0.5) 6+-photo recommendations vs baseline tau=0 and suppress-all-marginal comparator, held-out val+test n=4499; rule in work/sisir44-20261216/suppression_marginal.py', shipped: false, suppressedShareOfRecommendations: { val: 0.0664, test: 0.0536 }, suppressedMeanGainPts: { val: 0.2727, test: 0.2775 }, nbC05GainPtsPerListing: { val: 0.01, test: 0.0079 }, nbC025LossPtsPerListing: { val: 0.001, test: 0.001 }, medicalShareDropPp: { val: 1.26, test: 2.67 }, seniorShareDropPp: { val: 1.19, test: 0.0 }, decision: 'NOT shipped: fails predeclared medical-share bar (test drop 2.67pp > 2pp, 2 of 75 medical listings); marginal label kept and now shows effort-adjusted net gain (zp minus 0.5pt effort) with net-nonpositive warning' },
    consolidatedAblation: { sisir: 45, protocol: 'one surface held-out val+test n=4499, paired RescuerID cluster bootstrap 10000x seed45, 2395 clusters; rules predeclared in work/sisir45-20261216/consolidated_ablation.py; reproduces sisir42-44 (abstain denied 167 mean +2.4593pts, suppress-marginal-6photo 179)', nbDiffC05VsShipped: { abstainMedSenior: -0.0727, tau05: 0.0236, suppressMarginal6Photo: 0.009, guardrailExemptMedSenior: 0.0086 }, nbDiffC05Ci95: { abstainMedSenior: [-0.0997, -0.0508], tau05: [0.0208, 0.0264], suppressMarginal6Photo: [0.0072, 0.0108], guardrailExemptMedSenior: [0.0069, 0.0104] }, nbDiffC025Ci95: { abstainMedSenior: [-0.1097, -0.0592], tau05: [-0.0055, -0.0028], suppressMarginal6Photo: [-0.0017, -0.0003], guardrailExemptMedSenior: [-0.0018, -0.0005] }, medicalDropPpCi95Suppress: [0, 4.43], guardrailArmE: { shipped: true, postHocVsSisir44: true, suppressedShareOfRecommendations: { val: 0.0651, test: 0.0523 }, nbC05Gain: { val: 0.0096, test: 0.0076 }, nbC025Loss: { val: 0.0011, test: 0.0011 }, pooledNbC025LossCi95Upper: 0.0018, retainsShareOfSuppressGain: { val: 0.96, test: 0.962 }, medicalSeniorDropPp: 0, decision: 'SHIPPED under stricter predeclared bar (both splits gain>=0.005, loss<=0.005 + CI upper<=0.005, suppressed>=3%, retains>=80% of suppression gain); medical/senior exempt so their share drop is 0 by construction, named mechanical not evidence; c=0.5 NB gain is partly mechanical (suppressed gain<=0.5), discriminating test is c=0.25 loss' } },
    nestedPolicyAudit: { sisir: 46, protocol: 'nested RescuerID-group CV policy-selection audit, pooled val+test n=4499, outer 5-fold group / inner 4-fold group, seeds 46-48, frozen zp (model not refit, named limit); rules predeclared in work/sisir46-20261216/nested_policy_cv.py', fixedEOuterNbC05: 0.0086, fixedEOuterNbC025: -0.0011, eOuterFoldGainRange15: [0.0048, 0.0131], eOuterFoldsPositive: '15/15', eC025WorstFold: -0.0027, nbOnlyInnerSelection: 'D 15/15 (E never NB-optimal by construction: exemption only removes suppressions)', constrainedInnerSelectionE: '7/15 (post-hoc diagnostic, medical+senior drop<=2pp inner; D inner medical drop 0.7-2.0pp unstable vs bar)', exemptionPricePtsPerListing: 0.00036, exemptionPriceShareOfDGain: 0.04, verdict: 'predeclared CONFIRMED rule failed on selection-frequency criterion (objective mismatch named: E is a fairness constraint, not an NB maximiser); gain magnitude itself is not selection-inflated (outer pooled = pooled holdout, all 15 folds positive); gate stays shipped with fragility named, revert is owner decision' },
    constrainedSelectionAudit: { sisir: 47, protocol: 'preregistered constrained-selection nested RescuerID-group CV, fresh seeds 147-149 (rule derived from sisir46 post-hoc diagnostic, partition-fresh only, same pooled val+test n=4499, frozen zp); inner max NB@c0.5 s.t. medical and senior recommend-share drop <=2pp separately (sisir44/45 definition); rules predeclared in work/sisir47-20261216/constrained_selection_cv.py', eSelected: '7/15', selectedOuterNbC05: 0.00887, selectedOuterNbC025: -0.00102, fixedEOuterNbC05: 0.00860, foldsDropOk: '7/15 (exactly the E folds; D-selected outer folds medical drop 2.50-7.41pp)', pooledSelectedMedicalDropPp: 1.948, pooledSelectedSeniorDropPp: 0.0, dMedicalDropBootCi95Pp: [0.0, 4.55], mechanism: 'entire medical guardrail rests on 3 suppressed medical listings of 154 (senior 1 of 171, never binds); selection flips on which outer fold holds them', verdict: 'predeclared CONSTRAINED-STABLE failed on E-selection (7/15<8) and outer-fold drop (7/15<13) criteria; SELECTION-FRAGILE stands, no loosening; gate stays shipped with fragility named, revert is owner decision' },
    permutationBound: { sisir: 48, protocol: 'preregistered permutation/partition bound, header in work/sisir48-20261216/permutation_bound.py; same pooled val+test n=4499 frozen zp, no retuning', identity: 'E selected iff all 3 D-suppressed medical listings in outer-train: 15/15 seeds147-149 and 1000/1000 fresh folds seeds1000-1199', freshEFrequency: 0.499, perSeedECountDist200: {2:107,3:87,4:6}, per15Mean: 7.48, per15Pge8: 0.4545, permutationNull: 'medical labels shuffled 2000x preserving 154/4499, partitions seeds147-149: median E 15/15, mean 13.15, P(<=7)=0.082', verdict: 'selection frequency is a partition coin-flip governed by 3 listings (per-seed E count = 5 minus distinct folds holding them), not evidence about E quality; sisir47 SELECTION-FRAGILE stands, gate stays shipped, revert is owner decision' },
    boardRotationReal: { sisir: 49, protocol: 'preregistered re-run of shipped rotateBoard vs static rankBoard top-10 on real starter val+test pooled n=4499 (work/sisir49-20261216/rotation_real.cjs header), 500 boards x40 sampled without replacement seed49, 14 days, 10 slots/day, paired bootstrap 10000x seed490; synthetic sisir23 evidence retired as headline', poolUrgentShare: 0.2029, urgentEverShown: { static: 0.5441, rotate: 0.9517, diffPp: 40.76, ci95Pp: [39.35, 42.15] }, uniqueShown: { static: 10, rotate: 22.378 }, exposureGini: { static: 0.75, rotate: 0.4912 }, expectedConversionRelDiff: 0.0095, expectedConversionCi95: [0.0055, 0.0135], shownYRate: { static: 0.5542, rotate: 0.5746, diffPp: 2.04, ci95Pp: [1.05, 3.02], note: 'historical AdoptionSpeed<=2 of shown slots, not causal lift' }, medicalSlotShareDiffPp: 0.76, seniorSlotShareDiffPp: -1.43, shipRule: 'urgent-seen CI excludes 0 AND expected-conversion cost >-5%: PASS (gain +40.8pp, expected conversion +0.95% not a cost); senior slot share falls 1.43pp, named' },
    seniorFloor: { sisir: 50, protocol: 'preregistered two arms vs shipped rotate on same 500 real boards seed49 (work/sisir50-20261216/senior_floor.cjs header), hierarchy poolInclude then hardFloor, paired bootstrap 10000x seed500; replica asserted vs shipped rotateBoard day1 20 boards', shippedArm: 'poolInclude', senShare: { rotate: 0.0529, poolInclude: 0.0629, diffPp: 1.003, ci95Pp: [0.863, 1.15] }, senSeenAgg: { rotate: 0.8894, poolInclude: 0.974 }, urgSeenDiffPp: 0.207, expectedConversionRelDiff: -0.0081, shownYRateDiffPp: -0.547, medShareDiffPp: 0.111, hardFloor: { senShareDiffPp: 2.933, expectedConversionRelDiff: -0.0208, pass: false, failReason: 'expConv -2.08% breaches -2% bar' }, verdict: 'poolInclude PASS predeclared rule, shipped; recovers ~70% of sisir49 senior -1.43pp at -0.81% expected conversion, senior share still 0.43pp below static 6.72%, named' },
    gbmDistill: { teacherValAuc: 0.7133, studentValAuc: 0.7045, studentEnsShipValAuc: 0.7068, barValAuc: 0.7081, shipped: false, note: 'sisir40 cross-fit soft-label distillation + wider/triple interactions all below predeclared bar; GBM not shipped, memo in SISIR40' },
    reproducibility: { lock: 'model/REPRODUCIBILITY.md', dataSha256: '589f0edc5cac690b64e123528025f7a5a571ffa096f620260187917b1c7c6e2b', splitSeed: 42, groupCvScript: 'model/group_cv.py' },
    rankWeights: { conversion: 0.55, urgency: 0.45 },
    boardPolicy: 'quota: 30% of board slots reserved for highest-urgency, rest by conversion (see rankBoard)',
  };
  const COEF = {
    conversion: { intercept: -0.328923, w: {
      age_log: -0.452, young: 0.2483, senior: 0.0665, wait_log: -0.175429,
      photo_quality_n: 0.475554, photo_count_n: 0.0469, story_n: 0.2188,
      medical_n: -0.1001, cost_log: -0.290651, breed_popularity: 0.287288,
      shelter_pressure: -0.076795, sterilized: -0.5516, vaccinated: -0.1052,
      special_needs: -0.0581, mixed_breed: 0.0749, species_cat: 0.2393,
      species_other: -0.201531, size_medium: -0.2284, size_large: 0.0758 } },
    urgency: { intercept: -0.201385, w: {
      age_log: 0.452, young: -0.2483, senior: -0.0665, wait_log: 1.526142,
      photo_quality_n: -0.281153, photo_count_n: -0.0469, story_n: -0.2188,
      medical_n: 0.1001, cost_log: 0.496548, breed_popularity: 0.117341,
      shelter_pressure: 0.538382, sterilized: 0.5516, vaccinated: 0.1052,
      special_needs: 0.0581, mixed_breed: -0.0749, species_cat: -0.2393,
      species_other: 0.255729, size_medium: 0.2284, size_large: -0.0758 } },
  };


  /* ---- Conversion v0.8.0 (sisir39): interaction ordinal refit ----
     Pairwise interactions among top-12 |coef| features (top-24 full /
     top-16 default by train |interaction coef|, lam=1; bare flat on
     val, bit-identical). Val AUC full 0.7015->0.7061, default
     0.6897->0.6941, both halves up, paired val bootstrap +0.0049
     CI 0.0013-0.0086; RescuerID group-CV OOF 0.6759->0.6777, all
     folds up. Test once: full 0.6945->0.6955, default 0.6793->
     0.6798, bootstrap CI touches 0 - stated. GBM ceiling val 0.711 /
     ensemble 0.7148 measured, NOT shipped (export ~4,350 nodes,
     breaks factor attribution + sandwich interval + exact supply
     shift). model/starter_v6.py -> starter_v6.json.
     ---- Conversion v0.4.0 (sisir29): ordinal cumulative-logit refit ----
     model/starter_v3.py: proportional-odds on all 5 AdoptionSpeed
     levels, same 62 features/split as v0.3; ships P(speed<=2).
     Test AUC 0.6906 (v0.3 binary 0.6627; paired bootstrap +0.028,
     95% CI 0.015-0.040; 4 extra seeds +0.007..+0.025). Blank-field:
     bare 0.601, +breed/state 0.674, +gender/fur 0.679, full 0.691
     (bare DROPPED vs v0.3 0.618 - stated in UI, breed/state moved
     out of the optional fold). Story-word/ensemble/breed2+color
     TE measured on val and rejected. Interval: sandwich cov of
     (c2,w) from ordinal scores, mean width 9.4pts on test profiles.
     ---- v0.3.0 history (sisir28): expanded starter refit ----
     model/starter_v2.py, same frozen split as v0.2 (seed42 70/15/15,
     target adopted<=30d). 62 identified features: base13 + gender/
     dewormed/fur/quantity/video/fee/name/story-text/interactions +
     breed & state target encoding (train-only, smoothed). Test
     n=2,250 AUC 0.6627 (v0.2: 0.6066; heuristic 0.555), log-loss
     0.6513, ECE 0.0148 after Platt on val, lift@top10 1.477.
     Paired bootstrap vs v0.2-features: +0.054 AUC, 95% CI
     0.038-0.071; 4 extra seeds all +0.04..+0.07. RescuerID encoding
     NOT shipped (identity, ceiling 0.677 named, not claimed).
     Optional profile fields absent -> train-mean defaults, so a
     bare profile scores at the population average for that field;
     the 0.6627 headline is for a full profile. Unidentified levers
     (wait/photo-quality/cost/breed-popularity/pressure) keep the
     v0.2 synthetic priors, centred at neutral defaults. */
  const CONV2 = { intercept: -1.693399, plattA: 0.0496,
    plattB: 1.0068, w: {"age_log":-2.193484,"young":-0.115012,"senior":-0.291631,"photo_count_n":0.20701,"story_n":0.46777,"medical_n":-0.520881,"sterilized":-0.288424,"vaccinated":-0.065368,"special_needs":-0.115997,"mixed_breed":-0.075931,"species_cat":-0.241579,"size_medium":-0.081171,"size_large":0.027689,"gender_female":-0.190514,"gender_mixed":-0.11802,"dewormed":0.014026,"dewormed_unknown":0.000712,"vacc_unknown":-0.027422,"steril_unknown":-0.276856,"fur_medium":0.049871,"fur_long":0.38666,"size_small":0.047996,"qty_log":-0.979337,"has_video":-0.025152,"fee_free":-0.204104,"fee_log":0.061439,"name_present":0.211998,"story_words_log":-0.165507,"story_exclaim":-0.077288,"story_caps":0.205525,"story_has_digit":0.128833,"color_count":0.013015,"age_sq":0.004845,"photo_sq":-0.51984,"no_photo":-1.029218,"cat_x_age":-0.346858,"young_x_photo":-0.133638,"steril_x_young":-0.29407,"cat_x_steril":0.081005,"story_x_photo":-0.327482,"kw_vaccinat":-0.206454,"kw_deworm":0.137236,"kw_steril":-0.511556,"kw_neuter":0.090747,"kw_spay":0.040905,"kw_urgent":0.06162,"kw_free":-0.138893,"kw_rescu":-0.033361,"kw_adopt":0.070183,"kw_loving":-0.095894,"kw_playful":0.0564,"kw_friendly":-0.084768,"kw_shy":-0.03723,"kw_toilet":0.270578,"kw_litter":0.137694,"kw_trained":-0.074408,"kw_healthy":0.051891,"kw_sick":0.141329,"kw_injured":-0.301242,"kw_abandon":0.003628,"breed_te":3.237805,"state_te":1.603522,"breed_freq":-0.42578,"state_freq":0.222692}, inter: [["breed_te","age_log",0.871854,0.164733],["breed_te","state_te",2.487107,0.251684],["breed_te","age_sq",1.155401,0.072068],["breed_te","qty_log",0.664545,0.179416],["breed_te","photo_count_n",0.428031,0.21839],["breed_te","breed_freq",1.021418,0.365276],["age_log","state_te",-0.550546,0.16334],["age_log","age_sq",1.439097,0.073977],["age_log","qty_log",-0.386323,0.110917],["age_log","no_photo",0.425656,0.008448],["age_log","fee_log",-0.439761,0.037019],["age_log","breed_freq",-2.971611,0.230574],["state_te","breed_freq",0.838925,0.375785],["age_sq","qty_log",0.49528,0.04617],["qty_log","no_photo",-0.557097,0.009272],["qty_log","fee_log",-0.803308,0.032584],["qty_log","breed_freq",-0.97308,0.271334],["no_photo","fee_log",0.68857,0.001902],["no_photo","medical_n",-0.416044,0.000604],["fee_log","breed_freq",-0.767503,0.063863],["fee_log","fur_long",-0.460465,0.015207],["photo_count_n","breed_freq",0.576342,0.328338],["breed_freq","fur_long",0.45742,0.028513],["medical_n","fur_long",0.358188,0.001112]] };

  /* ---- Conversion v0.5.0 (sisir30): pattern routing ----
     v0.4 full model on a bare form (optional fields at train means)
     measured test AUC 0.601. Val-only selection: bare-features ordinal
     val 0.6449 vs masked 0.6194; dropout-augmented rejected (full val
     0.6889 < 0.6986); default-form pattern (bare+breed/state) val
     0.6858 vs masked 0.6834. Routing: optional present -> full v0.4;
     breed/state only -> default pattern; neither -> bare pattern.
     Test (once): bare 0.643 (paired bootstrap vs v0.4-masked +0.042,
     CI 0.027-0.058), default 0.675, full 0.691 unchanged.
     model/starter_v4.py -> starter_v4.json. */
  const CONV_PATTERN = {
    bare: { intercept: 0.513259, plattA: 0.0388, plattB: 0.9594, keys: ["age_log", "young", "senior", "photo_count_n", "story_n", "medical_n", "sterilized", "vaccinated", "special_needs", "mixed_breed", "species_cat", "size_medium", "size_large", "size_small", "name_present", "story_words_log", "story_exclaim", "story_caps", "story_has_digit", "age_sq", "photo_sq", "no_photo", "cat_x_age", "young_x_photo", "steril_x_young", "cat_x_steril", "story_x_photo", "kw_vaccinat", "kw_deworm", "kw_steril", "kw_neuter", "kw_spay", "kw_urgent", "kw_free", "kw_rescu", "kw_adopt", "kw_loving", "kw_playful", "kw_friendly", "kw_shy", "kw_toilet", "kw_litter", "kw_trained", "kw_healthy", "kw_sick", "kw_injured", "kw_abandon"], w: {"age_log": -4.335261, "young": -0.150112, "senior": -0.213905, "photo_count_n": 0.77248, "story_n": 0.442495, "medical_n": -0.379021, "sterilized": -0.442549, "vaccinated": 0.026602, "special_needs": -0.087548, "mixed_breed": 0.112583, "species_cat": 0.57477, "size_medium": -0.168641, "size_large": 0.117902, "size_small": 0.064618, "name_present": 0.321348, "story_words_log": -0.187059, "story_exclaim": -0.088183, "story_caps": 0.108619, "story_has_digit": 0.053948, "age_sq": 3.816877, "photo_sq": -0.702774, "no_photo": -1.025006, "cat_x_age": -1.175506, "young_x_photo": 0.084028, "steril_x_young": -0.23522, "cat_x_steril": 0.106952, "story_x_photo": -0.276337, "kw_vaccinat": -0.196059, "kw_deworm": 0.138117, "kw_steril": -0.706924, "kw_neuter": 0.14765, "kw_spay": 0.032619, "kw_urgent": -0.053008, "kw_free": -0.11749, "kw_rescu": -0.096742, "kw_adopt": 0.06753, "kw_loving": -0.08247, "kw_playful": 0.086301, "kw_friendly": -0.093171, "kw_shy": -0.012169, "kw_toilet": 0.339862, "kw_litter": 0.129914, "kw_trained": -0.051365, "kw_healthy": 0.041162, "kw_sick": 0.219992, "kw_injured": -0.360254, "kw_abandon": -0.066208}, covTri: [0.056904, -0.034865, -0.029791, 0.011488, -0.02184, 0.008929, -0.001953, -0.003348, 0.000362, 0.002357, -0.00053, -0.002356, -0.000762, 0.000991, -0.000229, -0.004438, -0.025575, 0.000286, -0.007561, -0.000427, -0.018786, 0.006866, -0.003434, 0.007667, 0.01162, 0.007526, -0.001892, 0.006397, 0.000463, 0.000119, -6.169e-05, -0.000301, -8.82e-06, -0.000863, 0.000268, 0.000133, -0.000754, 0.000636, 0.000521, 0.000383, 0.001105, 0.000341, 0.000151, 0.000807, -0.000159, 0.000284, 0.000385, -4.182e-05, 0.157343, 0.011385, 0.018246, -0.002668, -0.001635, -0.004104, 0.000481, -0.002081, 0.002514, -0.000545, 0.004755, -0.000171, -5.633e-05, 0.000227, -0.000378, -0.00054, 0.000777, -0.002229, 0.001233, -0.149731, 0.002736, -0.000618, -0.026721, 0.000901, -0.010003, 0.007217, -0.000215, -1.247e-05, 0.000296, -0.001454, 0.001148, 0.000402, 0.000408, -0.000506, 0.000606, 0.000612, -0.000926, -0.001002, -0.002132, -0.000874, -0.000558, 0.000543, -0.000441, -0.000129, -0.001651, -0.001691, 0.00012, 0.027614, -0.012145, 0.010373, 0.000961, 0.001087, 0.003559, -0.000366, -0.001498, -1.529e-05, -6.573e-05, -9.684e-05, 0.000186, -8.942e-05, 4.731e-05, 0.000602, 0.000406, -0.000597, 2.449e-05, 0.034346, 0.002038, 9.483e-05, -0.00119, -0.014053, -0.006069, 0.000651, -0.001965, -0.00017, -0.000171, 0.000664, 0.000205, 0.000352, 0.000332, 0.00019, -6.028e-05, -0.000103, -0.000246, -0.000354, 0.000138, -0.000685, 2.209e-05, 0.000332, -0.000688, 0.000162, 0.000827, 0.000245, -0.000348, 0.055247, 0.003849, -0.001252, -0.001815, 0.001284, 0.000151, 0.000571, 0.000226, -0.000799, -0.000273, 0.000511, -0.000238, -6.947e-05, 0.001351, 8.005e-05, -1.01e-06, -0.000169, -0.073587, -0.001697, -9.399e-05, 0.004158, -0.002818, -0.000115, -0.001162, 0.001221, 0.000482, -0.000379, -0.002284, -0.000303, -0.000447, -0.000125, -0.000412, 0.000259, 6.628e-05, -0.000181, 0.000261, -6.984e-05, 0.000264, -0.000499, -0.000268, 0.000571, -0.000247, -0.002026, 0.001314, 0.000474, 0.079127, 0.002905, 0.000841, -0.001083, -0.000147, -0.002803, -0.000347, -0.000218, 0.000184, 9.792e-05, -0.000281, 0.000279, 0.000652, 0.000198, 0.00242, -2.388e-05, 0.002368, -0.04429, 0.012435, -0.000631, -0.024945, 0.000837, -0.000112, -0.008741, -0.000104, 7.66e-06, 0.001819, 0.000837, 0.000174, 0.000141, 0.000522, -5.046e-05, 7.922e-05, 0.00016, 0.000117, -8.308e-05, 0.001159, -0.000967, 0.000418, -7.524e-05, -1.931e-05, 0.002264, 9.066e-05, 3.033e-05, 0.030307, -0.001687, -0.000443, -5.671e-05, 0.000874, -0.000364, 0.000142, -2.214e-05, 0.00011, -8.782e-05, -0.000311, -0.030126, 0.000306, -0.003502, -0.000593, -0.000779, 0.007986, -0.002459, -0.000706, -0.003144, 0.000326, 1.78e-06, -0.019725, -0.000478, -0.000137, 0.000152, -0.000483, 1.6e-07, -9.805e-05, 3.741e-05, -0.000496, -0.000382, -0.00028, -0.000119, 0.000298, -3.719e-05, -7.657e-05, -0.000314, -8.901e-05, 0.000224, 0.001221, -0.000279, -0.000881, 0.093178, 0.001094, 0.000448, -0.051096, 1.87e-05, -0.000208, 0.000374, -0.000196, -0.000178, 0.000643, 0.000698, -0.000322, 0.001494, 0.000362, 0.001681, -0.00013, -0.001614, 0.000126, -0.00093, -0.001075, 0.000643, 0.000213, -0.00012, -0.000164, 0.000771, 0.000311, 0.000574, -0.001093, 0.000216, -3.841e-05, 7.795e-05, -1.4e-05, 0.000645, -4.993e-05, 5.966e-05, -0.000355, -0.000121, 0.000835, 0.000348, -0.000124, -0.006622, -0.000288, 0.008977, -0.000495, 0.001116, -0.000181, -0.000529, -3.865e-05, 9.028e-05, -5.163e-05, -0.000155, 0.00027, 0.000167, -0.000186, 2.496e-05, -0.001402, -0.000486, 0.000472, 0.003399, 0.001544, -0.008071, -0.003517, 0.000418, 1.876e-05, 4.14e-05, 0.001303, -0.000184, -0.000161, -0.000146, 0.000272, -1.72e-05, -3.277e-05, -3.99e-05, 3.794e-05, -0.000168, -0.000275, -9.185e-05, -5.127e-05, 1.73e-06, 3.08e-05, -0.000191, -7.703e-05, -7.2e-05, 0.001819, 0.000144, 4.16e-05, 0.00033, 3.68e-06, -5.084e-05, 4.717e-05, -0.000277, 0.000383, -5.551e-05, 0.000174, 4.661e-05, 0.000234, 0.000135, 8.292e-05, -0.000173, -0.000183, -0.00015, -6.774e-05, -2.546e-05, -0.00047, -0.00012, -4.221e-05, 0.00017, 1.04e-06, 0.000171, 2.169e-05, -8.096e-05, 3.285e-05, -0.000124, -5.094e-05, -3.3e-05, -0.000206, -1.47e-06, -2.829e-05, -6.763e-05, -1.464e-05, 2.781e-05, -3.929e-05, 3.387e-05, 0.128987, 3.828e-05, 0.00079, -0.000321, 0.000287, 3.347e-05, -0.000667, -0.001322, -0.000123, -0.001279, 3.361e-05, -0.004635, 0.000105, -0.003819, -0.001352, 0.003522, -0.000773, -0.001375, -0.001261, 8.572e-05, -0.000312, -0.000102, 0.000358, 4.62e-06, 0.001169, 0.000371, -9.019e-05, 0.000128, -7.246e-05, -6.48e-05, -8.75e-05, 7.685e-05, 0.000383, 0.000231, -0.000115, -6.761e-05, 0.00089, 0.002294, 0.000136, 0.001576, 0.000163, 2.794e-05, -0.000117, 8.939e-05, -0.000139, 0.001011, -3.898e-05, -0.000843, -2.624e-05, 0.000611, 0.000272, 9.668e-05, -0.000357, -0.000127, 5.089e-05, 0.000182, -3.894e-05, -4.11e-05, 0.000161, -0.000147, -6.851e-05, -1.542e-05, -0.0002, 3.001e-05, 0.000106, -0.000106, -2.206e-05, 6.21e-05, -4.883e-05, -3.409e-05, -0.000136, -3.531e-05, -5.169e-05, -8.57e-06, -6.042e-05, 0.000326, 1.49e-05, 0.006275, 0.000362, 0.000263, -0.000625, 0.000299, 8.65e-05, -0.000558, 0.000321, -8.284e-05, -0.000429, 0.000929, -0.000594, -0.017024, -0.000691, -0.000199, 0.0022, -0.000629, 1.361e-05, 4.346e-05, -0.000617, -0.000149, 0.000252, 0.000265, -3.4e-06, 1.045e-05, 0.00026, -0.000118, -0.000259, -0.000157, -7.749e-05, -0.000553, -0.000433, -9.854e-05, -0.000313, 0.00041, 0.000118, 0.000113, 0.000907, -0.000883, -2.481e-05, -8.009e-05, 0.000291, -0.000107, -5.243e-05, -3.001e-05, 0.001022, -0.000185, 0.000196, -0.00068, 2.439e-05, 6.966e-05, 1.826e-05, 1.724e-05, -8.9e-06, -3.241e-05, 1.85e-05, -4.948e-05, -3.12e-05, -1.888e-05, 2.72e-05, -3.986e-05, -6.84e-06, -8.701e-05, 1.763e-05, 1.269e-05, -8.008e-05, -6.53e-05, -4.123e-05, -1.088e-05, -1.675e-05, -0.000117, 3.148e-05, 6.122e-05, 0.002211, -0.001328, 2.513e-05, -0.000613, 0.000204, 0.000131, 2.155e-05, -0.000687, 0.000254, -2.027e-05, -0.00064, -0.000366, -9.46e-06, -4.12e-06, -0.00016, -1.954e-05, 0.000107, 4.491e-05, -2.088e-05, -6.6e-07, 3.747e-05, 1.4e-05, 2.873e-05, 1.867e-05, 6.871e-05, 2.06e-05, -7.32e-06, 0.000179, 1.97e-05, 7.112e-05, 6.95e-05, -3.923e-05, 0.000208, 0.000159, 4.702e-05, 0.001353, 5.496e-05, 0.000322, -9.724e-05, -7.884e-05, 8.46e-06, -0.000335, -6.863e-05, -0.000176, 0.00132, 0.000341, -6.019e-05, -1.415e-05, 0.000143, 2.845e-05, -7.429e-05, -6.342e-05, 7.035e-05, 3.186e-05, -1.859e-05, -4.12e-05, 1.113e-05, -1.183e-05, 1.83e-05, -3.823e-05, -5.37e-06, -9.892e-05, 4.561e-05, -2.988e-05, -5.862e-05, 5.598e-05, -9.061e-05, -0.00019, -0.000108, 0.005084, 0.00011, -0.000118, -0.001092, 0.000175, 0.000532, -0.000251, 0.000474, -0.000746, -0.000123, 7.825e-05, 0.00019, -0.000193, 9.342e-05, -7.068e-05, 0.00026, -9.894e-05, -0.000183, 0.000289, 6.074e-05, -7.611e-05, 2.146e-05, -6.972e-05, -0.000113, -4.411e-05, -0.000119, 9.37e-05, -0.000163, 0.000112, 5.671e-05, -0.000284, 0.000284, 0.000174, 0.059056, -0.001559, 0.013378, -0.000603, 0.001494, -0.002411, 0.000907, 0.000625, 0.000535, -0.000916, 0.00021, 0.002712, -0.000111, 2.76e-06, -0.000859, 6.994e-05, -0.000636, -0.000158, -0.000969, -0.00036, 8.689e-05, -0.000825, -0.000185, -0.000764, -0.000806, -0.000121, -0.00015, -0.000341, -0.000391, -0.002071, -0.001188, -0.000164, 0.010797, -0.000701, 2.418e-05, -0.00042, 0.000643, 0.000361, 0.0016, -0.000161, -0.000281, -0.000337, -0.00243, -0.000162, 0.000158, -0.001127, 0.000385, 0.000384, -0.000853, -0.000195, 1.379e-05, -4.467e-05, 2.489e-05, 1.827e-05, -4.133e-05, -4.366e-05, 1.128e-05, -0.000342, 0.000291, 0.00011, 0.000655, 8.43e-06, 0.000177, 0.061882, -0.000552, 0.000675, -0.001524, -0.001223, 0.000695, 8.14e-05, 0.000248, -0.000317, -0.000639, -0.000373, -6.295e-05, -4.772e-05, -1.17e-05, 0.000298, 0.000516, -0.00071, -0.000332, -0.000577, 0.000211, 0.00065, 7.239e-05, 7.999e-05, -0.000305, -0.000394, -0.000143, 0.000334, 0.00011, -0.000523, 0.000333, 0.001626, -0.000793, 0.000127, -0.000154, 0.000115, 0.000117, 8.767e-05, -4.194e-05, -0.00049, -7.952e-05, -7.119e-05, 0.000152, 3.249e-05, 4.522e-05, -8.739e-05, -2.9e-07, -0.000114, -5.503e-05, 0.000115, 2.978e-05, 4.256e-05, -5.3e-06, -2.924e-05, -6.774e-05, 9.154e-05, -8.445e-05, -9.365e-05, 0.000145, 6.708e-05, 0.281462, -0.001566, -0.000399, 0.008988, -0.001969, 0.006427, -0.002318, 0.001503, 3.275e-05, 2.852e-05, 0.000163, -0.000866, 0.0004, 0.000626, 0.000592, -0.000603, -0.000298, 0.000672, 8.731e-05, 0.001995, -4.09e-06, 0.001018, 0.000453, -0.001563, 0.000163, 0.003077, 0.002382, -0.000733, 0.049949, -0.010551, -0.001804, -0.005534, 0.000275, -5.828e-05, -0.013661, -3.91e-05, -1.81e-06, -0.001142, -0.000459, 0.00026, -5.284e-05, -0.00029, 0.000204, -7.038e-05, -0.000462, -2.385e-05, 0.00018, -0.000463, 0.00045, 0.000184, -5.114e-05, 0.000356, -0.001203, 0.000252, -0.000428, 0.032931, 0.001682, -0.000421, -0.000141, -0.000467, 0.002905, 0.000152, -0.000107, 0.000655, 4.136e-05, 5.427e-05, -0.000407, -0.000317, 0.000123, 0.000197, 0.000317, -9.235e-05, 3.551e-05, 0.000275, -0.000655, -0.000151, 0.000282, -0.000226, -0.000355, 0.000302, 0.000211, 0.066265, 0.001889, 0.002227, -0.014992, 0.001796, 3.859e-05, -0.00025, 0.002433, 7.722e-05, -0.000348, -0.000463, -0.000648, 9.717e-05, -0.000281, 0.000439, 0.000483, 0.0007, 6.82e-06, 0.000685, -0.000449, -5.01e-05, 0.000738, -0.002391, -0.000449, 0.000386, 0.033206, -0.001359, 0.000488, 0.005958, -7.589e-05, 0.000313, -0.00068, -0.00024, -0.000579, -4.003e-05, -5.99e-06, -0.000133, -1.124e-05, 0.000278, -0.000274, 3.03e-06, -0.000344, 0.000584, -0.000725, 0.000395, -0.000298, -0.000698, -0.000331, 0.000473, 0.015528, -0.001512, 0.000203, 4.616e-05, -0.000198, -0.001098, 5.086e-05, -3.78e-05, 1.366e-05, -0.000416, 4.745e-05, 0.000162, 8.732e-05, 1.17e-06, -3.44e-05, 0.00101, 0.000167, 0.000304, -0.000124, -1.403e-05, 0.000139, -0.000114, 8.437e-05, 0.012484, -3.305e-05, -3.27e-05, -4.033e-05, -0.000504, -0.000174, -0.000271, 5.617e-05, 0.000231, -8.935e-05, 6.594e-05, -0.000159, -6.493e-05, 4.354e-05, -0.000639, 0.000406, -0.000138, -9.737e-05, -6.779e-05, 0.000291, 6.46e-05, -4.304e-05, 0.037173, 0.000461, -0.000508, 0.000343, -0.000431, -0.000309, -6.762e-05, -0.000339, 0.000173, -0.00011, 0.00033, 4.656e-05, -0.000284, -0.000443, -0.000161, -0.000388, -0.000218, -0.000295, -0.001312, 0.000106, 0.000513, 0.003631, -0.001507, -0.000147, -0.00139, -0.000565, -0.000114, -0.000138, 0.000101, -0.000147, -0.00011, 8.3e-06, 9e-08, 5.15e-06, 0.000299, -3.939e-05, -5.174e-05, 1.398e-05, 8.733e-05, 1.947e-05, -0.000156, 0.00427, 0.000506, 0.000332, 7.886e-05, -4.588e-05, -8.62e-06, -3.444e-05, -6.602e-05, 0.000117, -5.86e-06, -2.708e-05, 0.00017, -6.831e-05, -0.00021, 8.276e-05, -0.000368, -5.097e-05, 8.709e-05, 0.000137, 0.256817, -7.881e-05, -0.000651, 0.00025, -0.001018, 0.00022, -0.000304, 3.135e-05, -0.000564, 8.294e-05, -0.002259, 0.000375, 0.000366, 0.000222, -0.000227, 0.000299, 0.000125, 7.883e-05, 0.003557, 0.000226, 0.000462, 0.000114, -0.000154, -0.000182, 4.536e-05, -2.627e-05, -4.862e-05, -7.74e-06, -0.00016, 1.71e-06, -0.000113, -1.469e-05, 4.316e-05, 5.823e-05, 0.000102, 0.002414, 0.000251, 8.055e-05, -3.08e-06, -0.000272, 7.35e-05, 3.925e-05, 4.14e-05, -0.000162, -0.00027, 2.751e-05, 8.117e-05, -1.944e-05, 4.732e-05, 4.346e-05, 0.000158, 0.012119, -0.000158, -0.000114, -9.873e-05, -8.065e-05, 8.642e-05, -7.064e-05, 0.000383, 8.092e-05, 0.00026, 1.004e-05, 4.134e-05, 0.000286, 0.000254, -0.000386, 0.006249, -6.98e-05, -0.00018, 2.285e-05, -0.000129, 0.000148, 3.75e-06, 7.904e-05, -7.462e-05, -2.63e-06, 2.661e-05, 8.072e-05, 0.00044, 1.293e-05, 0.002109, 4.916e-05, -4.197e-05, -4.298e-05, -6.11e-05, 8.204e-05, -0.000134, 7.347e-05, 4.241e-05, -1.366e-05, -4.401e-05, -5.07e-06, 8.234e-05, 0.001475, 8.838e-05, 9.822e-05, 4.553e-05, 0.000176, -3.663e-05, 3.328e-05, 8.616e-05, 9.831e-05, 3.489e-05, -0.000168, 5.06e-06, 0.002417, -0.000115, 7.683e-05, -0.000158, 6.171e-05, -3.018e-05, 1.427e-05, 6.278e-05, 0.000206, -0.000114, -7.312e-05, 0.002089, -0.000105, 2.132e-05, -0.000342, -0.00013, -5.369e-05, -0.000166, 1.153e-05, -6.67e-06, 0.000108, 0.002945, -0.000258, 0.000162, 5.753e-05, -4.625e-05, -1.459e-05, 0.000105, -0.000182, -6.336e-05, 0.015093, -4.01e-06, 7.418e-05, 6.64e-06, 3.903e-05, 0.000155, -5.726e-05, 0.000176, 0.00896, 0.001755, -0.003339, -0.000354, 0.000585, -0.000262, 0.000256, 0.005589, -0.002365, -0.000317, -0.000327, 6.14e-05, 0.000188, 0.005527, -6.602e-05, 4.252e-05, 0.000315, -0.000141, 0.00257, -5.07e-06, -0.000102, -0.000208, 0.050656, -0.00132, 7.18e-06, 0.040086, -0.000401, 0.00548] },
    default: { intercept: -2.629264, plattA: 0.0427, plattB: 1.0423, keys: ["age_log", "young", "senior", "photo_count_n", "story_n", "medical_n", "sterilized", "vaccinated", "special_needs", "mixed_breed", "species_cat", "size_medium", "size_large", "size_small", "name_present", "story_words_log", "story_exclaim", "story_caps", "story_has_digit", "age_sq", "photo_sq", "no_photo", "cat_x_age", "young_x_photo", "steril_x_young", "cat_x_steril", "story_x_photo", "kw_vaccinat", "kw_deworm", "kw_steril", "kw_neuter", "kw_spay", "kw_urgent", "kw_free", "kw_rescu", "kw_adopt", "kw_loving", "kw_playful", "kw_friendly", "kw_shy", "kw_toilet", "kw_litter", "kw_trained", "kw_healthy", "kw_sick", "kw_injured", "kw_abandon", "breed_te", "state_te", "breed_freq", "state_freq"], w: {"age_log":-2.098759,"young":-0.010493,"senior":-0.269584,"photo_count_n":0.174858,"story_n":0.461227,"medical_n":-0.485011,"sterilized":-0.241993,"vaccinated":-0.020497,"special_needs":-0.1182,"mixed_breed":-0.101294,"species_cat":-0.239527,"size_medium":-0.087152,"size_large":0.031941,"size_small":0.003019,"name_present":0.339373,"story_words_log":-0.248704,"story_exclaim":-0.050717,"story_caps":0.226791,"story_has_digit":0.062389,"age_sq":0.042284,"photo_sq":-0.574655,"no_photo":-0.853835,"cat_x_age":-0.346981,"young_x_photo":-0.181001,"steril_x_young":-0.320454,"cat_x_steril":0.052041,"story_x_photo":-0.257914,"kw_vaccinat":-0.185705,"kw_deworm":0.133576,"kw_steril":-0.578846,"kw_neuter":0.1297,"kw_spay":-0.003068,"kw_urgent":-0.005195,"kw_free":-0.13765,"kw_rescu":-0.021557,"kw_adopt":0.053845,"kw_loving":-0.085596,"kw_playful":0.090958,"kw_friendly":-0.077637,"kw_shy":-0.036312,"kw_toilet":0.259462,"kw_litter":0.15836,"kw_trained":-0.081086,"kw_healthy":0.035644,"kw_sick":0.165884,"kw_injured":-0.298372,"kw_abandon":-0.004229,"breed_te":3.454884,"state_te":1.52894,"breed_freq":-0.700712,"state_freq":0.355686}, inter: [["breed_te","age_log",0.924582,0.164733],["breed_te","state_te",2.552736,0.251684],["breed_te","age_sq",1.16192,0.072068],["breed_te","no_photo",-0.390428,0.011779],["breed_te","photo_count_n",0.644551,0.21839],["breed_te","breed_freq",0.97691,0.365276],["age_log","state_te",-0.523005,0.16334],["age_log","age_sq",1.520288,0.073977],["age_log","no_photo",0.711182,0.008448],["age_log","breed_freq",-2.702144,0.230574],["state_te","breed_freq",0.669834,0.375785],["age_sq","breed_freq",-0.322575,0.094261],["no_photo","breed_freq",-0.461185,0.015763],["no_photo","medical_n",-0.38632,0.000604],["photo_count_n","breed_freq",0.412415,0.328338],["photo_count_n","medical_n",0.408329,0.004788]], covTri: [0.09615623, -0.01630655, -0.02141412, 0.00890874, -0.0152307, 0.00786448, -0.00229626, -0.00337608, 0.00074964, 0.00341295, -0.00129128, 0.00305668, -0.00100685, 0.00110171, -9.486e-05, -0.00440933, -0.02374095, 0.00057388, -0.00558024, -0.00022039, -0.00996342, 0.00103568, -0.00043577, 0.00203427, 0.00618921, 0.00523575, -0.00108266, 0.00487798, -0.00030806, 0.00048017, 7.243e-05, 0.00064934, 0.00050126, -0.00062963, 0.00078739, 0.00031498, -0.00031361, 0.00065127, 0.00025913, 0.00029383, 0.00182005, 0.00057984, -8.16e-06, 0.00101649, 8.192e-05, 0.00073283, 0.00081585, 0.00023382, -0.02463522, -0.01970729, -0.00952778, -0.01023163, -0.01192881, -0.02307114, -0.00425875, -0.00591229, -0.00386668, -0.01468133, -0.01520385, -0.00642167, -0.00224324, 0.00473924, -0.01226448, 0.00882285, 0.00332363, 0.00042235, 0.01091948, 0.00173653, 0.04948954, 0.00813516, 0.00201322, -0.00015852, -0.00044563, -0.00116233, 2.99e-06, -0.00117999, 0.00155306, 0.00030288, 0.0028621, 9.365e-05, 1.796e-05, -0.00011161, 1.758e-05, 0.0002396, 0.00079517, -0.00080728, 0.00026018, -0.00102863, 0.00051912, -0.00026821, -0.01095952, 0.00085262, -0.00366562, 0.00269454, -0.00049054, -7.603e-05, 0.00016227, -0.00144215, 0.00060361, 0.00043244, 0.00011881, -1.828e-05, 0.00017305, 0.00011669, -0.00055828, -0.00047508, -0.0007655, -0.00052715, 9.348e-05, 0.00036558, -0.00081877, 2.622e-05, -0.00097577, -0.00063456, -0.00026506, -0.00552308, -0.00695556, 0.00415532, 0.00146506, 0.00703132, -0.0070101, -0.01596269, 0.0001629, 0.00042486, 0.00210494, 0.01462781, -0.01862279, -0.00143208, -0.00311927, 0.00047572, -0.02994329, 0.00057687, -0.00039375, -0.00079991, 0.00098586, 0.02350081, -0.00921581, 0.00422027, 0.00097056, 0.00098068, 0.00310778, -0.0002388, -0.0011315, -0.00020245, -5.106e-05, -6.223e-05, 0.00017483, -0.0001126, 9.08e-05, 0.00013481, 0.00023816, -0.0005659, 0.00015583, 0.00998389, 0.00182192, 0.00152388, -0.00108617, -0.01263102, -0.00524904, 0.0004849, -0.00144448, -4.655e-05, -0.00024914, 0.00052877, 8.939e-05, 0.00025511, 0.00036842, 0.00012622, 1.782e-05, -0.00012095, -0.00025254, -0.00027726, 4.378e-05, -0.00069573, 3.453e-05, 0.00031202, -0.00066603, 0.00013381, 0.00060262, 0.00036903, -0.00019066, -0.00109707, 5.461e-05, -0.00274149, 0.00010777, 0.00408754, -0.00040673, 0.00546321, 0.00073791, 0.00197607, -0.00243316, 0.00395632, 0.00866698, -0.00029134, 0.00276449, -0.00149957, 0.00497518, -0.00233078, 0.0004114, 0.00516089, -0.0014902, 0.05098267, 0.00034421, -0.00148473, -0.00070188, 0.0010933, 7.206e-05, -0.00062457, 8.572e-05, -0.00102835, -0.0001295, 0.00032864, -0.00019914, -0.00010371, 0.00192131, -0.00021994, 0.00017709, -5.308e-05, -0.02010021, -0.00079053, 0.00070584, 0.00372243, -0.00145659, -0.00046672, -0.0006167, 0.00085264, 0.00036009, -0.00020288, -0.00294081, -0.00024878, -0.00039134, -0.00027953, -0.00060644, 0.00025744, 0.00017214, -0.00027034, 0.00026719, -0.00032001, -0.00019564, -0.00070291, -0.00019331, 0.00054643, -0.00014749, -0.00298428, 0.00124122, 0.00020304, 0.00190362, 0.00024112, -0.0012812, -0.00011331, 0.00052947, 0.00089704, -0.01056481, 0.00102371, 0.00186235, -0.00041695, 0.00067921, -0.02491662, -0.00159512, 0.00772066, -0.00031307, -0.00916022, 4.74e-05, -0.00141763, 0.00072744, 0.00195617, 0.05900715, 0.00211463, 0.00055753, -0.00071264, -5.827e-05, -0.00099204, -0.00032071, 0.00092131, 5.508e-05, 1.286e-05, -6.794e-05, 7.281e-05, 0.00039678, -0.00063112, 0.0005955, 2.559e-05, 9.866e-05, -0.02407281, -0.00019541, -0.00070279, -0.01081869, 0.00030252, -0.00031002, -0.00593211, -1.384e-05, -9.4e-05, 0.00082256, 0.00034573, 6.041e-05, 0.00030746, 0.00027297, -0.00016855, 0.00018193, 6.218e-05, -7.782e-05, 0.00012996, 0.00049258, -0.00034475, 5.502e-05, -0.00021456, -4.512e-05, 0.00129534, 0.00011808, -0.00024865, -0.00453133, -0.0003374, 0.00650435, 0.00019232, 0.00154838, -0.00226518, 0.00270155, 0.0066859, -0.00782606, 0.00214869, -0.00112703, 0.00034236, 0.00611788, -0.00045682, 0.00203103, -0.00094545, 0.00213066, 0.00085178, -0.01787815, 0.00048665, 0.02444671, -0.00143629, -0.00016751, 8.02e-06, 0.00099425, -0.00043385, 0.00010767, -3.937e-05, 8.95e-05, -5.013e-05, -0.00032281, -0.02295385, 8.447e-05, -0.00199749, -0.00058485, -7.564e-05, 0.00575495, -0.001201, -0.00011449, -0.00217538, 3.315e-05, 3.3e-07, -0.01576834, -0.00051238, -0.00019724, 6.823e-05, -0.00047795, -4.356e-05, -8.283e-05, -0.0001171, -0.00045925, -0.0003436, -0.00027222, -0.0001532, 0.00018795, -0.00013196, -1.845e-05, -0.00028335, -9.616e-05, 0.00018628, 0.00137321, -0.00040415, -0.00081937, -0.00143461, 0.00045041, -0.00033955, -0.00045012, -0.00120916, -0.00046832, -0.0007657, -0.00164776, 0.00125793, -0.00071332, -0.0006231, 0.00019589, -0.00056535, -0.00031728, -5.257e-05, -9.876e-05, 0.00020948, -0.0008009, -0.00020781, 0.00016231, 0.07172275, 0.00085988, 0.00024268, -0.02219264, 2.134e-05, -0.0001585, 0.00013997, 0.00011521, -0.00025518, 0.00058388, 0.00082016, -0.00021964, 0.00177849, 0.00040571, 0.00025698, 0.00013194, -0.00086197, 7.258e-05, -0.00071348, -0.00074653, 0.00077898, 0.00013891, 4.72e-05, -0.00024624, 1.058e-05, 0.00027077, 0.00032986, -0.00094037, 0.00025114, -6.815e-05, -7.85e-06, -0.00010694, 0.00049202, -0.00026803, 3.903e-05, -0.0002305, -0.0001567, 0.00055959, 0.00032655, -7.829e-05, -0.00328927, -0.00015443, -0.00011271, 0.00071422, -5.3e-05, 8.911e-05, -0.00036078, 0.00032243, 0.00061107, -0.00140821, -0.00027103, -8.873e-05, 4.085e-05, 0.00037393, -0.00445258, -0.00167282, 0.00032448, -0.00046585, 0.00152325, 0.00081585, 0.00020805, -0.01878046, 0.00818631, -0.00048864, 0.00080868, -0.00022638, -0.00044081, 3.412e-05, 0.00012319, -0.00015731, -0.00020477, 6.284e-05, 8.6e-07, -0.00023547, 1.862e-05, -0.00084972, -0.00029755, 0.00042897, 0.00223405, 0.00115252, -0.00724055, -0.00308867, 0.00023886, -5.89e-06, 2.8e-05, 0.0004982, -0.00014284, -0.00020269, -2.499e-05, 0.000154, 1.437e-05, -6.803e-05, -2.795e-05, 0.00013881, -0.00023408, -0.00021866, -0.00020931, -3.511e-05, -7.2e-05, -4.916e-05, -4.519e-05, -0.00021175, -9.877e-05, 0.001223, -0.00056275, 0.00037928, 8.519e-05, 0.00194291, 0.00028863, 0.00145087, 0.00022088, 0.00029236, -0.00015835, -0.00103035, -0.00078713, 0.00014043, -3.034e-05, -4.759e-05, -0.00118713, -0.00035751, -0.00045916, -0.00034973, 0.00023909, 0.00182943, 0.00036025, 5.623e-05, 0.00032346, 6e-06, -4.382e-05, 3.781e-05, -0.00030333, 0.00022143, -3.5e-05, 0.0001103, 3.603e-05, -8.185e-05, 2.098e-05, -6.448e-05, -0.00018473, -0.00016054, -0.00017657, -8.247e-05, -3.957e-05, -0.00048024, -0.00010246, 8.98e-06, 0.00016531, 3.087e-05, 0.00018113, 2.143e-05, -5.771e-05, 2.5e-05, -0.00010914, -6.795e-05, -5.42e-05, -0.00016132, -3.15e-06, -1.116e-05, -7.492e-05, -6.3e-06, 9.897e-05, -1.466e-05, 3.829e-05, 2.842e-05, -0.00022413, 0.00014142, -0.00053588, -0.00053427, -1.551e-05, -2.86e-05, -0.00015056, 0.00027805, 0.00026557, -0.0005682, 0.00032321, 0.00015844, -0.00029132, -0.00037572, 0.00060752, 0.00033747, 5.823e-05, -6.77e-05, -0.00022653, 0.08839173, -0.0001531, 0.00077329, -6.004e-05, -5.029e-05, 0.00011033, -0.00073772, -0.00121651, 0.00012007, -0.00104417, -0.00023193, -0.00030672, 5.148e-05, -0.00115754, -0.00115652, 0.00226957, -0.00075696, -0.00100223, -0.0010168, -9.614e-05, -0.00015023, 8.649e-05, 0.00012912, -4.26e-06, 0.0008564, -2.727e-05, -0.00021805, 0.00025451, -0.00014075, 7.49e-06, 6.555e-05, -2.464e-05, 0.0003049, 0.00018521, -3.703e-05, -2.97e-05, 0.00087749, 0.00081574, 7.151e-05, -0.00060625, -0.0017708, 0.00029291, 0.00056625, -0.00113175, -0.00083622, -0.00245886, -7.519e-05, -0.00102966, -0.00029188, -0.00091989, -0.0018325, 0.00221641, 0.00023382, -0.00168777, -9.419e-05, -0.00196957, -0.00297791, -0.00019579, -0.01008275, 0.00185851, 0.00036716, -8.17e-06, -8.758e-05, 9.574e-05, -0.00013165, 0.00115504, 2.93e-06, -0.00076622, -6.44e-05, 0.00043979, 4.33e-05, 0.000153, -0.00066112, -8.952e-05, 0.00012418, 0.0001426, 9.47e-06, -4.676e-05, 0.00015509, -9.47e-05, -7.561e-05, 4.6e-05, -0.00024167, 1.605e-05, 6.325e-05, -0.00011421, -2.533e-05, 4.263e-05, -2.043e-05, 4.57e-06, -0.00011725, -2.815e-05, -3.221e-05, 1.119e-05, -0.00016001, 0.00034478, -1.101e-05, -0.00031521, -0.00011699, 0.00129123, -0.00050192, 0.00027308, -0.00021314, 0.00041253, -0.00011323, -0.00014932, 0.00018382, 6.198e-05, 0.00053274, 3.563e-05, -0.00062865, 0.00060578, -0.00077635, 0.00019951, -9.034e-05, 0.00033047, 0.00013233, 0.00712496, 0.00020183, 0.00028525, -0.00048708, 0.00032287, 0.00015631, -0.00049636, 6.941e-05, -7.392e-05, 0.00133033, 0.00064758, -0.00043402, -0.01513766, -0.00055463, -5.317e-05, 0.00137561, -0.00053482, -2.952e-05, 2.666e-05, -0.00054286, -0.00013471, 0.00023655, 0.00013042, 0.00011448, -2.584e-05, 0.00029626, -0.00010704, -0.00027654, -7.976e-05, 9.92e-06, -0.00038683, -0.00057321, -0.00012311, -0.00022999, 0.00024181, -4.437e-05, 0.00011428, -0.00737444, -0.00067392, 0.00070396, 0.00019835, -0.00033608, -0.00400343, 0.0004806, -0.00124549, -0.00299329, -0.00462486, 0.00121017, 0.0003926, 0.00072986, 0.00084582, -4.833e-05, -0.00078727, 0.00018162, 0.00029954, 0.00054179, -9.528e-05, 0.00089431, -0.00084542, -4.889e-05, -6.052e-05, 0.00031818, -9.718e-05, -7.363e-05, -1.917e-05, 0.00017059, -7.824e-05, 0.00011359, -0.00051356, -0.00011056, 8.89e-06, -3.279e-05, -6.36e-06, -9.58e-06, -1.565e-05, 3.77e-06, -5.003e-05, -4.872e-05, -1.614e-05, 2.312e-05, -3.594e-05, 7.3e-07, -8.577e-05, 3.021e-05, 1.179e-05, -9.478e-05, -7.257e-05, -4.052e-05, -7.45e-06, -2.341e-05, -2.365e-05, 7.89e-06, 8.464e-05, 0.00053028, 0.00013301, -0.00013496, -0.00013577, 0.00038635, 0.00033242, 0.00029237, -0.0001904, 0.00013255, 0.00024647, 1.286e-05, 0.00016188, 1.3e-07, -0.00036777, 4.892e-05, -0.00014027, 0.00022041, -6.828e-05, 8.629e-05, 5.807e-05, 0.002097, -0.00125158, 1.841e-05, -0.00057163, 0.00014458, 9.308e-05, 1.29e-05, -5.96e-05, 0.00014292, 0.00022581, -0.00044166, -0.00015888, -2.63e-06, -3.763e-05, -0.00010297, -1.87e-06, 7.832e-05, -8.442e-05, -2.379e-05, 1.089e-05, 5.569e-05, 4.788e-05, 3.447e-05, 2.23e-06, 8.166e-05, 6.35e-06, -1.415e-05, 0.00016955, 7.2e-07, 2.928e-05, 0.00010571, -4.308e-05, 0.00014907, 0.00016692, -8.32e-06, -0.00038615, -0.00028942, 0.00021299, 0.00014413, -0.00022932, -0.00036363, -0.00014124, 4.157e-05, 6.585e-05, 4.41e-06, -1.871e-05, -3.93e-05, -0.00019443, -0.00012008, -0.00016808, -0.00032622, -0.00020237, -5.882e-05, -2.816e-05, 9.771e-05, 0.00130047, 4.211e-05, 0.00025346, -4.74e-05, -1.945e-05, 6.27e-06, -0.00011099, -6.468e-05, -0.0003394, 0.00095522, 0.00026943, -6.26e-06, 7.042e-05, 0.00010933, 1.146e-05, -6.267e-05, 8.065e-05, 7.382e-05, 3.782e-05, -3.955e-05, -7.1e-05, 1.47e-06, -2.96e-06, 4.11e-06, -3.656e-05, 2.36e-06, -7.477e-05, 7.185e-05, 1.124e-05, -9.826e-05, 6.649e-05, -0.00012542, -0.0001748, -7.633e-05, -0.00014413, 0.00015641, -7.803e-05, -8.37e-06, -0.00015703, 3.121e-05, -0.00015113, 0.00014883, -0.0001984, -0.00025088, 5.85e-06, -0.00012258, 0.00019431, 0.00048785, 0.00011916, 0.00046648, -1.804e-05, 0.0001271, -5.814e-05, -0.00015578, 0.00506907, 0.0002125, -0.00018561, -0.00084203, 0.00017908, 0.00010677, -0.00017705, 0.00034906, -0.00056167, -0.00030841, 0.00013363, 0.00015134, -0.00017121, 9.951e-05, -0.00010578, 0.00025738, -0.00011757, -0.00017956, 0.00034938, 9.092e-05, -8.644e-05, 1.326e-05, -6.967e-05, -0.0001344, -6.475e-05, -0.00013879, 0.00010048, -0.00015343, 0.00010349, 2.295e-05, -0.00035852, 0.00022936, 0.00019103, -0.00037046, 0.00075943, -0.00025365, -0.00012892, -1.346e-05, 0.00019869, 0.00016137, 0.00031849, -0.0001869, -0.0005943, 9.5e-05, 0.00030717, -0.00052896, -0.00045614, 0.00042076, -0.0002008, 7.87e-05, 0.00024123, 0.0004908, -3.013e-05, 0.04715264, -0.00128747, 0.00905148, -0.00053716, 0.00023076, -0.00131444, 0.00079055, 0.00020908, 0.00032091, -0.00047997, 2.786e-05, 0.00059497, -1.593e-05, -2.154e-05, -0.00044741, -2.289e-05, -0.00056828, -0.00020966, -0.00072063, -0.00042859, 1.632e-05, -0.00071373, -0.0001795, -0.00066692, -0.00062789, -0.00027911, -0.00015118, -0.00025201, -0.00037995, -0.00204217, -0.0007173, -0.00023819, 0.00088654, 0.00031849, 0.00144214, 0.00090683, 0.00144342, 0.00054226, 0.00128574, 0.00145259, -0.00015018, 0.00045103, 0.000118, 0.00011941, 0.0003183, -0.00104936, 0.00115678, -0.00110891, -0.00153896, -0.00025898, 0.00030311, -0.00028254, 0.01066089, -0.00049597, 8.26e-06, 0.00013155, 0.00054021, 0.0003616, 0.00139386, -0.00014687, -0.00018491, -0.00017773, -0.00207789, -0.00012679, 0.00010352, -0.00083977, 0.00025757, 0.00039536, -0.00084301, -0.00019898, 3.602e-05, -6.229e-05, 2.98e-06, 2.282e-05, 6.03e-06, -0.00011735, -8.02e-06, -0.00029938, 0.00022196, 0.00015118, 0.00059037, 0.00015673, 0.00024221, 0.0002124, -0.00094818, 3.101e-05, 0.00047651, 0.00044204, -0.00039868, 7.252e-05, 5.908e-05, 0.00023694, 0.00020216, 0.00012665, -0.00051032, 0.00052245, -0.00049931, -0.00054115, -0.00067537, -0.00026337, -0.00033746, 0.00086468, 0.00060288, 0.05011794, -0.00042408, -0.00010114, -0.000744, 0.00025764, 0.00058967, 7.926e-05, 0.00035083, -0.00012716, -0.00034183, -0.0001378, -5.283e-05, -0.00016168, -4.197e-05, 0.00019238, 0.0001282, -0.00049979, -0.00021876, -0.00046264, 0.0001525, 0.00052272, -3.708e-05, -7.722e-05, -0.00036552, -0.00036907, -0.0001227, 0.00030542, -8.65e-06, -0.0002796, 0.0003186, 0.00063514, 0.00104011, -0.00090598, -0.00038097, 9.458e-05, 0.00064382, 0.00029506, -8.411e-05, 0.00064047, 0.00049733, -0.00053411, -0.00039819, 0.0003561, -0.00098953, 0.00094959, 4.81e-06, -0.00120794, 0.00036269, 0.00046024, -0.00084281, 0.00162138, -0.00012388, 0.00013666, -0.00016453, 0.00015271, -5.1e-06, 7.31e-05, -3.572e-05, -0.00049129, -7.145e-05, -5.495e-05, 0.00014707, 1.644e-05, 3.967e-05, -6.532e-05, -1.989e-05, -0.0001047, -5.527e-05, 9.9e-05, 2.867e-05, 4.818e-05, -3.534e-05, -3.408e-05, -8.557e-05, 9.506e-05, -9.122e-05, -7.587e-05, 8.319e-05, 2.899e-05, -0.00013545, -0.00013979, -0.00036674, 0.00028154, 0.00017663, -0.00012743, -8.52e-06, -1.724e-05, -0.00025758, -8.836e-05, 0.00015014, -0.00029802, 7.994e-05, 0.00059401, -0.00024433, 0.00024951, -2.327e-05, 8.656e-05, 0.00022718, 4.83e-06, 0.02902895, -0.00014885, -0.00038695, -0.00026846, -0.00012287, 0.00163437, 6.161e-05, 1.125e-05, 0.0001204, 1.69e-05, 0.00044978, -0.00012171, 0.00035761, 0.00029703, 0.00029186, -0.00015122, -0.0001635, -2.593e-05, -0.00014259, 0.00049332, 3.165e-05, 0.00054684, 0.00013539, -0.0006242, 3.417e-05, 0.00059895, 0.00041568, -0.00036934, -0.00469398, -0.00050841, 0.00428314, 0.00011039, -0.01174219, -0.00283497, 0.0049434, -0.00217851, 0.00183154, 0.00075839, -0.00185635, 0.02766019, -0.00252378, -0.0150283, 0.00165895, 0.00510982, 0.00147822, 0.00045581, -0.00086443, -0.00204476, 0.03965418, -0.00371183, -0.00115413, -0.00478538, 0.00019665, -0.00021222, -0.01061902, -1.133e-05, -1.926e-05, -0.0005933, -0.00036645, 8.754e-05, 7.373e-05, -0.00031491, 0.00018832, -6.204e-05, -0.00030385, -2.737e-05, 0.00011827, -0.00036818, 0.00037406, 0.00019748, -7.915e-05, 0.00026293, -0.00087763, 0.00035377, -0.00041051, 0.00301306, 0.00170905, 0.00051163, -0.00086246, 0.00097256, 0.00231368, -4.556e-05, -0.00194737, -0.01133013, 0.00215978, 0.00099945, -0.00067992, -0.00168936, 0.00043921, 0.0018066, -0.00012061, -0.00389814, -0.00035055, -0.00673266, -0.0011496, 0.05899193, 0.00199198, -0.00221758, -0.00022327, -0.00083923, 0.00112461, 0.0001412, -2.9e-07, 0.00046472, 6.816e-05, 5.631e-05, 7.246e-05, -0.00011292, 0.00010028, -5.95e-06, 5.137e-05, -8.968e-05, -0.00012428, 0.00016595, -0.00031812, -1.824e-05, 8.991e-05, 5.381e-05, -8.166e-05, 8.755e-05, 0.0001687, -0.00118138, -0.00128551, -3.737e-05, 0.00066075, -0.00056862, -0.00122678, -0.00048588, 0.0209085, 0.00693727, -0.00302772, -0.00056572, -0.00067774, -0.03649083, 0.00190748, -0.00164277, 0.0011893, -0.05252296, -0.00650858, 0.00395252, 0.00169699, 0.0567188, 0.0013301, 0.0022445, -0.01214419, 0.00080729, 7.574e-05, -0.00010481, 0.00156643, 8.8e-07, -0.00032371, -0.00021191, -0.00066508, 0.00020642, -0.00035079, 0.0003331, 0.00045462, 0.00044529, -0.00016711, 0.00053571, -0.00027753, -2.622e-05, 0.00051666, -0.00147027, 2.873e-05, 0.00013899, 0.00322042, 0.00280573, 0.00040688, -0.00060275, -0.0027233, 0.00297985, 0.00162103, 0.00128825, 0.00192252, 0.00086801, -0.00465209, 0.00399029, -0.00227587, -0.00724896, 0.0021465, 0.00123359, -0.00061264, -0.00051429, -0.00080024, 0.00010021, 0.03076191, -0.0012681, 0.00078782, 0.00432556, -8.729e-05, 0.00028246, -9.065e-05, -8.664e-05, -0.00055075, 0.00013591, -8.558e-05, -0.00022529, -6.89e-06, 0.00039003, -0.00034344, 7.16e-05, -6.593e-05, 0.0005278, -0.00083555, 0.0005172, -0.0002769, -0.00029845, -0.00051898, 0.0003514, 0.00033665, 0.00030431, 0.00382441, -0.0008833, -8.276e-05, 2.909e-05, -0.0008527, -0.00123393, -0.00493037, 0.00207968, 0.00072485, -0.0006424, -0.00193684, 0.00043584, 0.00224996, -0.00056199, 0.00398411, -0.00134733, -0.01235882, 0.00115054, 0.01474414, -0.00170464, 0.00034612, 3.119e-05, -0.00015848, -0.00062002, 2.784e-05, -1.6e-06, -8.201e-05, -0.00023855, -1.549e-05, 0.00015256, 8.318e-05, -7.273e-05, 8.01e-06, 0.0008624, 0.00025802, 0.00029717, -7.446e-05, 6.314e-05, 7.481e-05, -6.06e-06, 6.212e-05, -0.00065062, 0.00078745, 0.00028159, 0.00029744, -0.00283591, -3.267e-05, -0.00041512, -0.00019856, -0.00028415, 0.00026935, -0.00098134, 0.00323129, 5.906e-05, -0.00289034, 0.00072957, 0.00130493, 7.427e-05, 0.00033631, 0.00071116, 7.777e-05, 0.01189601, 6.653e-05, 1.093e-05, -0.00011209, -1.991e-05, -0.00020431, -0.00027636, -2.662e-05, 0.00020708, -7.737e-05, 8.952e-05, -0.00012662, -6.499e-05, 0.00015872, -0.00060672, 0.0003285, -0.00020063, -2.033e-05, 8.6e-07, 6.475e-05, 0.0001138, 1.693e-05, 0.00028597, -6.31e-05, -0.0006433, 0.00020238, -0.00015348, 0.00023082, -0.00130247, -0.00016823, 0.000249, 0.00086914, 0.00202723, -0.00105955, 0.00017464, 0.0018767, -0.00069166, -6.913e-05, 0.00076179, 0.00019226, -6.727e-05, -0.00063871, 0.0318142, 0.00039167, -0.00040013, 0.00047533, -0.00035828, -0.00021594, -0.00011526, -0.00021433, 0.00019277, -0.00013427, 0.00022255, 7.989e-05, -0.00020753, -0.00030187, 2.5e-06, -0.00036822, -0.00035084, -0.00023111, -0.00129932, 0.0001331, 0.00051638, 0.0017924, -0.00022958, 0.00011076, -0.00028294, 0.00083143, 0.00072428, 0.0006697, 0.00134513, -0.00253375, 0.00119021, 4.292e-05, 0.00033021, 0.0007977, 0.00031367, 0.00010392, 0.00068049, 0.00052232, 0.00102436, -0.00103609, -0.00098516, 0.00361728, -0.00152621, -8.118e-05, -0.00131778, -0.00056709, -0.00010368, -0.00012041, 8.582e-05, -0.0001527, -0.00014259, 2.829e-05, -1.39e-06, -2.111e-05, 0.00023868, -4.396e-05, -2.952e-05, -2.219e-05, 5.04e-05, 5.237e-05, -0.00014054, 0.00019158, 0.00014381, 7.205e-05, 0.0001937, 0.0002623, 0.0001733, 0.00022155, 0.00041257, 8.72e-06, 0.00020803, -6.961e-05, 7.084e-05, 0.00010139, -0.00015908, 0.0002556, 0.0001694, -0.00034561, 6.036e-05, -7.425e-05, -4.689e-05, 0.00418024, 0.00023913, 0.00032691, 8.322e-05, -1.45e-05, -0.0001011, -3.584e-05, -4.152e-05, 0.00017941, 1.146e-05, -3.325e-05, 0.00019127, -0.00016658, -0.00019387, 0.00014137, -0.00035426, -3.544e-05, -1.963e-05, 0.00015987, 1.227e-05, -6.332e-05, -0.00020794, -4.303e-05, -0.00024167, -9.701e-05, -0.00022257, -0.00021185, 5.846e-05, -1.218e-05, 1.153e-05, -3.461e-05, -0.00041618, 0.00015768, 1.885e-05, 2.508e-05, 0.00035802, -0.00012301, 0.00011223, -6.505e-05, 0.15855979, -2.659e-05, -0.00045373, 0.0001145, -0.00075839, 5.1e-05, -0.00028177, 4.216e-05, -0.00037878, 8.945e-05, -0.00143841, 0.00019121, 0.00017652, 5.739e-05, 7.07e-06, 0.00010873, -3.164e-05, 5.778e-05, -0.0004872, 0.00024402, -0.00027529, 7.16e-05, -0.00052394, -7.841e-05, 0.00045377, 0.00018197, 0.00135981, 0.00019044, -0.00047296, 0.0012308, -2.272e-05, 0.00015502, 0.00031995, 0.00192912, -0.00042586, 0.00034724, -0.001282, -0.00012843, 0.00361612, 0.00023783, 0.00048472, 0.00013101, -0.0001466, -0.00019415, 5.769e-05, -2.8e-05, -3.693e-05, 2.501e-05, -7.258e-05, -1.37e-05, -0.00014754, 6.93e-06, 3.503e-05, 6.897e-05, 9.808e-05, -0.00026267, -3.786e-05, -1.11e-05, -0.00060348, 9.444e-05, -0.00012751, -0.00022135, 5.273e-05, 0.00063972, -0.00013706, 0.00039148, -0.00046057, -1.947e-05, 0.00028765, -1.058e-05, -0.00042726, 9.582e-05, 3.005e-05, -6.414e-05, 0.00025106, 0.00253193, 0.00022281, 8.163e-05, -1.43e-05, -0.0002798, 3.372e-05, 3.273e-05, 4.385e-05, -0.00018452, -0.0002556, 3.476e-05, 7.78e-05, -3.39e-06, 7.155e-05, 4.317e-05, 0.00018462, -0.00015532, -0.00029898, 0.00027587, -0.00052897, 8.019e-05, -0.0002097, 2.083e-05, -0.00019273, 0.00056043, 4.506e-05, 0.00021893, 9.75e-05, -8.481e-05, -0.00011493, 1.887e-05, -0.00036188, 0.00028195, 0.00011176, -2.57e-05, 0.00023705, 0.01183008, -0.00010155, -0.00014828, -6.981e-05, -9.8e-05, 8.976e-05, -0.0001222, 0.00034587, 0.00015926, 0.00027399, -2.192e-05, 4.159e-05, 0.00025952, 0.00014221, -0.00031423, -2.592e-05, -0.00055643, 0.00022019, 0.00011361, 7.595e-05, -0.00015407, 0.00025839, 0.00024804, 0.00033927, 0.00047723, 0.00013529, 0.00036173, -3.72e-06, 0.00016871, -0.00087917, -1.982e-05, -0.00057666, 2.799e-05, -0.00074836, -0.00025337, 0.00629513, -8.743e-05, -0.00019714, 2.242e-05, -0.00010181, 0.0001143, -2.407e-05, 8.867e-05, -4.514e-05, -9.44e-05, 1.865e-05, 0.00019661, 0.00029666, 5.174e-05, -0.0006869, -7.639e-05, 1.809e-05, -5.056e-05, -0.00031658, -0.0003204, -5.187e-05, -0.00029173, -0.00010425, -5.147e-05, -5.057e-05, 0.00050756, 1.731e-05, -0.0004877, -0.00027338, 0.00015989, -1.343e-05, -0.00010176, 0.00049548, 0.00021655, 0.00214081, 4.67e-05, -5.163e-05, -4.07e-05, -8.473e-05, 6.656e-05, -0.00016527, 7.915e-05, 6.174e-05, -1.433e-05, -0.00012276, 8.645e-05, 3.409e-05, 0.00016951, -7.344e-05, -0.00018021, 5.184e-05, 9.878e-05, 0.0001025, -7.003e-05, 4.569e-05, -1.522e-05, -0.00010629, 7.199e-05, -0.00025344, -3.994e-05, 8.064e-05, -0.00019753, -8.929e-05, 7.369e-05, 0.00039545, 0.00021955, 0.00011332, 0.00148612, 0.00010061, 0.00010792, 5.746e-05, 0.00015081, -5.976e-05, 2.384e-05, 0.00011081, 8.366e-05, -1.07e-06, -0.0001718, 1.35e-05, 1.826e-05, -3.529e-05, -0.00017135, -3.897e-05, -0.00021228, 3.169e-05, -0.00021028, 9.459e-05, -0.00022957, -0.00039013, 9.66e-05, -0.00018055, 0.00010511, 0.00066893, -0.00020248, 0.00022302, 1.252e-05, -0.00014113, 3e-06, 0.0001672, 0.00244126, -0.00011395, 5.269e-05, -0.00016937, 5.857e-05, -1.075e-05, -1.563e-05, 7.488e-05, 6.638e-05, -0.00015075, -7.123e-05, 0.00017196, 4.018e-05, -0.00021127, -7.902e-05, -0.00010428, 9.555e-05, 0.00014522, 0.00013582, -0.00045949, 0.00010281, -0.00033635, 0.00024714, 8.499e-05, 3.814e-05, 4.324e-05, 0.00043201, 9.541e-05, 0.00013553, 9.052e-05, 0.00023924, 0.00209251, -8.392e-05, -4.623e-05, -0.00029011, -0.00015571, -7.39e-05, -0.00017548, -6.974e-05, -4.44e-06, 0.00010453, 0.00018226, 9.669e-05, -5.884e-05, 3.927e-05, -0.00017303, 0.0001252, -9.355e-05, -1.073e-05, 0.00025584, -3.543e-05, -0.00016216, 4.505e-05, 0.00013052, -0.0002309, 0.00012483, -3.258e-05, -3.64e-06, 2.75e-05, 0.0001772, 9.703e-05, 0.00294956, -0.00024474, 0.00011603, 4.92e-05, -5.135e-05, -8.07e-06, 0.00023349, -7.345e-05, -7.651e-05, -7.454e-05, 3.643e-05, 0.00016137, 1.042e-05, -0.00036823, -4.35e-06, 0.0002788, -0.00011533, -0.00032377, -9.07e-06, -0.00019005, 0.00091901, 0.00013532, -0.00073768, -2.065e-05, 8.644e-05, 0.00019799, 0.00016917, -0.00011181, 2.804e-05, 0.01490341, 1.172e-05, 8.368e-05, 3.402e-05, 4.123e-05, 0.0004318, -6.057e-05, 0.00019978, -0.00026412, -0.00082985, 0.00035215, 2.753e-05, -0.00014292, -0.00054901, 0.00019983, 0.00012996, 0.00043487, -0.00042407, -0.00079884, 0.00023032, 6.089e-05, -4.525e-05, -0.00043558, 0.00034718, -1.641e-05, 4.432e-05, 4.28e-05, -0.00025126, 0.00897863, 0.00177102, -0.00343751, -0.0003024, 0.00036555, -0.00027074, 0.00017336, -0.00073811, 0.00037293, -0.00021228, -0.0001552, -0.00037612, -0.00028346, 2.442e-05, -0.00042779, -0.00115979, 8.58e-05, 7.245e-05, 0.00062919, -0.00096481, -0.00016484, 0.00055437, -1.329e-05, 0.00026375, -0.00045964, -2.622e-05, 4.794e-05, 0.00569137, -0.00235916, -0.00029023, -0.00010343, -1.505e-05, 0.00020055, 0.00069802, -0.00071795, -1.14e-05, 0.0003023, 0.00022921, -0.00013874, -4.816e-05, 0.00020084, 0.00010637, 0.00045237, 1.283e-05, 0.00020486, -0.00032282, 1.23e-05, -0.00037251, -0.00016924, -0.00011418, 0.00026258, 0.0005054, 3.629e-05, 0.00568493, -8.126e-05, -0.00010046, 0.0002877, -0.00015598, 0.0003154, -5.578e-05, -0.00020069, -0.00016906, -0.00036583, 0.00015609, -0.00032544, 1.794e-05, -0.00032672, 4.068e-05, -0.00025871, -0.00047098, 0.00035835, 0.0004456, -0.00033739, 0.00063911, 8.134e-05, 0.00038963, 0.00032554, 0.00022321, 0.00256079, -7.434e-05, -4.462e-05, -0.00020675, -4.96e-05, -0.00018894, 6.798e-05, -1.06e-05, -7.561e-05, -0.00014962, -8.86e-06, -8.73e-05, 6.181e-05, -0.00016486, -6.857e-05, 5.512e-05, -0.00012461, -1.341e-05, -0.00010016, 5.268e-05, -0.00013833, 7.228e-05, 3.88e-05, 0.00022645, 0.04165243, -0.00135, -0.00013984, 0.00032207, -0.00046432, -0.00028803, 0.00051004, -0.00044932, -0.00010398, 0.00027676, -0.00015519, 0.0006685, -3.705e-05, -0.00107081, 0.00130389, -0.00058065, 0.00014135, -0.0004234, 0.00085957, -8.983e-05, 0.0005119, -0.00015023, -0.00033604, 0.03701547, -0.00040096, 0.00046422, 0.00021639, -0.00031369, -0.00131402, 0.00022243, 0.00020959, 0.00089143, 1.042e-05, -0.00025296, -0.00011726, -0.00038626, 0.00048815, -0.00019071, -0.00068814, 0.00074051, 0.00061008, 0.00033786, -0.00067691, 0.0002691, -0.00155171, 0.00554426, 0.0002676, -0.00010411, -0.0003826, -0.00012419, 0.00043388, -2.136e-05, 0.00027787, -8.9e-07, 0.00026654, -0.0002346, -0.00011768, -0.00041306, -0.00010719, 0.00026114, 4.93e-05, 0.0002266, 0.00015099, 0.00021453, 0.00026883, 0.00012772, 0.05228353, -0.00980584, -0.00198286, 0.00118909, 0.00555372, 0.01971537, -0.00402777, 0.007307, -0.00701354, 0.0194116, -0.0077292, -0.00318035, -0.00066761, 0.00368386, -0.00446894, 0.00468825, -0.00289438, -0.00086728, 0.00405053, -0.00030308, 0.06805777, -0.01222117, -0.02106703, -0.0048202, 0.02947414, -0.00012994, -0.00088921, -0.00149975, -0.00913299, 0.01941025, 0.00169622, 0.00128602, -0.00281644, 0.03605443, 0.00226851, -0.00098637, 0.00061771, -0.00173746, -0.00113394, 0.0253442, 0.0040712, 0.0038092, -0.00432953, 0.00404345, -0.00084893, 0.00720882, -0.0001818, 0.00196054, 0.00391153, 0.00203001, -0.0115644, -0.0082745, -0.01247099, 0.00035549, -0.00047022, -0.01815037, 0.00024984, 0.02807114, -0.00010861, -0.00954673, -0.000771, 0.00045365, 0.00012065, 0.00284099, -0.00559828, 4.043e-05, -0.00046641, 0.0017459, -0.01505784, -0.00023681, -0.0003767, -0.00031898, 0.00136599, 0.00058718, 0.0388205, -0.00064743, 0.02389845, 0.00090851, -0.00668355, 0.00101336, -0.00226392, -0.0160254, 0.00207876, -0.00294588, 0.00142522, -0.01381393, -0.00035317, -0.0004115, 0.00039056, 0.00028051, 0.02865992, -0.00262079, 0.00384434, -0.00400102, 0.00494038, 0.00888828, -0.00065283, 0.00049511, 0.00050995, 0.01028678, 0.00355998, -0.00212898, -0.00039729, 0.00131536, -0.00072566, 0.03584493, -0.0014731, -0.00411865, -0.00348867, -0.00892891, 0.00851206, 0.0012785, -0.00725155, 0.00269726, -0.00035621, 0.00047528, 0.00029266, -0.00040332, -0.00162016, 0.07853085, -0.00844384, 0.00247958, -0.00071686, -0.00238394, -0.01168066, 0.00262834, -0.00134561, 0.00156375, -0.05982839, -0.00645695, 0.00066878, 0.00166254, 0.07076033, -0.00325739, 0.00092132, 0.0023352, 0.00152997, -0.00086426, 0.00234637, -0.00089938, 0.00120937, 0.0006043, -0.00839921, -0.00108646, 0.04139056, -0.00118109, -0.00059242, 0.00134452, -0.00426604, -0.00897573, -0.00484332, 0.00138695, -6.487e-05, -0.007069, -0.00015708, 0.03862149, -0.00768602, 0.00087018, -0.00521284, 0.00473592, -0.01381198, 0.00068048, -0.0001145, -0.00108221, 0.0003444, 0.05080644, -0.0028763, -0.01457661, 0.00184046, 0.01242777, 0.00287339, 0.00081179, -0.00070382, -0.00189032, 0.13501156, -0.00071774, 0.00171641, 0.00073356, -0.00927362, -0.0084645, -0.00451066, 0.00307499, 0.04653412, -0.0076877, 0.01656218, -0.00337973, 0.00018543, 0.00022104, 2.244e-05, 0.04599677, -0.0040232, 0.0002475, 0.00053717, -0.00997188, -0.00051531, 0.06312793, -0.00244555, 0.00010709, 0.0023731, -0.00154856, 0.13119504, 0.00558415, -0.00162876, -0.00097331, 0.07062437, 4.332e-05, -0.01121886, 0.05328111, -6.358e-05, 0.07491889] },
  };
  function convPattern(a) {
    const optionalPresent = ['gender','furLength','quantity','adoptionFee',
      'dewormed','hasVideo','colorCount'].some(k => a[k] != null && a[k] !== '')
      || a.dewormedUnknown || a.vaccinatedUnknown || a.sterilizedUnknown;
    if (optionalPresent) return 'full';
    if ((a.breed && String(a.breed).trim()) || a.state) return 'default';
    return 'bare';
  }

  /* ---- Medical guardrail v0.6.0 (sisir31) ----
     Starter Health>=2 is only 515/14,993 (3.4%; serious Health=3 is
     n=34 total), so the conversion read for medical animals is the
     weakest measured cell: full-pattern test AUC 0.557 (n=75; val
     0.660 n=79 - small-n instability, both stated), bare 0.511,
     default 0.573, and mean predicted 0.462 vs prevalence 0.347 on
     test (over-predicts). Val-only variants: health dummies and
     medical interactions did not lift val medical AUC; upweighting
     hurt overall val; a medical-only Platt recalibration (fit on
     val medical rows n=79, lambda=1 shrinkage, per pattern) lifted
     val medical log-loss in all 3 patterns and, read once on test,
     medical log-loss 0.691->0.660 (full), 0.696->0.683 (bare),
     0.679->0.664 (default), mean-p gap 11.5->7.8pts (full), overall
     test AUC 0.691->0.692 / 0.643->0.644 / 0.675->0.676.
     Nonmedical scores are bit-identical (max diff 0.0 measured).
     App medical>=1 maps to starter Health>=2; app medical 2-3
     (ongoing/urgent) is beyond starter support - flagged, routed
     to an unranked review lane, and guaranteed one board slot
     inside the existing urgent quota (see rankBoard/rotateBoard).
     work/sisir31-20261216/exp_medical*.py */
  const MED_PLATT = { bare: { a: -0.110512, b: 0.991129 },
    default: { a: -0.227572, b: 1.209726 },
    full: { a: -0.194938, b: 0.859421 } };
  const MED_AUC = { bare: [0.511, 0.685], default: [0.5746, 0.739],
    full: [0.5816, 0.687] }; // [test, val], n=75 / 79
  /* Sisir33 medical eval card: bootstrap 95% CI (2000x, seed 7) for
     medical AUC per pattern [test CI, val CI]; val subgroup
     calibration diffs all cover 0 (medical diff -0.000, CI
     -0.108..0.104, n=79). work/sisir33-20261216/evidence_ci.py.
     Rescuer-frequency feature measured +0.0031 val AUC but REJECTED:
     unknown-rescuer->train-mean flips it to -0.0028 (identity
     memorisation / cold-start artefact, not shelter volume). */
  const MED_AUC_CI = { bare: [[0.3765, 0.6531], [0.5622, 0.7987]],
    default: [[0.4427, 0.7076], [0.6256, 0.8449]],
    full: [[0.4426, 0.7223], [0.5646, 0.8034]] };
  function reliability(a) {
    const med = clamp(numOr(a && a.medical, 0), 0, 3);
    if (med < 1) return null;
    const pat = convPattern(a);
    const [aucTest, aucVal] = MED_AUC[pat];
    const [ciTest, ciVal] = MED_AUC_CI[pat];
    return { level: med >= 2 ? 'review' : 'caution', pattern: pat,
      subgroupAucTest: aucTest, subgroupAucVal: aucVal, subgroupN: 75,
      subgroupAucCi95Test: ciTest, subgroupAucCi95Val: ciVal,
      recalibrated: true,
      text: med >= 2
        ? `Medical-case guardrail (development signal, stated plainly): the starter data behind this score has almost no ongoing/urgent cases (serious health n=34 of 14,993), and its medical subgroup read is the weakest measured (test AUC ${aucTest}, 95% CI ${ciTest[0]}-${ciTest[1]}, n=75; val ${aucVal}, CI ${ciVal[0]}-${ciVal[1]}). The conversion number is recalibrated for medical cases but still rough - this animal is surfaced by urgency and the unranked review lane, not by conversion rank. State the vet cost and treatment plan in the story; a shelter reviewer should check this campaign before it is promoted. Plan: trust this number only after a labelled medical holdout of 200-300 cases from a shelter pilot.`
        : `Medical-case guardrail (development signal, stated plainly): minor medical need is where this model reads weakest (starter medical subgroup test AUC ${aucTest}, 95% CI ${ciTest[0]}-${ciTest[1]}, n=75; val ${aucVal}). The conversion number is recalibrated for medical cases; read it as rough, and state the treatment cost in the story.` };
  }

  /* ---- Supply frequency v0.7.0 (sisir32) ----
     Val-only: isotonic/beta calibration rejected (cross-fit val
     log-loss worse than Platt); of 9 feature variants only breed+
     state train-frequency cleared the predeclared bar (val AUC
     full 0.6986->0.7014, default 0.6858->0.6897; log-loss down;
     both val halves up; bootstrap val log-loss CI excludes 0).
     breed_freq coef -0.66/-0.68 (common breed = competing supply),
     state_freq +0.18/+0.33 (larger market). Bare bit-identical.
     Test once: full 0.6923->0.6945, default 0.6757->0.6793, bare
     0.6443 unchanged; paired bootstrap test AUC CI touches 0
     (full -0.0012..0.0055) - stated, not oversold. Unknown breed/
     state -> train-mean frequency. model/starter_v5.py. */
  const PRIOR = { wait_log: -0.175429, photo_quality_n: 0.475554,
    cost_log: -0.290651, breed_popularity: 0.287288,
    shelter_pressure: -0.076795, species_other: -0.201531 };
  const PRIOR_NEUTRAL = { wait_log: 0, photo_quality_n: 0.5, cost_log: 0,
    breed_popularity: 0.5, shelter_pressure: 0.5, species_other: 0 };
  const BREED_TE = {"Abyssinian":[0.5014,"cat",0.318],"Affenpinscher":[0.457,"dog",0.1187],"Airedale Terrier":[0.4787,"dog",0.0749],"Akita":[0.5264,"dog",0.0749],"American Bulldog":[0.4787,"dog",0.0749],"American Curl":[0.5158,"cat",0.2995],"American Shorthair":[0.4725,"cat",0.4589],"American Staffordshire Terrier":[0.4371,"dog",0.1497],"American Water Spaniel":[0.457,"dog",0.1187],"American Wirehair":[0.5221,"cat",0.1935],"Applehead Siamese":[0.4787,"cat",0.0749],"Australian Kelpie":[0.4251,"dog",0.2102],"Australian Shepherd":[0.4787,"dog",0.0749],"Australian Terrier":[0.4606,"dog",0.1738],"Balinese":[0.5264,"cat",0.0749],"Basenji":[0.5022,"dog",0.1738],"Basset Hound":[0.4421,"dog",0.1935],"Beagle":[0.5293,"dog",0.4557],"Bedlington Terrier":[0.5264,"dog",0.0749],"Belgian Shepherd Dog Sheepdog":[0.5479,"dog",0.1187],"Belgian Shepherd Laekenois":[0.5024,"dog",0.1187],"Belgian Shepherd Malinois":[0.554,"dog",0.318],"Bengal":[0.6172,"cat",0.4308],"Birman":[0.5024,"cat",0.1187],"Black Labrador Retriever":[0.4821,"dog",0.1935],"Black Mouth Cur":[0.5675,"dog",0.1497],"Bobtail":[0.4587,"cat",0.2995],"Bombay":[0.4464,"cat",0.2246],"Border Collie":[0.5014,"dog",0.318],"Boston Terrier":[0.4806,"dog",0.1497],"Boxer":[0.5021,"dog",0.2102],"British Shorthair":[0.5881,"cat",0.356],"Bull Terrier":[0.4846,"dog",0.2487],"Bullmastiff":[0.5017,"dog",0.277],"Burmese":[0.5142,"cat",0.3236],"Burmilla":[0.4371,"cat",0.1497],"Calico":[0.4589,"cat",0.4692],"Cattle Dog":[0.4787,"dog",0.0749],"Cavalier King Charles Spaniel":[0.5024,"dog",0.1187],"Chartreux":[0.5024,"cat",0.1187],"Chausie":[0.4787,"cat",0.0749],"Chihuahua":[0.5965,"dog",0.3387],"Chocolate Labrador Retriever":[0.4787,"dog",0.0749],"Chow Chow":[0.5479,"dog",0.1187],"Cocker Spaniel":[0.6211,"dog",0.3709],"Collie":[0.6146,"dog",0.2684],"Coonhound":[0.457,"dog",0.1187],"Corgi":[0.5329,"dog",0.277],"Cymric":[0.5024,"cat",0.1187],"Dachshund":[0.5398,"dog",0.3236],"Dalmatian":[0.4909,"dog",0.3674],"Dilute Calico":[0.4806,"cat",0.1497],"Dilute Tortoiseshell":[0.4806,"cat",0.1497],"Doberman Pinscher":[0.4807,"dog",0.4348],"Domestic Long Hair":[0.5912,"cat",0.5728],"Domestic Medium Hair":[0.5777,"cat",0.7326],"Domestic Short Hair":[0.5252,"cat",0.8469],"Dutch Shepherd":[0.5264,"dog",0.0749],"Egyptian Mau":[0.5024,"cat",0.1187],"English Bulldog":[0.5022,"dog",0.1738],"English Cocker Spaniel":[0.579,"dog",0.2102],"English Springer Spaniel":[0.4787,"dog",0.0749],"Exotic Shorthair":[0.4806,"cat",0.1497],"Extra-Toes Cat (Hemingway Polydactyl)":[0.5479,"cat",0.1187],"Field Spaniel":[0.4787,"dog",0.0749],"Flat-coated Retriever":[0.457,"dog",0.1187],"Fox Terrier":[0.5024,"dog",0.1187],"Foxhound":[0.5264,"dog",0.0749],"French Bulldog":[0.5024,"dog",0.1187],"German Pinscher":[0.5675,"dog",0.1497],"German Shepherd Dog":[0.5983,"dog",0.4557],"German Spitz":[0.5024,"dog",0.1187],"Glen of Imaal Terrier":[0.5264,"dog",0.0749],"Golden Retriever":[0.6225,"dog",0.5057],"Great Dane":[0.5022,"dog",0.1738],"Greyhound":[0.5024,"dog",0.1187],"Himalayan":[0.5675,"cat",0.1497],"Hound":[0.4835,"dog",0.2246],"Husky":[0.5239,"dog",0.3477],"Irish Setter":[0.457,"dog",0.1187],"Irish Terrier":[0.4787,"dog",0.0749],"Irish Wolfhound":[0.5264,"dog",0.0749],"Jack Russell Terrier":[0.4453,"dog",0.4087],"Jack Russell Terrier (Parson Russell Terrier)":[0.5241,"dog",0.1497],"Japanese Bobtail":[0.5024,"cat",0.1187],"Javanese":[0.5205,"cat",0.2246],"Kai Dog":[0.4787,"dog",0.0749],"Korat":[0.5024,"cat",0.1187],"Kuvasz":[0.5264,"dog",0.0749],"Labrador Retriever":[0.5176,"dog",0.5224],"Lhasa Apso":[0.5479,"dog",0.1187],"Lowchen":[0.4787,"dog",0.0749],"Maine Coon":[0.5379,"cat",0.3339],"Maltese":[0.5329,"dog",0.277],"Manchester Terrier":[0.5264,"dog",0.0749],"Manx":[0.5205,"cat",0.2246],"Mastiff":[0.4787,"dog",0.0749],"Miniature Pinscher":[0.5477,"dog",0.4111],"Mixed Breed":[0.4267,"dog",0.9005],"Mountain Dog":[0.4787,"dog",0.0749],"Munsterlander":[0.5479,"dog",0.1187],"Nebelung":[0.457,"cat",0.1187],"Norwegian Forest Cat":[0.5439,"cat",0.1738],"Ocicat":[0.5264,"cat",0.0749],"Old English Sheepdog":[0.4787,"dog",0.0749],"Oriental Long Hair":[0.5536,"cat",0.2487],"Oriental Short Hair":[0.4135,"cat",0.4087],"Oriental Tabby":[0.4421,"cat",0.1935],"Papillon":[0.5479,"dog",0.1187],"Pekingese":[0.6018,"dog",0.259],"Persian":[0.6539,"cat",0.5482],"Pit Bull Terrier":[0.4737,"dog",0.306],"Pixie-Bob":[0.4787,"cat",0.0749],"Pomeranian":[0.6231,"dog",0.3122],"Poodle":[0.6327,"dog",0.5143],"Pug":[0.5471,"dog",0.285],"Ragamuffin":[0.5264,"cat",0.0749],"Ragdoll":[0.6018,"cat",0.259],"Rat Terrier":[0.4821,"dog",0.1935],"Retriever":[0.5024,"dog",0.1187],"Rhodesian Ridgeback":[0.4787,"dog",0.0749],"Rottweiler":[0.5936,"dog",0.4541],"Russian Blue":[0.6015,"cat",0.2995],"Saint Bernard":[0.5675,"dog",0.1497],"Samoyed":[0.4787,"dog",0.0749],"Schnauzer":[0.5436,"dog",0.4247],"Scottish Terrier Scottie":[0.5479,"dog",0.1187],"Setter":[0.457,"dog",0.1187],"Shar Pei":[0.5501,"dog",0.2684],"Sheep Dog":[0.4787,"dog",0.0749],"Shepherd":[0.5241,"dog",0.1497],"Shetland Sheepdog Sheltie":[0.5264,"dog",0.0749],"Shiba Inu":[0.4806,"dog",0.1497],"Shih Tzu":[0.6525,"dog",0.5353],"Siamese":[0.6424,"cat",0.5638],"Siberian":[0.5479,"cat",0.1187],"Siberian Husky":[0.596,"dog",0.3122],"Silky Terrier":[0.515,"dog",0.3122],"Silver":[0.4371,"cat",0.1497],"Singapura":[0.4662,"cat",0.2373],"Snowshoe":[0.4421,"cat",0.1935],"Somali":[0.5439,"cat",0.1738],"Spaniel":[0.4787,"dog",0.0749],"Spitz":[0.454,"dog",0.4348],"Staffordshire Bull Terrier":[0.4787,"dog",0.0749],"Standard Poodle":[0.5024,"dog",0.1187],"Tabby":[0.563,"cat",0.5864],"Terrier":[0.4786,"dog",0.5162],"Tiger":[0.531,"cat",0.2925],"Tonkinese":[0.5241,"cat",0.1497],"Tortoiseshell":[0.5844,"cat",0.3637],"Toy Fox Terrier":[0.5024,"dog",0.1187],"Turkish Angora":[0.4821,"cat",0.1935],"Turkish Van":[0.4821,"cat",0.1935],"Tuxedo":[0.5282,"cat",0.387],"Weimaraner":[0.4371,"dog",0.1497],"Welsh Corgi":[0.5264,"dog",0.0749],"West Highland White Terrier Westie":[0.4821,"dog",0.1935],"Whippet":[0.5024,"dog",0.1187],"White German Shepherd":[0.5024,"dog",0.1187],"Wirehaired Terrier":[0.4787,"dog",0.0749],"Yellow Labrador Retriever":[0.4211,"dog",0.2684],"Yorkshire Terrier Yorkie":[0.5675,"dog",0.1497]};
  const STATE_TE = {"Selangor":0.5195,"Kuala Lumpur":0.4995,"Pulau Pinang":0.4227,"Johor":0.5575,"Melaka":0.3818,"Pahang":0.5428,"Kedah":0.4645,"Perak":0.4002,"Negeri Sembilan":0.4296,"Terengganu":0.4159,"Sabah":0.4879,"Sarawak":0.359,"Kelantan":0.588,"Labuan":0.457};
  const STATE_FREQ = {"Selangor":0.9423,"Kuala Lumpur":0.8514,"Pulau Pinang":0.6876,"Johor":0.6345,"Melaka":0.4963,"Pahang":0.4492,"Kedah":0.4706,"Perak":0.6164,"Negeri Sembilan":0.5515,"Terengganu":0.3339,"Sabah":0.3122,"Sarawak":0.2373,"Kelantan":0.2487,"Labuan":0.1187};
  const TE_PRIOR = 0.5027;
  const V2_ORDER = ["age_log","young","senior","photo_count_n","story_n","medical_n","sterilized","vaccinated","special_needs","mixed_breed","species_cat","size_medium","size_large","gender_female","gender_mixed","dewormed","dewormed_unknown","vacc_unknown","steril_unknown","fur_medium","fur_long","size_small","qty_log","has_video","fee_free","fee_log","name_present","story_words_log","story_exclaim","story_caps","story_has_digit","color_count","age_sq","photo_sq","no_photo","cat_x_age","young_x_photo","steril_x_young","cat_x_steril","story_x_photo","kw_vaccinat","kw_deworm","kw_steril","kw_neuter","kw_spay","kw_urgent","kw_free","kw_rescu","kw_adopt","kw_loving","kw_playful","kw_friendly","kw_shy","kw_toilet","kw_litter","kw_trained","kw_healthy","kw_sick","kw_injured","kw_abandon","breed_te","state_te","breed_freq","state_freq"];
  const V2_MEANS = {"age_log":0.3244,"young":0.7569,"senior":0.0167,"photo_count_n":0.4372,"story_n":0.4649,"medical_n":0.0122,"sterilized":0.201,"vaccinated":0.3891,"special_needs":0.0023,"mixed_breed":0.2799,"species_cat":0.4551,"size_medium":0.6877,"size_large":0.0865,"gender_female":0.4832,"gender_mixed":0.1444,"dewormed":0.5582,"dewormed_unknown":0.1196,"vacc_unknown":0.1276,"steril_unknown":0.122,"fur_medium":0.3568,"fur_long":0.0541,"size_small":0.2257,"qty_log":0.3599,"has_video":0.0375,"fee_free":0.8453,"fee_log":0.0981,"name_present":0.9122,"story_words_log":0.6462,"story_exclaim":0.0621,"story_caps":0.0396,"story_has_digit":0.4552,"color_count":0.6643,"age_sq":0.1398,"photo_sq":0.268,"no_photo":0.023,"cat_x_age":0.138,"young_x_photo":0.3429,"steril_x_young":0.0799,"cat_x_steril":0.0818,"story_x_photo":0.2282,"kw_vaccinat":0.1386,"kw_deworm":0.0855,"kw_steril":0.001,"kw_neuter":0.1037,"kw_spay":0.1218,"kw_urgent":0.0295,"kw_free":0.0555,"kw_rescu":0.1761,"kw_adopt":0.5095,"kw_loving":0.1508,"kw_playful":0.1832,"kw_friendly":0.1278,"kw_shy":0.0233,"kw_toilet":0.0473,"kw_litter":0.0727,"kw_trained":0.0942,"kw_healthy":0.1455,"kw_sick":0.0065,"kw_injured":0.0076,"kw_abandon":0.0595,"breed_te":0.4994,"state_te":0.5036,"breed_freq":0.7469,"state_freq":0.8653};
  const COV2_TRI = [0.12578168, -0.01560391, -0.02261046, 0.00815932, -0.0137587, 0.00827988, -0.00250774, -0.00337404, 0.0012433, 0.00265099, -0.00107149, 0.00309079, -0.001287, 0.0012419, -0.00132901, 0.00252285, -0.00052523, -0.00011651, 0.00041712, -0.00187291, 4.926e-05, -0.00340099, 4.51e-05, -0.00863625, -0.00041719, -0.02563556, -0.02819052, -0.005307, -0.02345667, 0.00091, -0.00539644, -3.128e-05, -0.00287341, -0.00882786, 0.0004805, -0.00067792, 0.0027212, 0.00704545, 0.00531041, -0.00170299, 0.00430826, 5.913e-05, 0.00058053, 0.00052582, 0.00041047, 0.00090107, -0.00015019, 0.00068425, 0.00064317, -0.0005237, 0.00059821, 0.0001131, 0.00034002, 0.00182992, 0.00035994, -0.00010408, 0.00110751, 9.086e-05, 0.00075516, 0.00095465, 0.00037058, -0.02227639, -0.01687709, -0.0118476, -0.01019996, -0.0115817, -0.02090895, -0.00413061, -0.01322055, -0.00359663, -0.01361125, -0.01427313, -0.00505616, -0.00422159, -0.00279142, 0.00230347, 0.00798604, -0.01149822, -0.00204922, -0.000908, -0.00870792, 0.00795159, -0.0004383, 0.00062683, -0.01122892, 0.00364091, 0.01018424, 0.00592522, -0.00166524, 0.05511926, 0.00839449, 0.00190673, -0.00020668, -0.00012896, -0.00037195, -0.00038186, -0.00102234, 0.00066863, 1.621e-05, 0.00274899, 0.00012462, 5.313e-05, 0.00013457, 0.00097031, -0.00055366, -0.00032547, -0.00091407, -0.00045804, 0.00028003, -0.00151273, -0.00017775, -0.00161719, -2.137e-05, 0.0008859, 0.00150654, 0.00020236, -0.00035141, 0.00077794, -0.00058607, 0.00019385, 0.00039585, -0.00275171, 0.00067963, -0.00043354, -0.01110607, 0.00018354, -0.00307029, 0.0026981, -0.00054224, -7.61e-06, 6.031e-05, -0.00113448, 0.00045285, 0.00033359, 8.297e-05, 3.165e-05, 0.00017552, 0.00013528, -0.00044373, -0.00034193, -0.00067786, -0.00038994, 0.00030355, 0.00050705, -0.00076866, -2.594e-05, -0.00056576, -0.00090893, -9.745e-05, -0.00585072, -0.00728852, 0.00342404, 0.00147473, 0.0113574, -0.00722974, -0.01547856, -0.00318372, 0.00051971, 0.00162608, 0.0185987, -0.02385778, -0.00946248, -0.0027253, -0.00298217, -0.02101508, -0.00023201, -0.02311972, 0.00227732, -0.00146683, 0.00622496, 0.00221538, -0.00030208, 0.00185876, 0.00140393, -0.00040263, 0.00278391, -0.00025232, 0.02389608, -0.00948821, 0.00429449, 0.00088505, 0.00029051, 0.00357636, -0.00012639, -0.00022786, -0.00017483, -8.455e-05, -1.089e-05, 0.00011977, 9.1e-07, -0.00012282, -0.0002154, -0.0005088, 0.00023695, 0.00072081, 0.00018105, 0.00098391, -0.00010887, 0.00093154, -9.227e-05, -0.00053108, -0.00134808, 0.00022768, 0.00018525, 0.00025716, -0.00055315, 0.00012634, 0.00011112, 0.01061283, 0.00174684, 0.00055843, -0.00113033, -0.01278919, -0.00555527, 0.00044859, -0.00134364, -4.847e-05, -0.00023388, 0.00050319, 9.841e-05, 0.0003112, 0.00043128, 9.159e-05, 7.243e-05, -0.00014468, -0.00024397, -0.00025354, 1.099e-05, -0.0006628, 7.324e-05, 0.00043015, -0.00076565, 5.901e-05, 0.00072118, 0.00026726, -0.00020404, -0.00078156, -0.00023452, -0.00216044, 0.00031135, 0.00451669, -0.0003631, 0.00602504, -9.991e-05, 0.00204337, -0.0021291, 0.00396552, 0.00917775, 0.00086296, 0.00022264, -0.0003583, 0.00321792, -0.00149692, 0.00263999, -0.00053631, 0.0006036, -0.00040832, -0.00168034, 4.712e-05, 0.00067211, 0.00012634, 0.00519906, -0.00108325, 0.00030249, 0.05205427, 0.00047839, -0.00154866, -0.00021812, 0.00057738, 0.00010122, -0.00033818, 8.561e-05, -0.00076437, -0.00017433, 0.00041498, -2.961e-05, -4.28e-05, 6.289e-05, 0.00018885, -0.00011683, 0.00010652, -1.943e-05, 0.00202774, -0.00024065, 8.06e-05, 0.00018806, 0.00136995, 0.00419686, -7.585e-05, 0.00204445, -0.00031285, 0.00012242, -8.239e-05, -3.236e-05, -0.0216188, -0.00065326, 0.00124258, 0.00291752, -0.00127605, -1.227e-05, -0.00034884, 0.00079751, 0.00029748, -0.00021311, -0.00296649, -0.00027921, -0.00041799, -0.00015248, -0.00040299, 0.00014169, 0.00019021, -0.00018279, 0.00022837, -0.00026784, -0.00013894, -0.00074086, -0.00024482, 0.00061858, -7.246e-05, -0.00280991, 0.00135605, 0.00019133, 0.00146065, 0.00028673, -0.00092057, -0.00028762, 0.0003452, 0.00076284, -0.01149851, 0.00024026, 0.00113634, -0.00024826, 0.00099265, -0.02667305, 0.0031103, -0.00221995, 0.00094445, 0.00396563, -0.00018885, -0.00544729, -0.00034921, -0.00080359, -0.00084607, 0.00557961, -0.00178924, -0.00210569, -0.00524275, 0.00066555, -0.00103093, 0.00170206, 0.05983224, 0.00216032, 0.00067222, -0.00046102, -0.00018524, -0.00091907, -0.00034109, 0.00090132, 0.0001142, -9.723e-05, 0.00014273, -9.003e-05, 4.871e-05, -0.00011467, -0.0003302, 0.00010639, 1.751e-05, 0.00254565, -1.697e-05, -0.00042482, 5.151e-05, -0.00141916, -0.00064588, 1.685e-05, 0.00064821, -0.00057, 3.466e-05, -2.392e-05, -0.00096332, 0.00036423, -0.02375574, 0.00295622, -0.00033853, -0.01085754, 7.981e-05, -0.00049724, -0.00625737, -5.91e-06, -2.558e-05, 0.00060797, 0.00019649, 9.152e-05, 0.00028829, 5.392e-05, -0.00011041, 0.0001883, 0.00010268, -7.308e-05, 6.216e-05, 0.00040805, -0.00047126, -2.38e-06, -8.491e-05, 3.66e-06, 0.00124796, 9.13e-05, -0.0002621, -0.00340605, -0.0007725, 0.00575761, 0.0002549, 0.00169542, -0.00209022, 0.00283383, -0.00302766, -0.0072831, 0.00251687, -0.00143567, 0.00058262, -0.00164802, 0.00562379, -0.0005415, -0.00023531, 0.00212251, -0.00127208, 0.00431912, -0.00250777, 0.00377191, 0.00109428, 0.00139326, -0.0004338, -0.00107851, -0.0194579, -0.00307928, 0.00034227, 0.02470544, -0.00147591, -0.00025537, 0.00034897, 0.00062087, -0.0004451, 3.932e-05, -4.14e-06, 2.888e-05, -0.00010244, -4.794e-05, -0.00049316, 0.00016087, 0.00032395, -0.00060117, -0.00018766, 0.00013126, -2.473e-05, 6.74e-05, 0.00010426, -0.00067719, -0.00026491, -0.0002246, -0.02326507, 0.00017314, -0.001994, -0.00055196, 9.236e-05, 1.099e-05, 0.00596774, -0.00307896, 7.801e-05, -0.00210105, 0.00015101, -0.00011749, -0.01599269, -0.00050038, -0.00012733, -4.685e-05, -0.00052159, -7.619e-05, -0.00023106, -0.00023871, -0.00036167, -0.00037108, -0.00024387, -0.00015768, 0.00023319, -0.0001885, -6.182e-05, -0.00035104, -3.716e-05, 0.00017424, 0.00163847, -0.00048205, -0.000764, -0.00139547, 0.00016966, 6.456e-05, -0.00022147, -0.00076801, -0.00061296, -0.00053074, 0.00074054, 0.00127311, -0.00062324, -0.000592, 9.88e-05, -0.00023621, 3.742e-05, -0.0007559, -0.0007874, 1.15e-06, -0.00031455, 0.00383313, -0.00033266, -0.00037618, -0.00102711, -0.00038428, -0.00037459, 0.00061782, -0.00046046, -0.00059012, 0.00022592, 0.06925042, 0.00041282, -7.118e-05, -0.02471135, 0.00015463, -0.00011976, 0.00017669, 0.00016661, 0.00053951, 0.00066314, 0.00016538, -5.189e-05, -0.00042561, -0.00079003, -0.00033651, -7.14e-05, -0.0003433, 0.00071376, 0.00036874, 0.00115292, 0.00089157, 0.00069987, 0.0005636, 7.4e-06, 0.00136571, 0.00033503, -1.831e-05, -0.00064445, -0.00062811, -0.00013891, -0.00058203, -0.00061224, -0.00037524, 0.00089672, 1.436e-05, -0.00017967, -0.00019406, -0.00021098, 0.00057366, 0.00022903, -0.00127055, 0.0003975, -7.135e-05, 6.77e-05, 4.305e-05, 0.00050664, -0.00029398, -0.00014949, -0.00024413, -4.391e-05, 0.00055353, 0.00038184, -0.00032947, -0.00347239, -0.0001457, -0.00025218, 0.00071604, -0.0008081, 0.00016479, -0.00074842, 0.00028357, -0.00085498, -0.00149022, 0.00012217, -0.00033357, 0.0009049, -0.0008503, -0.00066665, -0.00358104, 0.00244307, -0.00088619, 1.298e-05, -0.00090801, 0.00086575, 9.978e-05, 0.00101865, 0.00156099, -0.00304982, 0.0003327, -0.00081089, 0.00025819, 5.92e-05, -0.00518347, 0.00889324, -0.00030958, 0.00104269, -0.00026104, -0.00038011, 2.606e-05, 0.00013825, -0.00021395, -0.00021116, -7.599e-05, 2.703e-05, 7.753e-05, 0.00143928, 7e-05, 0.00017331, -0.00016431, -0.00018078, 9.694e-05, -0.00073883, -0.00053052, -9.206e-05, 8.588e-05, 7.328e-05, -0.00015542, 7.224e-05, -0.00010454, -0.00083254, -0.00031513, 0.00017054, 0.00214073, 0.00095464, -0.00781519, -0.00320984, 0.00023298, -1.434e-05, 8.959e-05, 0.00043468, -0.0001098, -6.5e-06, -4.852e-05, 0.000116, 2.15e-06, -6.464e-05, -3.894e-05, 0.00015062, -0.00019582, -0.0001445, -0.00026293, -6e-08, -2.974e-05, -6.91e-05, 0.00018664, -0.00031211, -0.0001354, 0.00144532, -0.00064784, 0.00055445, 0.00022185, 0.00194199, 0.0004314, 0.00158686, 1.175e-05, 0.00029013, -0.00017371, -0.0011946, -0.00067095, 0.00092407, 0.00070355, -0.00209533, -0.00116938, -7.412e-05, 0.0004898, 0.00019494, -4.602e-05, 1.524e-05, 0.00015554, -0.00063945, -7.477e-05, -0.00014299, -0.0003084, -0.00022016, -0.00020434, 0.00284613, 0.00017553, 8.844e-05, 0.00036451, 2.466e-05, -3.03e-05, 1.788e-05, -9.278e-05, -0.00140208, -0.00118376, 0.00175583, -0.00021479, -3.802e-05, -0.00020556, 5.64e-06, -1.461e-05, -9.404e-05, -0.00023479, -0.00068186, -0.00015706, -0.00045094, 4.32e-05, 0.00030616, 8.18e-05, 4.762e-05, -2.412e-05, 0.00015685, 4.865e-05, -1.99e-06, -7.003e-05, -0.00029959, -0.0001566, -0.00010282, -0.00044912, 6.721e-05, 1.378e-05, 0.00026524, -2.357e-05, 0.00013415, 0.00010973, 6.562e-05, -6.175e-05, -4.7e-05, 1.954e-05, -0.00010166, -0.00013101, 8.16e-06, 6.381e-05, -4.026e-05, 4.696e-05, 0.0003625, 0.00014993, 8.121e-05, 1.44e-05, -0.00038051, 0.00028773, -0.00052727, -0.00029345, -0.00011395, 0.0001304, 0.00013908, 0.00023757, 9.019e-05, -0.0005307, 0.00024087, -0.00035697, 0.00016285, 0.00027266, -0.00037826, -0.00032829, -4.5e-07, -0.00021255, 0.00038034, 1.471e-05, -0.00024795, 2.71e-06, -0.00022093, 0.00017425, 3.252e-05, 0.00013615, -4.637e-05, 0.09380545, -0.00010416, 0.00064851, -6.219e-05, 1.42e-06, -8.013e-05, -1.952e-05, 0.00035828, 0.00023704, -0.00011297, 0.00020165, 0.00015971, 0.00035977, 6.077e-05, -0.0004006, 2.953e-05, -0.00071745, -0.00121717, -0.00076633, -0.00037514, -1.555e-05, -0.0010093, -0.00021428, -0.00029648, -0.00012049, 0.00024072, -0.0026313, -0.00054362, 0.0016732, -0.00101037, -0.00094759, -0.00080634, -4.565e-05, -9.797e-05, 4.694e-05, 2.331e-05, -2.148e-05, 0.00099689, -0.00016774, -0.00025099, 0.00020305, -8.582e-05, 1.61e-06, 0.00015363, -0.00015859, 0.0003043, 7.624e-05, -5.949e-05, 4.528e-05, 0.00053001, 0.0003416, -0.00033034, -0.00078371, -0.00123842, 0.00041702, 0.00061604, -0.00130079, -0.0008756, -0.0019832, 0.00037944, -0.00080017, -0.000293, -0.00062063, -0.00098267, 0.00184227, 0.00280966, 0.00139733, -0.00052106, -0.00089021, 0.00124301, 0.00087683, 9.323e-05, -0.00044884, -0.0029863, -0.00314978, -0.0003462, 0.00042561, -8.989e-05, -0.00022356, -0.0011417, 0.00188892, 0.00038361, 7.88e-06, -9.228e-05, -2.494e-05, -0.00013129, -4.665e-05, -1.301e-05, 7.796e-05, -5.836e-05, -0.00012686, 0.00013968, 8.44e-05, -0.0003035, 3.108e-05, -1.125e-05, 0.00021502, -0.00013369, 0.00115601, -9.69e-06, -0.00080098, -3.08e-05, -7.406e-05, 0.00031555, 2.524e-05, 0.00028046, -0.00059724, -5.543e-05, 0.00016869, 0.00013443, 1.836e-05, -4.482e-05, 0.00012108, -3.43e-06, -7.033e-05, 1.307e-05, -0.00024077, 3.842e-05, 6.664e-05, -0.00010196, -8.08e-06, 4.703e-05, -2.7e-05, 7.75e-06, -8.872e-05, -3.621e-05, -5.787e-05, 7.77e-06, -0.00017177, 0.00031167, -1.74e-05, -0.0002677, -8.116e-05, 0.00112457, -0.00048981, 0.00011984, -0.00015862, 0.00033398, -0.00012599, -0.00010182, 0.00019357, -5.591e-05, 0.00049158, 0.00012952, 2.716e-05, 0.00085292, -0.00063983, 0.00052262, 0.00028393, -6.432e-05, -0.00025899, 0.00051978, 1.86e-05, -0.00014343, -0.00062435, -0.00026853, 0.00030227, -6.951e-05, 4.673e-05, 0.00746836, 0.00022369, 0.00025753, 9.862e-05, -0.00026138, 2.2e-05, 0.00027591, 0.00019325, -6.485e-05, 0.00022265, 2.137e-05, -0.00048122, 0.000279, -0.00028991, 0.00033883, -0.00014495, 0.00034361, 0.00034965, -0.00048376, 7.537e-05, -3.654e-05, -0.00060801, 0.00107764, 0.00082789, -0.00071479, -0.01538862, -0.00048135, -0.00012306, 0.00138643, -0.00044877, -3.602e-05, 3.875e-05, -0.00032569, -5.301e-05, 0.00018538, 0.00019346, 0.00015039, -6.139e-05, 0.00026575, -6.528e-05, -0.00023887, -6.757e-05, 1.193e-05, -0.00033936, -0.00062019, -0.00010038, -0.00020381, 0.0003507, -8.609e-05, 8.382e-05, -0.00741293, -0.0007131, 0.00058878, 0.0001291, -0.0003208, -0.00399562, 0.00035656, -0.00307256, -0.00313959, -0.00483512, 0.00119976, 0.00010074, 0.00089152, 0.00083673, 0.00164646, 4.57e-05, -0.00028956, -0.00020076, -0.00044257, -0.00036744, 0.0019662, -0.00099358, 0.00013072, 0.00024387, -0.00017216, 0.00032358, 0.00104486, 4.91e-06, 0.00093017, -0.00089684, -4.251e-05, -8.917e-05, -5.345e-05, -4.817e-05, -1.826e-05, 0.00012519, -3.831e-05, 9.998e-05, -3.333e-05, 3.87e-06, 7.316e-05, 0.00021521, 0.00018679, -2.311e-05, 0.00025597, -9.798e-05, -4.598e-05, -2.158e-05, -4.062e-05, 0.00016156, -8.399e-05, 6.38e-05, -0.0005539, -0.00012621, 3.026e-05, -2.628e-05, -6.182e-05, -8.09e-06, -8.23e-06, -5.744e-05, -4.177e-05, -1.79e-05, -1.797e-05, 8.96e-06, -3.344e-05, -2.67e-06, -7.911e-05, 4.497e-05, 1.78e-05, -9.591e-05, -8.67e-05, -4.805e-05, 1.97e-06, -2.19e-05, -1.063e-05, 2.815e-05, 6.342e-05, 0.00052207, 0.00010093, -0.00017564, -8.479e-05, 0.0003631, 0.00032674, 0.00025157, 3.027e-05, 0.00013801, 0.00022513, 3.483e-05, 0.0001346, -4.945e-05, 0.00010052, 0.00020336, -0.00038792, 1.38e-06, 0.00010045, 0.00013541, 0.00025035, 0.00029177, -6.124e-05, -4.474e-05, -2.62e-05, 7.365e-05, 4.319e-05, -8.431e-05, 5.686e-05, 0.00221415, 0.00013271, 0.00019936, -1.51e-06, -0.00014601, 0.00012126, 2.041e-05, -6.983e-05, -0.00016582, -0.00131731, -0.00010436, -5.197e-05, -0.00016825, -0.00044412, 1.889e-05, -0.00052376, 0.00015666, 9.071e-05, 1.357e-05, 8.192e-05, -0.00023023, 0.00019398, 5.888e-05, -0.00049261, -0.00015838, -3.278e-05, -1.017e-05, -7.867e-05, -2.78e-06, 7.71e-05, -9.18e-05, -1.522e-05, -3.09e-05, 2.612e-05, 9.017e-05, 3.633e-05, 1.943e-05, 7.066e-05, -1.401e-05, -1.982e-05, 0.00016626, 4.17e-05, 6.564e-05, 0.00011015, -5.983e-05, 0.00011916, 0.00013392, 4.58e-06, -0.00023382, -0.00028517, 0.00021496, 0.0001589, -6.19e-05, -0.00030308, -0.00011721, 7.01e-06, 0.00010868, 8.36e-05, -4.14e-05, -0.00021488, 0.00016123, -0.00014611, 0.00036264, -0.0003426, -0.00013544, -0.00014453, 9.226e-05, -0.00024131, -0.0002559, -0.00019393, -0.00013682, 1.654e-05, 7.153e-05, 1.16e-05, -8.837e-05, 3.657e-05, 0.0016555, 0.0009983, -4.425e-05, -2.58e-06, 0.00011618, -0.00015964, 2.949e-05, 0.00010687, -9.02e-05, 3.93e-06, 3.018e-05, 1.222e-05, 0.00021505, 4.771e-05, 9.362e-05, -3.312e-05, 0.00027201, -5.42e-06, -0.00024456, -5.067e-05, -0.00017187, 0.00010069, -0.00035233, -9.82e-05, -2.61e-05, 0.000202, 0.00013867, -1.93e-06, 3.4e-05, -0.00030587, 0.00026937, -0.00053301, 1.987e-05, -3.187e-05, -0.00010403, -1.94e-05, 4.699e-05, 2.715e-05, -2.997e-05, -0.00013087, -1.134e-05, 5.589e-05, 2.403e-05, 4.427e-05, -0.00010839, 5.069e-05, -3.58e-06, 5.678e-05, 0.00023574, 0.00010959, 8.612e-05, 0.00025664, 0.00013695, 0.00014356, 3.462e-05, 0.00048042, 4.577e-05, 0.00021396, -1.756e-05, -7.795e-05, -9.232e-05, 4.381e-05, 2.8e-05, 0.00018697, -8.946e-05, -1.026e-05, -1.904e-05, -9.646e-05, 1.705e-05, -4.322e-05, -0.00021543, 2.981e-05, -0.0001084, -0.00056547, -0.00027142, 0.00704865, 0.00017623, 2.985e-05, 5.613e-05, -0.00015804, -0.00011335, 0.00017209, -0.00011019, -0.00622203, 6.505e-05, -0.00020348, 0.00014373, 0.00022911, -0.00033229, 0.00017494, 0.00018048, -3.776e-05, -0.00042731, 0.00014299, 0.00017, 0.0003743, 0.0002663, -0.00011405, 9.259e-05, 0.00016606, -0.00017435, 0.00014981, 1.203e-05, -0.00036179, 8.601e-05, -0.00036648, -0.00013673, -5.773e-05, 2.312e-05, -4.414e-05, 0.00010349, 2.422e-05, 3.652e-05, -0.00029829, 0.00035905, 0.00053986, -0.00021608, 2.952e-05, 0.00020514, -3.873e-05, -7e-08, -1.52e-05, -0.00016317, 0.00040179, -1.027e-05, 0.00072108, -0.00014955, 0.00021194, -0.00422792, -0.00034202, 0.00033123, 0.00055138, -6.513e-05, -0.00339531, -0.00012932, -0.00042791, 0.00023094, 0.00022921, -0.00232299, -0.00164555, 0.00022439, -0.0028389, 0.00045055, 3.873e-05, -0.0001907, -0.00020383, 0.00037712, -0.00043215, -0.00040761, 0.00272162, 0.00217462, -0.00113104, -0.0001196, 3.28e-05, 1.838e-05, 5.496e-05, 0.00052666, 8.562e-05, -0.00059515, -0.00037269, -0.00022254, 0.00104014, -0.00021566, -5.57e-05, -3.728e-05, 0.00011911, 0.00013304, -0.00017095, 0.00032996, -8.023e-05, -0.00015962, 6.58e-05, -5.537e-05, 0.00024543, -2.739e-05, -0.00027726, -8.745e-05, -0.00012053, -7.073e-05, 0.00011675, -4.247e-05, -0.00022266, 7.464e-05, -8.697e-05, -4.929e-05, 6.799e-05, -0.00010739, -8.63e-06, -0.00025772, -3.655e-05, -9.643e-05, -0.00014904, -6.764e-05, -9.621e-05, 0.00011179, -9.11e-06, 0.00012257, -0.00017734, -0.00053088, 0.00010538, -0.00014414, 0.00029738, 0.00013853, 0.00030385, -0.00022346, 0.00037059, -0.00021545, -0.00028246, -0.00039925, 5.725e-05, -3.957e-05, 4.891e-05, -2.178e-05, -0.0003481, 7.007e-05, 0.00022158, 3.848e-05, -0.00024025, -1.147e-05, -0.00024372, 4.665e-05, 0.00012335, 0.012563, -0.00867689, -0.00156435, 9.867e-05, 0.00011056, 0.00019418, 0.000888, 0.00018418, -0.00047757, -3.76e-05, -0.00025261, 4.3e-06, 8.67e-06, 5.801e-05, 0.00013958, -0.00021135, -0.00016565, 0.00041933, 4.002e-05, -0.00037097, 0.00067311, -0.0001498, 0.00013964, -0.00015987, 0.00012445, -5.795e-05, -5.227e-05, -9.818e-05, -0.0003081, -0.00015734, 0.00012252, 7.638e-05, -0.00017057, 0.0001508, 7.103e-05, 0.00010356, 3.458e-05, -1.167e-05, -0.00049308, 4.594e-05, 7.43e-06, 0.00053357, -0.00128149, -1.904e-05, 0.00017716, -0.00062842, 0.0006291, -0.00041319, 7.434e-05, -0.0002432, 0.00011011, 0.00026575, -0.00104731, 0.00074403, -0.00044144, -8.774e-05, 0.00055889, 0.00095346, 0.0005313, -0.00019923, 7.718e-05, 0.00028749, 0.00030147, 5.059e-05, -0.00031986, -0.0004879, 0.0003311, -0.00053035, -0.00078227, -0.00038096, 0.00048677, 1.064e-05, 0.01088438, -0.00109948, -5.508e-05, -0.00042838, -0.000103, -0.00015186, -0.00010395, -0.00035911, -0.00013298, 0.00011737, -0.00049044, -0.00021308, 0.00041525, 2.125e-05, 0.00024965, 0.00057066, -1.78e-06, -9.875e-05, 0.00076465, -0.00017259, -2.001e-05, -0.00043272, 0.00024284, -5.464e-05, 8.78e-05, 6.197e-05, 0.0001495, -0.00024862, 0.00029037, 0.00016644, -0.00010979, -7.62e-06, -9.14e-06, 0.00012095, -5.922e-05, -0.00020392, -7.514e-05, 0.00012813, 5.617e-05, -6.88e-06, 2.367e-05, 0.00133966, -9.579e-05, -0.00035243, -0.00025177, 0.00058606, -0.00029953, -0.00064, -0.00027894, 0.00013136, 0.00020462, 0.0006076, -0.00051392, -0.00040294, 0.00066454, -0.00036813, -0.00084235, -0.00014909, -0.00085911, 7.394e-05, 0.00036237, 0.00085188, -0.00043268, 0.00030378, 0.00012027, -0.0002526, -0.0004124, 0.00096526, 4.222e-05, -5.604e-05, 0.00085375, 0.00568173, -3.895e-05, -1.56e-05, -0.0001456, -0.00065853, 2e-07, 0.00027913, -9.839e-05, 0.00028621, 0.00055005, 0.00025412, -0.00015707, 4.949e-05, -5.156e-05, -0.0002372, 9.402e-05, -0.00012906, -9.854e-05, -0.00043253, -0.00095599, -9.226e-05, -3.369e-05, -2.154e-05, -7.145e-05, 0.00010832, 8.075e-05, 0.00045473, -2.259e-05, -7.616e-05, -0.00012521, 0.00016138, -3.884e-05, -1.076e-05, 5.464e-05, 0.00013946, -4.615e-05, 0.00020454, 5.093e-05, 2.798e-05, 1.982e-05, -5.665e-05, -0.00010943, 0.00047571, 0.00012615, -3.519e-05, 0.00086629, -1.516e-05, 0.00045885, 5.547e-05, 2.745e-05, -8.04e-05, 1.376e-05, -0.00010761, 0.00025656, 5.568e-05, 9.803e-05, 0.00038453, -0.00093761, -0.00026631, 0.00026122, -0.000327, 6.742e-05, -0.00028493, 0.00012239, -0.00057911, 0.00041937, -0.00017181, 0.00042549, -0.00013875, -0.00075299, 0.00153482, 0.00064677, 0.00010815, 0.00031422, 1.95e-06, -0.00027166, -0.00062195, -2.309e-05, 0.00060003, 6.52e-06, -0.00040789, -2.898e-05, -8.016e-05, 9.63e-05, 0.00013047, 0.00027703, -0.00013177, -4.639e-05, -2.939e-05, 6.597e-05, 0.00022866, 6.688e-05, 0.00010787, -0.00015757, 8.43e-06, 1.276e-05, 6.799e-05, 5.11e-06, 7.47e-06, -8.675e-05, -1.53e-05, 9.26e-06, -2.936e-05, 4.282e-05, -1.896e-05, 6.392e-05, 3.862e-05, 5.772e-05, 0.00013086, 7.542e-05, 5.137e-05, -0.00108665, 7.74e-05, 0.00015103, -0.00027493, -0.00031369, -0.00054139, -0.00019563, -0.00027244, -0.00035326, -0.00055535, 0.00014879, 6.848e-05, -3.38e-06, -0.00028078, 6.837e-05, 2.026e-05, 0.00015586, -2.673e-05, -0.00050931, -0.00031957, 0.00019446, -0.00030655, 2.057e-05, 0.0004116, 0.00019766, -7.155e-05, 8.563e-05, -1.187e-05, 0.03725268, 6.583e-05, 0.0003302, -0.00038417, 0.00046108, 0.00012807, 2.882e-05, 0.00022706, -0.00054713, -0.00021043, -0.00019442, 2.596e-05, -0.00215466, -0.00086341, -0.00032705, -0.00149731, -0.00057909, -0.00050005, 0.00075516, 0.00024744, -0.00042714, 0.00011439, 0.00020787, 5.164e-05, 0.00013468, 0.00028928, -0.00025029, 7.1e-05, -0.00011649, 3.921e-05, -0.00013998, 0.00014429, 0.00021193, -0.00032803, -0.00017054, 0.00081876, 0.00013274, -0.00066786, -0.00028333, -2.92e-06, 0.00034942, -0.00050983, 0.00109507, -0.00052206, -0.00012565, 1.465e-05, -0.0001253, -0.00015663, 7.028e-05, 0.00161737, -0.00098685, -0.00198111, -0.00098499, 0.00199593, 0.00208243, 0.00614884, 0.00033277, -0.00150592, 0.00024127, 0.00026044, -0.0001238, -0.00077942, -0.00026055, 0.00058694, -0.01599457, -0.00148361, -0.04900256, -0.00154686, 0.00135064, 0.00010048, -2.119e-05, -4.696e-05, 0.00025733, 4.23e-06, 0.00026778, -5.868e-05, -4.472e-05, 8.01e-06, -4.131e-05, 6.867e-05, -0.00010999, -0.00012268, 0.00104651, 0.00028458, 2.52e-06, 3.645e-05, 0.0001405, 1.088e-05, -6.888e-05, 0.00014924, 5.698e-05, 4.88e-05, -8.15e-06, -9.913e-05, -2.89e-06, -1.676e-05, 8.45e-06, -3.096e-05, 2.02e-06, -7.036e-05, 4.5e-05, -1.759e-05, -0.00011212, 8.172e-05, -0.00010853, -0.00016206, -6.8e-05, -0.00028825, 0.00018424, -3.933e-05, -7.411e-05, -0.0003012, -2.365e-05, -0.00013436, -3.729e-05, -0.00024669, -0.00030873, 6.57e-06, 8.027e-05, -0.00011178, 4.559e-05, -0.000566, 0.00073051, 0.00013405, 4.408e-05, -0.00022767, -9.04e-06, -3.587e-05, 0.00025517, 0.00018156, 9.66e-06, -0.00014519, -5.479e-05, 0.00017268, -9.343e-05, 0.04420641, 0.00043433, 0.00018177, 0.0006077, 0.00029864, -0.00017568, 5.673e-05, 0.00046274, -0.0003455, -0.00127081, 0.00143757, -0.00098826, 0.00015373, -0.00024977, -0.00179426, 0.00026847, 0.00019919, 0.00049366, -7.12e-06, 4.032e-05, 8.79e-06, 0.00025536, -3.47e-05, -2.214e-05, 8.09e-05, -8.486e-05, 7.997e-05, 4.843e-05, 0.00042521, 3.57e-06, 6.95e-06, 0.00033668, -0.00048421, 0.00019001, -0.00016866, -1.392e-05, 0.00027525, 0.00016551, -0.00677273, 0.00112891, 0.00485692, -0.00085299, 0.0002448, -0.00272007, 0.00268982, 0.013841, -0.00051228, -0.00152996, 4.059e-05, 0.00189211, -0.00975621, 0.0008392, 0.00066785, 0.00538979, 0.00408073, -0.00956511, -0.00538433, -0.00275707, -0.03499203, -0.00115403, 0.00070593, 0.00020366, 0.00070876, 0.00295864, -0.00013087, 0.000557, 0.00717447, -0.00015796, -0.00031466, 5.868e-05, -0.000247, -0.00031529, -0.0002152, -1.894e-05, 9.137e-05, -2.235e-05, -0.00041508, 2.118e-05, 0.00049507, -0.00019615, 0.00012363, -3.402e-05, -0.00076242, 2.434e-05, -6.593e-05, 5.799e-05, -2.287e-05, -0.00013916, 5.577e-05, -0.00011645, -2.434e-05, 2.169e-05, -0.0001249, 6.498e-05, -7.349e-05, 0.00019439, -0.00016269, -1.529e-05, 7.01e-06, -8.28e-06, -7.755e-05, 0.00032643, -7.638e-05, 0.00027224, 0.00036879, -4.837e-05, 6.069e-05, 0.00014354, 0.00036548, -2.868e-05, 0.00027192, 0.00086967, -8.623e-05, -4.986e-05, -0.00013176, -0.00010667, 2.097e-05, -2.276e-05, -0.00023861, 0.00030158, 4.302e-05, 4.072e-05, -6.3e-07, -9.501e-05, -8.78e-06, -4.726e-05, 0.0002023, -0.00018637, -0.00029381, 0.00043743, -0.0003972, 0.02946352, 0.02785109, 0.00062602, 0.0002012, 4.92e-06, 4.12e-06, 4.467e-05, 0.00028357, -0.00029584, 0.00106711, 0.00113474, 0.00029162, -0.00010975, 0.00068077, 0.00034811, 0.00050565, -0.00029635, -0.00014948, 7.52e-06, 0.00013246, 3.321e-05, -0.00017093, 7.572e-05, -0.00018807, 0.00021739, 1.161e-05, -8.494e-05, 3.177e-05, -3.068e-05, 0.00033116, 0.00015721, -8.371e-05, 0.00020194, -0.00042869, -0.00035313, -0.00013798, -0.00138802, -0.00155061, 0.00037485, -0.00026976, -0.00092723, -0.00119976, -0.0012338, -0.00034403, -0.00062648, -0.00140746, -8.518e-05, -0.00071104, 0.00015755, 5.021e-05, 0.00079333, -0.00017322, -0.00146966, 1.82e-06, -0.00142928, 0.00962989, -0.00055891, 0.00264928, -0.00079528, 0.01783604, -0.00264708, 4.359e-05, -0.00109731, -0.00055736, 0.07513056, 0.00070624, -0.00055271, -0.00076106, -0.00072131, -0.00035638, 0.00074805, -0.00023203, -0.00049453, 0.00122258, 0.00029905, 0.00049004, 0.00045972, 0.00092969, 0.00065324, -7.552e-05, 0.00017386, 0.00027472, -0.00010969, -0.00019892, -0.00057912, -0.00043411, -0.00035404, 0.00012465, 0.00025607, 0.00019627, 0.00037182, -6.056e-05, -0.00141926, -0.00029372, 0.00038024, -0.00031008, 0.00034999, -8.07e-05, -0.00024371, -0.00073563, -0.00229374, 0.0023664, 0.00055177, -0.00146168, -0.00111866, -0.0020764, -0.00019517, -0.00154411, 0.00154889, 9.481e-05, -0.00117594, -0.00048781, 0.00091334, -0.0236266, 0.00221253, -0.00109759, -0.00219333, -0.00239314, -0.01719738, 0.00116631, 0.00697221, -0.00077147, -0.02256397, -0.01217882, 0.00087537, 0.00020455, -3.075e-05, 0.00516075, -3.774e-05, -0.0001639, -0.00083906, 0.00012454, 4.247e-05, 2.537e-05, -0.00011109, 0.00022832, -0.00056379, -0.00028996, 5.662e-05, 0.00014454, -0.00024839, 6.844e-05, -2.867e-05, 6.19e-05, -0.00010131, -0.00014057, 0.00032314, 0.00011582, -7.723e-05, 9.09e-06, -5.222e-05, -8.629e-05, -4.825e-05, -8.422e-05, 0.00016515, -8.997e-05, 0.00010249, 1.78e-05, -0.00028321, 0.00025426, 0.00016634, -0.00043865, 0.00051399, -0.00027991, 6.191e-05, -7.152e-05, 8.815e-05, 5.2e-06, 2.04e-05, -0.00010102, -0.00063238, 0.00017009, 0.00021456, 0.00038565, -0.0002251, 0.00045967, -0.00038376, 0.0001307, -0.00015139, 0.00034517, -0.00061213, 0.00054585, -0.00048522, 0.00025188, 0.00020022, -1.761e-05, 0.00034466, 0.00012619, -8.794e-05, 0.04822734, -0.0014206, 0.0087784, -0.00057955, -0.00078757, -6.308e-05, -0.0017091, 0.00144585, -4.585e-05, 0.00060243, -0.00064342, 0.00021692, 0.00060881, -3.429e-05, -0.00016704, -0.00046585, -2.805e-05, -0.00058127, -0.000105, -0.00057284, -0.00063275, 2.515e-05, -0.0007432, -0.00025943, -0.00068329, -0.00051786, -0.00029684, -0.0002081, -0.00030618, -0.00036677, -0.00217951, -0.00075627, -0.00033597, 0.00052711, 0.00063032, 0.00105349, 0.00049244, 0.00086673, 0.00052333, 0.00097521, -0.00014851, -0.00047637, 0.00020156, -1.581e-05, 4.139e-05, 0.00111187, 0.00048245, 0.00219656, -0.00111083, 0.00112549, 0.00094002, -0.00363265, 0.00025496, 0.00054873, -0.00068154, -0.0005208, -0.0003942, -0.00056126, 0.00051712, -0.0002453, -0.00015821, 0.01093014, -0.0004521, 6.28e-06, -0.00036887, 4.99e-05, 0.00043404, 0.00018968, 0.00144248, -0.00012551, -0.00019974, -0.00024847, -0.00220245, -6.907e-05, 0.00010054, -0.0002502, 0.00023478, 0.00047805, -0.00084894, -0.00021092, 3.593e-05, -5.425e-05, -2.89e-06, 7.194e-05, -3.34e-06, -6.345e-05, 2.937e-05, -0.0002079, 0.00021354, 0.00013619, 0.00056703, 0.00015796, 0.00034189, 0.0001895, -0.00091313, 8.47e-06, 0.0004573, 0.00069055, -0.00042565, 0.00025134, 0.00034327, 0.00032307, 0.00018007, 0.00011017, -0.0005648, -2.033e-05, 0.00039387, 0.00064292, -0.0009869, -0.00049906, -0.00028047, 4.891e-05, -0.00028311, -0.00030527, 0.00170859, -0.00039205, 0.00094066, 2.918e-05, 0.00091389, 0.00071923, 0.00029117, 0.04822143, -0.00034933, -0.00019102, -0.00024914, -0.00052986, -0.00065363, 0.00029642, 0.00028843, 9.774e-05, -2.954e-05, -0.00026237, -0.00020256, -9.993e-05, 1.168e-05, 6.583e-05, 8.025e-05, -6.98e-05, -0.00033312, -0.00025503, -0.00047043, 0.00015842, 0.00045166, -8.275e-05, -5.963e-05, -0.00031475, -0.00024814, -0.00018658, 0.000254, 4.1e-07, -0.00023013, 0.00029754, 0.00137439, 0.00062015, -0.00100716, -0.00048624, 0.00065495, 0.00077949, 0.00052838, 0.00039298, 0.00052749, 0.00057687, -0.000526, -0.00064924, -0.00077403, 0.00031418, 0.00096683, -0.00089474, 0.00078748, -0.00040669, -0.0008279, 0.000847, -0.00025753, 0.00073898, 0.00032675, -0.00024187, -0.0007296, 0.00067755, 0.0001567, 0.00104814, 0.00167777, 3.749e-05, -3.842e-05, 0.0001913, -0.00020462, 0.00018643, 3.364e-05, 2.052e-05, -7.935e-05, -0.00051776, -9.16e-05, -5.41e-05, 5.098e-05, 5.83e-06, 3.002e-05, -1.891e-05, 1.674e-05, -0.00010838, -4.563e-05, 0.00010973, 1.096e-05, 4.367e-05, -2.818e-05, -3.906e-05, -7.494e-05, 9.791e-05, -6.762e-05, -4.869e-05, 6.34e-06, 4.186e-05, -5.709e-05, -0.00014176, -0.00033359, 0.00025077, 0.00018721, -8.699e-05, 5.361e-05, -0.00031896, -0.00034675, -9.723e-05, 8.452e-05, -0.00015458, -0.00012849, -9.63e-06, 0.00019532, 0.00053745, -0.00024089, -0.00013652, -3.888e-05, -0.0002527, -0.000206, 0.00075953, 6.332e-05, 0.00057607, -9.743e-05, 0.00033449, 0.00035825, 0.00029141, 0.00578417, -0.00022976, 0.00039646, -0.00065066, -0.00025696, -3.101e-05, 0.00021762, 8.935e-05, 0.00010006, -0.00014792, -7.445e-05, 9.96e-06, -0.00015481, 5.233e-05, -0.00018412, 0.00018303, 8.717e-05, 1.5e-07, -0.0001419, -1.486e-05, -9.12e-05, -6.884e-05, -7.433e-05, 2.103e-05, -2.152e-05, -9.57e-06, 0.00033667, 0.00010904, 0.00011958, 0.00065981, -0.00019898, 0.00015663, 2.534e-05, 0.00018866, 0.00021676, -0.00029033, -0.00025162, -4.245e-05, 0.00025423, 3.96e-05, -0.00039237, -0.00020376, -2.58e-05, -0.00048138, 0.00075438, -0.0003251, -0.0002761, 0.00092744, -0.00024521, -0.00099821, 0.00042635, 0.00022067, 0.00020564, 0.00015771, 0.00025689, -0.0003965, 0.00042265, 0.03185258, -0.00015253, -0.0005271, 0.00064952, -0.00053302, 0.00153727, -0.00018295, 0.00015571, 0.00016046, -6.861e-05, 0.00055736, -0.00017044, 0.0002499, 0.00021496, 0.00029376, -0.00011945, -8.992e-05, 9.636e-05, -8.558e-05, 0.00040805, 6.08e-06, 0.00045055, 0.00011405, -0.00054982, 8.984e-05, 0.00090962, 0.0002845, -0.00024413, -0.00400092, -0.0002176, 0.00183024, 0.00010559, -0.01296903, -0.00231692, 0.00541444, 0.0005506, 0.00175869, -0.00043733, -0.00264537, 0.03192012, -0.01636017, -0.00229108, -0.00352382, -0.00448603, 0.00072629, 0.00074681, -1.612e-05, 0.00098866, 0.00084202, -0.00152789, 0.00066667, 0.00106045, 0.0029581, -0.00074729, 0.00185127, -0.00189907, 0.03997453, -0.00616314, -0.00166427, -0.00456984, 0.00015881, -1.484e-05, -0.01066535, 2.756e-05, 3.1e-06, -0.00070599, -0.00037092, 0.00014435, 0.00014766, -0.00015844, 0.00012155, -5.511e-05, -0.00026966, -8.585e-05, 0.00015865, -0.00037337, 0.00047771, 0.00020824, -0.00012391, 0.0002543, -0.00046207, 0.00033208, -0.00037313, 0.00232543, 0.00156104, 0.00099106, -0.00082838, 0.00105572, 0.00192977, -2.52e-05, 0.00131759, -0.01207554, 0.00181929, 0.00101396, -0.00075271, 0.00069231, -0.00160327, -9.631e-05, -0.00038493, 0.00176436, -9.989e-05, -0.00239716, 0.00136322, -0.00073194, -0.00069769, -0.00019438, 0.00216354, 0.00076158, -0.00705743, 0.00161717, 0.00018444, 0.07042478, 0.00224175, -0.00145698, -0.00015628, -0.00020093, 0.00346495, 0.00013992, 7.991e-05, 0.00040257, 0.000201, -3.7e-06, -4.966e-05, 3.938e-05, 0.00026286, 7.5e-07, 0.00017391, -8.653e-05, -0.00022395, 6.393e-05, -0.00064289, -0.00022592, 0.00030182, -0.0001727, -0.00054893, 0.00034847, 4.734e-05, 0.0006996, -0.00230416, -0.00053636, 0.00088308, -0.00051105, -0.00056412, -0.0008733, -0.00060983, 0.00217747, -0.00087966, -0.00102996, 0.00080773, -0.00218873, -0.04105603, 0.00053558, 0.0009957, -0.0027106, -0.00084243, -0.07371135, 0.0003613, -0.00176998, -0.00653615, -0.00400406, 0.00041293, -0.00105721, 0.00488997, 0.00128882, -0.00031297, 0.05792942, 0.00120272, 0.00242676, -0.01253671, 0.00074819, 0.00018451, -0.00010968, 0.00109522, -0.00023652, -0.00028969, -0.00022838, -0.00067796, 0.00027012, -0.00032398, 0.00031777, 0.00040961, 0.00044408, -0.00020832, 0.00023978, -0.00030701, 2.74e-06, 0.00050198, -0.00144344, -1.083e-05, 0.00013173, 0.00312009, 0.00250414, 4.045e-05, -0.00061318, -0.003179, 0.00264397, 0.00177979, 0.00200461, 0.00238977, 0.00085008, -0.00498003, 0.00526259, -0.00482901, -0.0025714, -0.0019658, -0.0057587, 0.00222625, 0.00128148, 0.00098854, 0.00094695, -0.00078342, 0.00260427, -0.00042663, 0.00130462, 0.00114266, -0.00058934, -0.00059141, -0.00153479, 0.03086452, -0.00122306, 0.00084147, 0.00408391, -7.095e-05, 0.00029282, -0.0001829, -3.804e-05, -0.0006168, 6.1e-07, 6.967e-05, -0.00023225, -6.656e-05, 0.00033359, -0.00032871, 7.738e-05, 2e-07, 0.000493, -0.00081995, 0.00056825, -0.00029252, -0.00045699, -0.00071637, 0.00032223, 0.00021235, 0.00029944, 0.00368533, -0.00091209, -0.000716, 3e-05, -0.00125909, -0.00072127, -0.00487643, 0.00213154, 0.00050179, -0.00090972, 0.00228489, -0.00239084, 0.00181046, 0.00056954, 0.00213787, 0.00149595, 0.00401818, -0.00016823, 0.00107307, -0.00120449, -0.00078486, -0.00099456, -0.00062681, -0.01234047, 0.00077209, -0.00087809, 0.01529585, -0.00165676, 0.00030789, 4.133e-05, -0.00022023, -0.00048886, -2.49e-06, -9.729e-05, -0.00010627, -0.00028393, 3.719e-05, 0.00017685, 7.727e-05, -7.269e-05, -2.727e-05, 0.0008052, 0.00029304, 0.00028737, -7.303e-05, 8.271e-05, -8.95e-05, 7.427e-05, 4.874e-05, -0.00102739, 0.00084175, 2.529e-05, 0.00012837, -0.00286987, -0.00025992, -0.00066925, 0.00025028, -0.00035544, 0.00019097, -0.00073032, 0.0031696, -0.00186148, -0.00033129, 0.00204554, -0.00173875, 0.00077934, 0.00034787, -0.00047479, 3.244e-05, 8.338e-05, -0.00015989, 0.00051083, -0.00018972, 0.00066483, 0.00081875, 0.00079825, -0.00013551, 0.01215491, 0.0001065, -3.135e-05, -9.124e-05, -0.00010789, -0.00015081, -0.00031318, 1.177e-05, 0.00029889, -0.00011119, 9.028e-05, -9.492e-05, -6.107e-05, 0.00014099, -0.00055952, 0.00039364, -0.00018657, 1.335e-05, 1.117e-05, -5.895e-05, 6.953e-05, 2.317e-05, 0.000251, 5.416e-05, -0.00042982, 0.00015342, -6.681e-05, 0.00025675, -0.00134818, 0.00044897, -3.72e-06, 0.00089801, 0.00198769, -0.00140297, 0.00087258, -0.00012028, 0.00094626, 0.00216702, -0.0006065, -0.000416, -0.00060753, -0.00068862, -0.00081762, -0.00116257, 0.00020577, -0.00075072, -0.00063311, -6.463e-05, -0.00069808, 0.00061681, 0.03241463, 0.00036183, -0.00041144, 0.0008407, -0.00022881, -0.00026286, -7.251e-05, -0.00014067, 0.00018591, -0.00012828, 0.0002174, 0.00013653, -0.00025037, -0.00022017, 2.866e-05, -0.0004048, -0.00035368, -0.00024375, -0.00164867, 0.0002159, 0.00044617, 0.00156974, -0.0001126, -0.00011381, -0.00040429, 0.00045393, 0.00073779, 0.00054846, -0.00030993, -0.00242807, 0.00102806, 0.00012241, 0.00060488, -0.0011564, -0.00022193, -0.00017499, 0.00093542, 4.678e-05, 7.952e-05, -0.00300063, 0.00023465, 0.0008128, 0.00045338, 0.00050247, 5.916e-05, -3.431e-05, -0.00073785, 0.00020677, 0.00023815, 0.00363603, -0.0014936, -9.631e-05, -0.0013268, -0.0005753, -0.00011112, -0.00011244, 9.15e-05, -0.00014808, -0.00012985, 1.082e-05, 1.745e-05, -3.279e-05, 0.00021969, -2.13e-05, -5.319e-05, -1.502e-05, 5.89e-06, 6.373e-05, -0.00013619, 0.00020637, 7.68e-06, 0.00011306, 0.00026864, 0.00023858, 9.951e-05, 0.00021524, -1.424e-05, -4.782e-05, 0.00020243, -9.571e-05, 0.00015863, -6.689e-05, 0.00017922, -0.0002471, -6.567e-05, 0.0002144, -3.972e-05, -5.287e-05, 5.734e-05, -4.905e-05, 0.00031348, 7.285e-05, -0.0001488, 0.0001442, -7.899e-05, 0.00039936, -0.00016434, 0.00423656, 0.00018382, 0.00037755, 8.191e-05, -5.148e-05, -0.00011227, -3.89e-06, -6.619e-05, 0.00018763, 2.035e-05, -2.182e-05, 0.0001883, -8.725e-05, -0.00016987, 0.0001232, -0.00035561, 8.6e-06, -4.66e-06, 0.00016151, 2.586e-05, -7.821e-05, -0.00010376, -3.533e-05, -8.523e-05, -7.696e-05, -8.547e-05, 9.379e-05, 2.766e-05, -6.09e-06, -7.05e-06, -0.00014607, 0.00058291, -0.00041669, -5.639e-05, -1.216e-05, 8.54e-06, 0.00041163, -0.00012907, -0.00082933, -4.626e-05, -0.00031442, -0.00010379, -0.00065611, -0.00044175, 3.134e-05, -3.029e-05, -0.00013517, 0.1685254, 0.00015655, -0.00014973, 0.00010422, -0.00083577, 7.318e-05, -0.00028379, -6.156e-05, -0.0003026, 0.00017439, -0.00050445, 0.00010007, 6.494e-05, 2.532e-05, -9.999e-05, 0.00014042, -0.0001128, 3.129e-05, -0.00022384, -0.00014573, -0.00020673, -0.00010842, -7.313e-05, -6.549e-05, 0.00077406, -0.00011091, 0.00152514, 0.00033832, -0.00033418, 0.00121917, -0.00053105, 9.62e-05, -0.00019864, 0.00100637, -9.598e-05, -0.00037122, -0.00022617, -0.00040492, 0.00021068, -0.00033443, 0.00037901, -0.0002465, -4.431e-05, -0.00089974, -0.00026349, -0.00018094, 0.00372071, 0.00014259, 0.00048845, 0.00014207, -0.00015753, -0.00020569, 4.913e-05, 1.244e-05, -5.144e-05, 1.55e-05, -3.638e-05, -1.381e-05, -0.00014381, 8.98e-06, 0.0001123, 5.058e-05, 0.00012886, -0.00021742, 2.62e-05, 1.064e-05, -0.00067565, 1.781e-05, -8.348e-05, -0.00027493, 4.601e-05, 0.00067007, -7.849e-05, 0.00035041, -0.00051644, 0.00049719, -1.971e-05, 0.00055094, 2.291e-05, 5.907e-05, 0.00023188, -0.0002248, 7.34e-05, -0.00025596, -9.448e-05, -8.94e-06, -0.00017024, 1.5e-07, 4.286e-05, -0.00010302, -0.00012098, 0.0027752, 0.00024913, 9.776e-05, 1.491e-05, -0.00025771, 2.288e-05, 2.117e-05, 4.538e-05, -0.00012311, -0.00022926, 5.245e-05, 5.948e-05, -2.458e-05, 0.00015173, 3.876e-05, 0.00017204, -0.00012136, -0.00031256, 7.765e-05, -0.00048506, 7.851e-05, -0.00019684, 1.19e-05, -0.00015847, 0.0004946, 6.57e-06, 0.00015578, -5.455e-05, 0.00027394, -2.823e-05, -0.00037672, -0.00021641, -9.881e-05, 0.00015711, 9.257e-05, -0.00015207, 0.00024404, 0.00071263, 0.00010461, 0.00039026, -0.00013509, -2.023e-05, 7.592e-05, 0.00022272, 0.0121894, -0.00010363, -0.00015442, -5.109e-05, -0.00013004, 8.713e-05, -0.00012964, 0.00034363, 0.00011501, 0.00027381, 1.331e-05, 6.848e-05, 0.00025547, 0.00015909, -0.00029314, -0.00017099, -0.00075523, 0.0003906, -3.39e-06, -4.995e-05, -0.00032787, 0.0001388, 0.00038822, 0.00011448, 0.00038595, 7.175e-05, 0.00046784, 3.059e-05, -0.00012562, 0.00044387, 9.723e-05, -0.00090166, 1.992e-05, -0.00044336, -5.219e-05, -0.00053693, -6.78e-06, 0.00014926, 0.00037092, 0.00017063, -0.00046459, -0.00018571, 0.00021757, 0.00638707, -0.00010002, -0.00021035, 3.378e-05, -0.00012561, 9.593e-05, -0.00012269, 7.694e-05, -5.062e-05, -9.357e-05, 1.058e-05, 0.00011366, 0.0003401, 5.62e-05, -0.00070101, -0.00011852, 6.857e-05, -8.623e-05, -0.00033226, -0.00036171, -9.018e-05, -0.00034415, -0.00018035, -0.00010343, -0.00014324, 0.00057306, -0.00015131, -0.00028109, 0.00108595, -0.00053079, -0.00027096, -8.501e-05, -0.00049406, 8.355e-05, -9.74e-05, 0.00067147, -0.0001408, 0.00046101, -0.00047483, 0.00043698, 0.00037345, 0.00032385, 0.00218732, 3.96e-05, -4.996e-05, -4.592e-05, -7.198e-05, 5.817e-05, -0.00014273, 0.0001086, 7.921e-05, -2.387e-05, -0.00014369, 9.942e-05, 7.12e-05, 0.00016147, -7.38e-05, -0.00022508, 4.346e-05, 0.00014046, 9.298e-05, -1.36e-06, 5.965e-05, -4.189e-05, -0.00012516, 8.751e-05, -0.00021524, 3.59e-05, 1.203e-05, -0.00034754, 0.00014116, -0.00020313, 4.385e-05, -0.00034774, 0.00013843, 1.64e-06, -0.00027053, 0.00041275, 0.00013115, 0.00025663, 0.00025078, -0.00010082, -0.00012309, 0.00151005, 8.507e-05, 0.00010229, 6.144e-05, 0.00014405, -6.715e-05, 4.91e-06, 0.00012117, 9.76e-05, -8.462e-05, -0.00014591, -3.01e-06, 9.13e-06, 4.626e-05, -0.00015479, 6.12e-06, -0.00023116, 8.162e-05, -0.0002164, -5.31e-06, -0.00014366, -0.00036517, 0.00012092, -0.00011468, -0.00016128, 0.00011621, -0.00024393, 0.0007282, -0.00018522, -0.00025296, 0.00013053, -5.839e-05, -0.00019808, -0.00016699, -0.00014559, 0.00018177, 0.00026994, -1.262e-05, 0.00024227, -0.00050961, 0.00243285, -8.959e-05, 5.926e-05, -0.00022088, 7.758e-05, 2.282e-05, -1.492e-05, 7.642e-05, 1.68e-05, -0.00017268, -7.619e-05, 3.557e-05, 5.66e-05, -7.698e-05, -6.379e-05, -0.0001144, 3.186e-05, 0.00015735, 0.00012995, -0.00050116, 9.681e-05, -0.00025739, 0.00039825, -0.00057188, 0.00011947, 7.795e-05, 0.00016397, 0.00010471, -0.00033546, -1.559e-05, 5.124e-05, -0.00015137, 0.0002455, 4.568e-05, -0.00014243, -9.209e-05, 9.736e-05, 7.937e-05, -7.779e-05, 0.0020973, -8.688e-05, -2.609e-05, -0.00027854, -0.00015268, -8.013e-05, -0.00015518, -2.425e-05, 7.65e-06, 0.0001049, 1.093e-05, 0.00010539, 4.433e-05, -9.09e-06, -0.00017482, 3.92e-05, -0.00010266, 0.00034199, 0.00026241, -9.86e-06, -5.694e-05, 4.142e-05, -0.00028746, 0.00010968, -0.00014218, -0.00031745, 0.00018234, -0.00017574, -0.00014137, -0.00012559, -0.00015998, 0.00011227, 6.683e-05, -0.00025505, 0.00022995, 0.00018056, 0.00022594, -0.00019254, 0.00294742, -0.0002032, 8.77e-05, 4.398e-05, -5.135e-05, -1.09e-05, 0.00023194, -5.67e-06, -7.568e-05, -8.702e-05, -5.955e-05, 0.00018534, 7.2e-06, -0.00033861, -6.409e-05, 0.00022882, 7.42e-06, -0.00023643, 2.15e-05, -0.00020434, 0.00080035, -7.294e-05, 0.00025277, -0.00042726, -0.00073854, -2.338e-05, 0.00023304, 0.00046924, 0.00019235, 6.557e-05, -0.00016581, 0.00011774, -0.00028301, -0.00027875, -0.00014579, -0.00026637, -9.513e-05, 0.01530939, 1.427e-05, 3.201e-05, 2.77e-06, 5.485e-05, 0.00041924, -6.773e-05, 0.00020526, -0.00030968, -0.00086922, 0.00024933, 3.006e-05, -0.00011458, -0.0005917, 0.00014694, 0.0005379, 0.00035694, -0.0004598, -0.00074328, 0.00016536, 0.00021253, 5.88e-05, -0.00010741, 3.707e-05, -0.00048348, 2.155e-05, 0.00026044, 0.00025861, 0.00044522, 0.00030389, 0.00011013, -0.00049327, -0.00037264, 2.845e-05, 7.071e-05, -2.343e-05, 0.00919323, 0.00180041, -0.00355187, -0.00024214, 0.00038388, -0.0001741, 0.00014165, -0.00074221, 0.00031576, -0.00018721, -0.00018983, -0.00018795, -0.00033883, 5.98e-05, 4.733e-05, -0.00118952, 9.34e-05, 0.00012436, 0.00043796, -0.00016626, -0.00073724, 0.0009695, -0.00012858, 0.00056238, 3.059e-05, 0.00017044, 7.004e-05, -0.00070079, -0.00125754, -0.00034871, 0.00109046, 0.00046013, -2.842e-05, 0.00108253, -6.682e-05, 0.0057883, -0.00239468, -0.00023933, -5.939e-05, 8.062e-05, 0.00021976, 0.00061686, -0.00054974, 3.41e-06, 0.00028579, 0.00033304, -0.00010329, -9.88e-06, 6.931e-05, 0.00017354, 0.00035443, 0.0001225, 9.086e-05, 0.0002667, -0.00017952, -4.351e-05, -0.00015706, -0.0002202, 0.00024441, -9.392e-05, -2.023e-05, -0.00068439, 0.00085174, 0.00030778, 0.00092146, -0.00046545, 0.00059495, 0.00083236, -0.00029708, 0.00582587, -0.00010185, -0.00011343, 0.00023061, -0.00012208, 0.00025888, -0.00013793, -0.00017481, -0.00016565, -0.00045136, 7.454e-05, -0.00038322, -5.903e-05, -0.00040763, 5.688e-05, -0.00036866, -0.00040368, -0.0003743, 0.00022773, -0.00028159, 0.00082132, -0.00035736, -0.00047881, 1.213e-05, -0.0001783, 0.00030201, -0.00059137, 0.0003369, -0.00040722, -7.23e-06, 0.00024876, -0.00125098, 7.173e-05, 0.00259522, -9.891e-05, 6.29e-06, -0.00024272, -0.00010723, -0.00017571, 5.526e-05, 1.579e-05, -0.00016953, -0.00018075, -3.087e-05, -0.00012998, 4.718e-05, -0.00024356, -7.228e-05, 0.00015784, -0.00032945, -0.00024319, 0.00033294, -3.8e-06, -0.00010327, -0.00028632, 0.0005032, 0.00045504, -5.821e-05, 0.0001536, 4.505e-05, 0.00051147, -0.00010839, 7.749e-05, -2.558e-05, -0.00033533, 0.03989263, -0.00147007, -9.044e-05, -9.864e-05, -0.00031374, -6.643e-05, 0.00049926, -0.00026217, -0.00014415, 0.0004935, -0.00035715, 0.00023766, -0.00016506, -0.00079914, 0.00161881, -0.0020071, -0.00046942, -0.00105359, 0.00014388, -0.00029172, -0.00133244, 0.00050402, 0.0008034, 6.67e-05, 0.00032187, 0.0004372, -0.00117924, 6.857e-05, -3.927e-05, 0.00150959, 0.00372391, 0.03674414, -0.00027225, 0.00037867, 9.978e-05, -0.00021213, -0.00116192, 6.83e-06, 0.00011804, 0.00076362, 0.00108313, -0.00034293, -0.00017701, -0.00048926, 0.00043226, 0.00088394, -0.00029028, -0.00091146, -0.00043197, 0.00066011, 0.00151561, -3.419e-05, 5.372e-05, -0.00053947, 0.00034761, -0.00085074, 0.0001129, -0.00041891, 0.00046979, 0.0010185, -0.00223625, 0.00540354, 0.0001984, -4.366e-05, -0.00038655, -4.617e-05, 0.00035144, -4.849e-05, 0.00015836, -5.061e-05, 0.00032717, -0.00028279, 4.423e-05, -0.00028368, -0.00021572, -1.901e-05, -0.00099078, 0.00039786, 7.103e-05, -0.0003575, 4.241e-05, -0.00038805, -0.00019804, 0.00040633, 0.00029794, 0.00064813, 0.00037512, 0.00023484, -0.00017377, 0.00061954, 0.0509188, -0.00924322, -0.00292366, 0.0016675, 0.0061953, 0.01965211, -0.00289924, 0.00677932, -0.00674288, 0.01846079, -0.00735198, -0.00206503, -0.00099703, 0.00107623, -0.00276665, 0.00617683, -0.00494508, 0.00076438, -0.00163489, -0.0006894, 0.00375438, 0.0007866, -0.00077285, -0.00159723, -0.001333, 0.00374444, -0.0034434, 0.00102377, 0.06762868, -0.01280525, -0.02136864, -0.00485334, 0.02950556, -3.946e-05, -0.00177851, -0.00130044, -0.0089173, 0.0186403, 0.00221116, -0.0007143, 0.00117039, 0.00031877, -0.00126763, 0.03548982, 0.00076085, 0.00051623, -0.00089452, 0.00010031, -0.00127314, 0.0003039, 0.00019383, 0.00084809, -0.00118461, 0.00128878, -1.95e-05, 0.02847715, 0.00382476, 0.00381256, -0.00541712, 0.00369865, 0.00719379, 0.00655872, 0.00081102, 0.00108437, 0.00146269, 0.00539797, 0.00070343, -0.00061698, -0.01795683, -0.00561454, 0.00389609, 0.00043878, 0.00284154, -0.01441982, 0.00011897, 0.00035645, -0.00340321, -0.00055985, -0.01691176, -0.00138371, 0.00064902, 0.02826888, 0.00024502, -0.00948752, -0.00049253, 0.0002709, 4.853e-05, 0.00282301, -0.00553104, 8.565e-05, 0.00077213, -0.00085168, -0.0008621, 0.00150408, -0.01524544, 0.00016223, -0.00051392, 0.00046633, 0.00118466, 0.00075928, -0.00033028, -0.00078544, -0.00011869, 0.00140676, 0.00021964, 0.00032264, 0.04225209, -0.00018855, 0.02461887, -0.00514642, -0.00567096, 0.00123656, 0.00073569, -0.01899634, -0.00372141, 0.00242242, -0.00340618, -0.01372395, 0.00114382, -0.01145009, 0.00073777, -0.00142309, 0.0030847, -0.00262811, -0.00012655, 0.00158067, -0.00031505, 0.00044616, -0.0016428, 0.00332028, 0.02858353, -0.001936, 0.00218274, -0.00377317, 0.00468243, 0.00838025, 0.00016463, -0.00104418, 0.0014, -0.00126152, 0.00275445, 0.00997577, 0.00059307, -0.00094188, -0.00075765, 0.00232334, 0.00016239, -0.0005279, -0.00080848, -0.00036222, 0.00145135, -0.00107523, 0.00076829, 0.03631466, -0.00259536, -0.00336655, -0.00333381, -0.00836887, 0.00957646, -0.00647762, 0.00217071, -0.00338974, -0.00606563, 0.00244617, 0.00116372, -3.133e-05, 0.0003298, -0.0009344, -0.00460606, 0.00064785, 0.00124231, 0.00038881, -0.00040155, -0.00198672, 0.00265356, 0.04973175, -0.00123789, 0.00561115, -0.00244754, 0.00131389, 0.00512185, 0.00168326, -0.0004772, 0.00184208, 0.00293281, 0.00430603, -0.00498897, 0.00077789, -0.03270296, -0.00282615, 0.00064705, -0.00093563, 0.00073089, 0.00306413, -0.00113138, 3.07e-05, 0.07283446, -0.00357017, 0.00096694, 0.00204841, 0.00020706, -0.00059499, -0.00223272, -0.00154136, 0.00236276, 0.00133114, 0.00629597, 0.00285877, 0.00368781, 0.00257758, 0.00026796, -0.00118896, -0.00015703, -0.00971476, -0.00183003, 0.00260282, 0.04139116, -0.00105581, -0.00169715, 0.00245393, 0.00099224, -0.00146497, -0.00619782, -0.00788903, 0.00166241, -0.00017772, 0.00261431, -0.00376888, 0.00119821, 0.00045743, -0.00573242, -0.00083012, -0.00677308, -0.0037612, 0.00067404, 0.03916579, -0.01044868, -0.00701737, 0.00017846, -0.00128743, -0.01343036, 0.00438933, -0.01101242, 0.00123818, -0.00069482, 0.00349608, 0.00129801, -0.00039867, 0.00056444, 0.00049463, -0.00066347, 0.00212006, -0.00136496, 0.0578352, -0.01260649, -0.00294079, -0.00325704, 0.00124345, 0.00109257, 0.00579783, -0.00099395, 0.00250453, -0.0013055, -0.00292559, 0.00055288, 0.0007348, 0.00276564, -0.00043315, 0.00092526, -0.00144677, 0.10905145, 0.00063036, 0.00182721, -0.0143142, 0.00312601, 0.07401862, 0.00697224, 0.0011398, -0.00927928, -0.00157865, 0.00016809, 1.343e-05, -0.00022972, -0.00073932, 0.00095299, -0.00096082, 0.13339337, 0.00052631, 0.00074606, 0.0010946, 0.00013017, -0.00749515, -0.00353439, -0.00053533, -0.02284379, -0.01260263, -0.00025004, -4.953e-05, -0.00151201, -0.00325694, -0.00218261, 0.07572313, 0.0050844, -0.00029952, 0.00210189, -0.00194118, -0.0063814, -0.00093351, -0.00871333, 0.00038581, 0.00238351, -0.00798338, -1.44e-06, 7.73e-05, -0.00122012, 0.08547425, -0.01039483, -0.00787474, -0.00110682, -0.00046453, -0.00308026, -0.00020139, 0.00022677, -0.00562749, -0.00392666, 0.00077996, -0.00571252, 0.00237748, 0.04643849, 0.00221656, 0.00207102, -0.00023542, -0.00906097, -0.00159053, 0.00081746, -0.00126049, 0.00047385, -0.00962102, 2.949e-05, -0.00031672, 0.07840536, 0.00160242, 0.00666443, -0.00618792, -0.00140419, 0.0001591, -0.00030031, 0.00038484, -0.00090436, 0.00105849, -0.00196625, 0.21560705, 0.00487522, 0.01302918, 0.00807107, 0.00034186, 0.00015818, 0.00071761, -0.00797017, -0.00102489, 0.00107002, 0.13197792, -0.00623326, 0.0044943, 0.00016797, -0.01142865, -0.00259006, 1.688e-05, -0.00050238, -0.00226995, 0.08132113, 0.00243755, -0.00092323, 0.00056406, -0.00042971, -0.00863116, 0.00085555, 4.891e-05, 0.23865585, -0.00222918, -0.00098331, -0.00497551, -0.00113747, 0.00014628, 0.0030232, 0.07779663, -0.0009671, 0.00119964, -0.00117265, -0.00010193, -0.00391256, 0.07851769, 0.00954831, -0.00047453, -0.00285118, 0.00042919, 0.0432485, 0.00102065, 0.00685042, -0.00024596, 0.05634952, 0.00184952, -0.00122617, 0.09452288, -0.00149289, 0.12204611];

  function validateAnimal(a) {
    const e = [];
    if (!a || !String(a.name || '').trim()) e.push('Name is required.');
    if (!['dog', 'cat', 'other'].includes(a.species)) e.push('Pick a species.');
    if (!(a.ageMonths >= 0 && a.ageMonths <= 360)) e.push('Age must be 0–360 months.');
    if (!(a.daysWaiting >= 0 && a.daysWaiting <= 3650)) e.push('Days waiting must be 0–3650.');
    if (!(a.monthlyCost > 0 && a.monthlyCost <= 100000)) e.push('Monthly care cost must be RM1–RM100,000.');
    if (!(a.photoQuality >= 0 && a.photoQuality <= 10)) e.push('Photo quality must be 0–10.');
    if (![0, 1, 2, 3].includes(Number(a.medical))) e.push('Medical need must be 0–3.');
    return e;
  }

  /* Fixed transforms, identical to model/train.py transform(). Optional
     shelter-side fields default exactly as the JSON web_input_map says. */
  const numOr = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  function features(a) {
    const age = clamp(numOr(a.ageMonths, 12), 0, 360), wait = clamp(numOr(a.daysWaiting, 30), 0, 3650);
    const storyChars = clamp(a.storyChars != null ? numOr(a.storyChars, 0)
      : String(a.story || '').trim().length, 0, 100000);
    return {
      age_log: Math.log1p(age) / Math.log1p(240),
      young: age <= 6 ? 1 : age <= 12 ? 0.55 : 0,
      senior: age >= 96 ? 1 : age >= 72 ? 0.5 : 0,
      wait_log: Math.log1p(wait) / Math.log1p(730),
      photo_quality_n: clamp(numOr(a.photoQuality, 5), 0, 10) / 10,
      photo_count_n: clamp(a.photoCount != null ? numOr(a.photoCount, 3) : 3, 0, 8) / 8,
      story_n: Math.min(storyChars, 600) / 600,
      medical_n: clamp(numOr(a.medical, 0), 0, 3) / 3,
      cost_log: clamp(Math.log(clamp(numOr(a.monthlyCost, 150), 1, 100000) / 150) / Math.log(10), -1, 1),
      breed_popularity: clamp(a.breedPopularity != null ? numOr(a.breedPopularity, 0.5) : 0.5, 0, 1),
      shelter_pressure: clamp(a.shelterPressure != null ? numOr(a.shelterPressure, 0.5) : 0.5, 0, 1),
      sterilized: a.sterilized ? 1 : 0, vaccinated: a.vaccinated ? 1 : 0,
      special_needs: a.specialNeeds ? 1 : 0, mixed_breed: a.mixedBreed ? 1 : 0,
      species_cat: a.species === 'cat' ? 1 : 0,
      species_other: a.species === 'other' ? 1 : 0,
      size_medium: a.size === 'medium' ? 1 : 0,
      size_large: a.size === 'large' ? 1 : 0,
      ...v2Features(a),
    };
  }
  const KW = ['vaccinat','deworm','steril','neuter','spay','urgent','free','rescu','adopt','loving','playful','friendly','shy','toilet','litter','trained','healthy','sick','injured','abandon'];
  function v2Features(a) {
    const story = String(a.story || '');
    const dl = story.toLowerCase();
    const age = clamp(numOr(a.ageMonths, 12), 0, 360);
    const ageLog = Math.log1p(age) / Math.log1p(240);
    const young = age <= 6 ? 1 : age <= 12 ? 0.55 : 0;
    const photoN = clamp(a.photoCount != null ? numOr(a.photoCount, 3) : 3, 0, 8) / 8;
    const storyN = Math.min(clamp(a.storyChars != null ? numOr(a.storyChars, 0)
      : story.trim().length, 0, 100000), 600) / 600;
    const opt = (v, key) => v == null || v === '' ? V2_MEANS[key] : v;
    const gender = a.gender || '';
    const breedEntry = a.breed ? BREED_TE[String(a.breed).trim()] : null;
    const f = {
      // sisir37: stated "unknown" is a real starter category (dummy=1,
      // base=0), distinct from not-stated (train mean). Form tri-state
      // health + unknown gender/fur close the app-path AUC gap.
      gender_female: opt(gender ? (gender === 'female' ? 1 : 0) : null, 'gender_female'),
      gender_mixed: opt(gender ? (gender === 'mixed' ? 1 : 0) : null, 'gender_mixed'),
      dewormed: a.dewormedUnknown ? 0 : opt(a.dewormed == null ? null : (a.dewormed ? 1 : 0), 'dewormed'),
      dewormed_unknown: a.dewormedUnknown ? 1 : opt(a.dewormed == null ? null : 0, 'dewormed_unknown'),
      vacc_unknown: a.vaccinatedUnknown ? 1 : opt(a.vaccinated == null ? null : 0, 'vacc_unknown'),
      steril_unknown: a.sterilizedUnknown ? 1 : opt(a.sterilized == null ? null : 0, 'steril_unknown'),
      fur_medium: opt(a.furLength ? (a.furLength === 'medium' ? 1 : 0) : null, 'fur_medium'),
      fur_long: opt(a.furLength ? (a.furLength === 'long' ? 1 : 0) : null, 'fur_long'),
      size_small: a.size === 'small' ? 1 : 0,
      qty_log: opt(a.quantity == null ? null
        : Math.log1p(clamp(numOr(a.quantity, 1), 1, 20)) / Math.log1p(10), 'qty_log'),
      has_video: opt(a.hasVideo == null ? null : (a.hasVideo ? 1 : 0), 'has_video'),
      fee_free: opt(a.adoptionFee == null ? null : (Number(a.adoptionFee) === 0 ? 1 : 0), 'fee_free'),
      fee_log: opt(a.adoptionFee == null ? null
        : Math.log1p(clamp(numOr(a.adoptionFee, 0), 0, 100000)) / Math.log1p(1000), 'fee_log'),
      name_present: ['', 'no name yet', 'no name'].includes(String(a.name || '').trim().toLowerCase()) ? 0 : 1,
      // storyWords override (sisir36): lever patch sets the train-median
      // word count for a ~300-char story, so chars/words stay consistent
      story_words_log: Math.log1p(a.storyWords != null ? clamp(numOr(a.storyWords, 0), 0, 100000)
        : (story.trim() ? story.trim().split(/\s+/).length : 0)) / Math.log1p(300),
      story_exclaim: Math.min((story.match(/!/g) || []).length, 5) / 5,
      story_caps: story.length ? (story.match(/[A-Z]/g) || []).length / story.length : 0,
      story_has_digit: /\d/.test(story) ? 1 : 0,
      color_count: opt(a.colorCount == null ? null : clamp(numOr(a.colorCount, 2), 0, 3) / 3, 'color_count'),
      age_sq: ageLog ** 2,
      photo_sq: photoN ** 2,
      no_photo: a.photoCount != null && Number(a.photoCount) === 0 ? 1 : 0,
      cat_x_age: (a.species === 'cat' ? 1 : 0) * ageLog,
      young_x_photo: young * photoN,
      steril_x_young: (a.sterilized ? 1 : 0) * young,
      cat_x_steril: (a.species === 'cat' ? 1 : 0) * (a.sterilized ? 1 : 0),
      story_x_photo: storyN * photoN,
      breed_te: breedEntry ? breedEntry[0] : TE_PRIOR,
      state_te: a.state && STATE_TE[a.state] != null ? STATE_TE[a.state] : TE_PRIOR,
      breed_freq: breedEntry && breedEntry[2] != null ? breedEntry[2] : V2_MEANS.breed_freq,
      state_freq: a.state && STATE_FREQ[a.state] != null ? STATE_FREQ[a.state] : V2_MEANS.state_freq,
    };
    for (const k of KW) f['kw_' + k] = dl.includes(k) ? 1 : 0;
    return f;
  }

  const LABELS = {
    photo_quality_n: 'Photo quality', photo_count_n: 'Photo count',
    story_n: 'Story people can retell', young: 'Young animal appeal',
    senior: 'Senior (converts slower)', wait_log: 'Days waiting',
    medical_n: 'Medical need', special_needs: 'Special needs',
    age_log: 'Age', cost_log: 'Monthly care cost', size_large: 'Large size',
    size_medium: 'Medium size', species_cat: 'Cat', species_other: 'Other species',
    breed_popularity: 'Breed popularity', shelter_pressure: 'Shelter pressure',
    sterilized: 'Sterilized (starter association, confounded — not advice)', vaccinated: 'Vaccinated (starter association, confounded)', mixed_breed: 'Mixed breed',
    breed_te: 'Breed (starter adoption rate)', state_te: 'State (starter adoption rate)',
    breed_freq: 'Common breed (more competing listings)', state_freq: 'State listing volume (market size)',
    fur_long: 'Long fur', fur_medium: 'Medium fur', gender_female: 'Female', gender_mixed: 'Mixed-gender litter',
    qty_log: 'Litter size', no_photo: 'No photo yet', fee_free: 'No adoption fee', fee_log: 'Adoption fee',
    name_present: 'Has a name', dewormed: 'Dewormed', has_video: 'Has a video',
  };

  // priorScale (sisir37 sensitivity): scales ONLY the photo-quality
  // prior (conversion + urgency). 1 = shipped, 0 = prior deleted.
  function prob(a, target, priorScale = 1) {
    const x = features(a);
    if (target === 'conversion') {
      const pat = convPattern(a);
      const m = pat === 'full' ? CONV2 : CONV_PATTERN[pat];
      let z = m.intercept;
      for (const k in m.w) z += m.w[k] * x[k];
      if (m.inter) for (const [ia, ib, iw] of m.inter) z += iw * x[ia] * x[ib]; // sisir39 v0.8
      for (const k in PRIOR)
        z += (k === 'photo_quality_n' ? PRIOR[k] * priorScale : PRIOR[k])
          * (x[k] - PRIOR_NEUTRAL[k]);
      if (clamp(numOr(a.medical, 0), 0, 3) >= 1) {
        const mp = MED_PLATT[pat];
        return sigmoid(mp.a + mp.b * z);
      }
      return sigmoid(m.plattA + m.plattB * z);
    }
    const c = COEF[target];
    let z = c.intercept;
    for (const k in c.w)
      z += (k === 'photo_quality_n' ? c.w[k] * priorScale : c.w[k]) * x[k];
    return sigmoid(z);
  }

  /* Conversion = P(a visitor who sees the card starts a sponsorship).
     Urgency    = how badly this animal needs funding now, independent of
                  marketability. Rank blends both for a single animal;
                  the BOARD uses the quota policy in rankBoard (a single
                  blend has a cliff: at 0.55 weight the synthetic top-10%
                  is 71% urgent but only 28% convert; quota keeps both). */
  function scoreAnimal(a, priorScale = 1) {
    const x = features(a);
    const pConv = prob(a, 'conversion', priorScale),
      pUrg = prob(a, 'urgency', priorScale);
    const conversion = Math.round(pConv * 100);
    const urgency = Math.round(pUrg * 100);
    const rank = Math.round(clamp(conversion * 0.55 + urgency * 0.45, 0, 100));
    const patW = convPattern(a) === 'full' ? CONV2.w : CONV_PATTERN[convPattern(a)].w;
    const convW = { ...patW, ...PRIOR };
    // Contributions centred at the starter train mean (priors at their
    // neutral), so a blank/average field reads 0, not a huge raw term
    // (ordinal coef scale is ~5x the old binary one; sisir29).
    const centre = k => V2_MEANS[k] != null ? V2_MEANS[k]
      : (PRIOR_NEUTRAL[k] != null ? PRIOR_NEUTRAL[k] : 0);
    const patM = convPattern(a) === 'full' ? CONV2 : CONV_PATTERN[convPattern(a)];
    const interFactors = (patM.inter || []).map(([ia, ib, iw, imean]) => ({
        key: ia + '__x__' + ib,
        label: (LABELS[ia] || ia.replace(/_/g, ' ')) + ' × ' + (LABELS[ib] || ib.replace(/_/g, ' ')),
        value: +(x[ia] * x[ib]).toFixed(4), weight: iw,
        contribution: +((x[ia] * x[ib] - imean) * iw).toFixed(3) }));
    const factors = Object.keys(convW)
      .map(k => ({ key: k, label: LABELS[k] || (k.startsWith('kw_') ? 'Story mentions “' + k.slice(3) + '…”' : k.replace(/_/g, ' ')), value: x[k],
        weight: convW[k],
        contribution: +((x[k] - centre(k)) * convW[k]).toFixed(3) }))
      .concat(interFactors)
      .filter(f => Math.abs(f.contribution) >= 0.02)
      .sort((m, n) => Math.abs(n.contribution) - Math.abs(m.contribution))
      .slice(0, 7);
    const tips = levers(a).slice(0, 3).map(l => l.text);
    if (!tips.length) tips.push('Profile is strong. Share the card while the story is fresh.');
    return { conversion, urgency, rank, pConv, pUrg, factors, tips, convPattern: convPattern(a), reliability: reliability(a) };
  }


  /* ---- Supply counterfactual v0.7.2 (sisir34) ----
     Panel DO-FIRST (sol+Nousai): the matched supply evidence lived
     only in writeup/meta. Now computed live for THIS animal: same
     profile, same breed/state adoption rates (breed_te/state_te
     held fixed), only listing-supply frequency moved - breed_freq
     rare 0.10 vs common 0.90 (starter matched listings delta
     -0.112..-0.129, work/sisir33 evidence_ci.py), state_freq small
     market 0.12 vs large 0.94. Exact: conversion is linear in z
     before Platt/medical-Platt, so a frequency move is a z-shift
     w*dfreq and a logit shift plattB*w*dfreq. Bare pattern has no
     supply terms -> null (stated, not invented). This is context,
     never advice to relabel a breed: the product response is a
     stronger card + board rotation/quota for common breeds. */
  function supplyCounterfactual(a) {
    const pat = convPattern(a);
    if (pat === 'bare') return null;
    const m = pat === 'full' ? CONV2 : CONV_PATTERN[pat];
    const x = features(a);
    const base = prob(a, 'conversion');
    const logit = Math.log(base / (1 - base));
    const slope = clamp(numOr(a.medical, 0), 0, 3) >= 1
      ? MED_PLATT[pat].b : m.plattB;
    const shifted = dz => sigmoid(logit + slope * dz);
    // sisir39: effective slope incl. interaction terms touching the freq
    const effSlope = fk => m.w[fk] + (m.inter || []).reduce((acc, [ia, ib, iw]) =>
      acc + (ia === fk ? iw * x[ib] : ib === fk ? iw * x[ia] : 0), 0);
    const pRare = shifted(effSlope('breed_freq') * (0.10 - x.breed_freq));
    const pCommon = shifted(effSlope('breed_freq') * (0.90 - x.breed_freq));
    const pSmall = shifted(effSlope('state_freq') * (0.12 - x.state_freq));
    const pLarge = shifted(effSlope('state_freq') * (0.94 - x.state_freq));
    const pts = p => Math.round(p * 100);
    return { pattern: pat, pBase: base, breedFreq: x.breed_freq,
      stateFreq: x.state_freq, pRare, pCommon, pSmallMarket: pSmall,
      pLargeMarket: pLarge,
      deltaCommonMinusRare: +(pCommon - pRare).toFixed(4),
      deltaLargeMinusSmallMarket: +(pLarge - pSmall).toFixed(4),
      text: `Same animal, same profile, same breed/state adoption rates - only competing supply changes. If this breed were rare (few competing listings) the model reads conversion ${pts(pRare)}; as a common breed (many competing listings) it reads ${pts(pCommon)} - a ${Math.abs(pts(pCommon) - pts(pRare))}-point supply gap for this profile (v0.8 interaction model: the gap varies by profile - median -9.5 points across 2,250 held-out listings, 5th-95th percentile -32 to +1; starter matched listings averaged -11 to -13). That gap is not this animal's fault and never a reason to relabel its breed: it is why common-breed cards need the stronger photo/story and why the board rotates and reserves urgent slots instead of ranking by conversion alone. Market size works the other way: same animal in a small state market reads ${pts(pSmall)}, in the largest ${pts(pLarge)}.` };
  }

  /* Counterfactual levers: exact model delta for each fix a shelter can
     actually do today, ranked by conversion points gained. This is the
     product loop — not generic advice, a priced to-do list. */
  function leverTries(a) {
    const storyLen = String(a.story || '').trim().length;
    const tries = [];
    if (Number(a.photoQuality) < 9) tries.push({
      id: 'photo', label: 'Retake photo at eye level in daylight (→9/10)',
      patch: { photoQuality: 9 } });
    if ((a.photoCount != null ? Number(a.photoCount) : 3) < 6) tries.push({
      id: 'photos', label: 'Add photos until there are 6 (face, play, rest, scale)',
      patch: { photoCount: 6 } });
    if (storyLen < 300) tries.push({
      id: 'story', label: 'Extend the story to ~300 characters (habit + favourite spot + what money pays for)',
      // 56 = train median words in 270-330-char stories (n=939, sisir36);
      // chars-only patch overstated this lever by ~57% on held-out rows
      patch: { storyChars: 300, storyWords: 56 } });
    if (!a.vaccinated) tries.push({
      id: 'vaccinated', label: 'Mark vaccinated status on the profile (if true)',
      patch: { vaccinated: 1 } });
    if (!a.sterilized) tries.push({
      id: 'sterilized', label: 'Mark sterilized status on the profile (if true)',
      patch: { sterilized: 1 } });
    return tries;
  }
  function levers(a) {
    const base = prob(a, 'conversion');
    return leverTries(a).map(t => {
      const p = prob({ ...a, ...t.patch }, 'conversion');
      const deltaPts = +((p - base) * 100).toFixed(1);
      return { id: t.id, label: t.label, deltaPts,
        // expected extra sponsorship starts per 1,000 card views
        extraPer1000Views: Math.round((p - base) * 1000),
        text: `${t.label} — model: +${deltaPts} conversion points (≈${Math.round((p - base) * 1000)} extra sponsorship starts per 1,000 card views).` };
    }).filter(l => l.deltaPts > 0).sort((m, n) => n.deltaPts - m.deltaPts);
  }

  /* Lever bundle v0.7.3 (sisir35): shelters see individual lever
     deltas and naturally ADD them - but conversion is logistic, so
     the sum overclaims (saturation). Bundle applies every fixable
     patch at once and re-scores exactly; the gap between naive sum
     and exact bundle is shown, so the to-do list never promises
     more than the model actually gives. Only shelter-fixable fields
     are patched - never breed/state/medical/age. */
  /* Sisir36 held-out audit (frozen test n=2,250 real starter rows,
     support on train n=10,494; work/sisir36-20261216/audit_bundle.*):
     bundle on 100% of rows, mean exact +5.83pts = supported +1.71 + prior-photo +4.12
     (synthetic grid said
     +8.57 - retired), 0 violations, gap positive 46.5%. Photo-quality
     lever in 100% of bundles but starter has NO photo-quality field:
     that share is prior-based, so the bundle is decomposed into
     starter-supported fields (photo count/story/health marks) applied
     first + prior photo-quality increment last; the two sum exactly.
     Vaccinated/sterilized marks entered 0 of 2,250 bundles (model
     reads them negative, confounded) - flagged, never prescribed,
     and never advice against care. Patched photos>=6 + story>=300
     state is 10.4% of train listings (all-four incl. health marks
     2.1%, young animals 0.7-0.9%): combined profile is uncommon,
     stated. Observed complete listings adopted LESS often (45.7% vs
     50.8%, confounded) - bundle gain is a model counterfactual, not
     a measured causal lift. App-path held-out AUC 0.6923 through the
     form mapping vs 0.6945 python full-profile (unknown-status
     fields sit at train means in the form). */
  function leverBundle(a) {
    const base = prob(a, 'conversion');
    // Only individually-positive levers enter the bundle (a patch the
    // model reads negative for this pattern is never prescribed).
    const offered = leverTries(a);
    const tries = offered.filter(t =>
      prob({ ...a, ...t.patch }, 'conversion') > base);
    const healthExcluded = offered
      .filter(t => ['vaccinated', 'sterilized'].includes(t.id) &&
        !tries.some(u => u.id === t.id)).map(t => t.id);
    if (!tries.length) return { count: 0, base, pBundle: base,
      recommendation: 'complete',
      exactDeltaPts: 0, naiveSumPts: 0, saturationGapPts: 0,
      supportedPts: 0, priorPhotoPts: 0,
      sensitivity: { zeroPriorPts: 0, halfPriorPts: 0, fullPriorPts: 0 },
      support: { photoPrior: false, healthExcluded, rareCombo: false },
      text: 'No fixable listing gaps left: photo, photo count, story and health-status fields are already complete. Share the card while the story is fresh.' };
    const patched = { ...a };
    for (const t of tries) Object.assign(patched, t.patch);
    const pBundle = prob(patched, 'conversion');
    const exactDeltaPts = +((pBundle - base) * 100).toFixed(1);
    const naiveSumPts = +tries.reduce((sum, t) =>
      sum + (prob({ ...a, ...t.patch }, 'conversion') - base) * 100, 0).toFixed(1);
    const saturationGapPts = +(naiveSumPts - exactDeltaPts).toFixed(1);
    // decomposition: starter-supported patches first, prior photo last
    const supPatched = { ...a };
    for (const t of tries) if (t.id !== 'photo') Object.assign(supPatched, t.patch);
    const pSupported = prob(supPatched, 'conversion');
    const supportedPts = +((pSupported - base) * 100).toFixed(1);
    const priorPhotoPts = +(exactDeltaPts - supportedPts).toFixed(1);
    // sisir37 zero/half-prior sensitivity: same fixable patches,
    // photo-quality prior scaled 0 / 0.5 / 1 (base rescaled too, so
    // an animal already at 9/10 is not credited for the prior).
    const gainAt = scale => {
      const b0 = prob(a, 'conversion', scale);
      const t0 = offered.filter(t =>
        prob({ ...a, ...t.patch }, 'conversion', scale) > b0);
      const p0 = { ...a };
      for (const t of t0) Object.assign(p0, t.patch);
      return +((prob(p0, 'conversion', scale) - b0) * 100).toFixed(1);
    };
    const sensitivity = { zeroPriorPts: gainAt(0),
      halfPriorPts: gainAt(0.5), fullPriorPts: exactDeltaPts };
    const ids = tries.map(t => t.id);
    const support = { photoPrior: ids.includes('photo'), healthExcluded,
      rareCombo: ids.includes('photos') && ids.includes('story') };
    let supportText = ` Support check: +${supportedPts} of the +${exactDeltaPts} points come from fields measured in the starter data`;
    supportText += support.photoPrior
      ? `; +${priorPhotoPts} come from photo quality, a documented prior - the starter data has no photo-quality field, so that part is an assumption, not a measurement.`
      : '.';
    if (support.rareCombo)
      supportText += ' The combined profile (6+ photos and a 300+ character story) is uncommon in the starter listings (10.4% of train), so read the total as a model counterfactual, not a measured lift.';
    if (healthExcluded.length)
      supportText += ` Health-status marks (${healthExcluded.join(', ')}) are deliberately not in this bundle: the starter association reads negative (confounded by which animals get listed), which is never advice against vaccination or sterilization - mark them truthfully and let urgency surface the animal.`;
    // sisir40 zero-prior gate (panel DO-FIRST sisir39): bundle is only
    // RECOMMENDED when it still gains with the photo-quality prior set
    // to zero; otherwise the gain rests entirely on an assumption the
    // starter data cannot measure, and the panel must say so first.
    // sisir45 guardrail arm E (post-hoc vs sisir44 rejection, stricter
    // predeclared bar, both splits passed): marginal 6+-photo bundles
    // are do-not-plan UNLESS medical/senior, who are exempt so their
    // recommendation share cannot fall (0pp by construction).
    const guardrailSuppressed = sensitivity.zeroPriorPts > 0
      && sensitivity.zeroPriorPts <= 0.5 && Number(a.photoCount) >= 6
      && Number(a.medical) < 1 && Number(a.ageMonths) < 60;
    const recommendation = guardrailSuppressed
      ? 'marginal-6photo-do-not-plan'
      : sensitivity.zeroPriorPts > 0
        ? 'recommend-measured' : 'prior-only-do-not-plan';
    const gateText = (guardrailSuppressed
      ? `This bundle is marginal and this listing already has 6+ photos: measured gain +${sensitivity.zeroPriorPts} points is at most half a point, so do not plan effort on it - at a 0.5-point effort cost the net is not positive. Medical and senior animals are exempt from this suppression (their recommendation share is protected); for this animal, only act if the effort is near-free. `
      : recommendation === 'recommend-measured'
      ? `This bundle passes the zero-prior gate: it still gains +${sensitivity.zeroPriorPts} points with the photo-quality prior set to zero. `
      : `This bundle does NOT pass the zero-prior gate: with the photo-quality prior set to zero the gain is ${sensitivity.zeroPriorPts} points, so do not plan on the headline total - it rests on an assumption the starter data cannot measure. `) +
      // sisir41: population uncertainty, rescuer-clustered (not row) CI.
      `Across 2,250 held-out listings in 1,408 rescuer clusters, 66% pass this gate (95% CI 63-69%) with mean measured gain +2.9 points (CI +2.6 to +3.2); the other 34% are prior-only. ` +
      // sisir43: marginal label (predeclared rule: 0<gain<=0.5pts is
      // 17.3% val / 16.2% test of recommendations; tau sweep kept tau=0).
      ((sensitivity.zeroPriorPts > 0 && sensitivity.zeroPriorPts <= 0.5 && !guardrailSuppressed)
        ? `Marginal: this measured gain is at most half a point - 17% of held-out recommendations are this small. Effort-adjusted: at a 0.5-point effort cost the net gain is ${(sensitivity.zeroPriorPts - 0.5).toFixed(1)} points, i.e. not positive, and for listings already at 6+ photos the subgroup net benefit at that cost is negative (-0.03 points/listing, mean recommended gain +0.4). Suppressing marginal 6+-photo recommendations outright was tested under a predeclared rule and rejected (it would cut medical recommendation share 2.7pp on test); the shipped guardrail therefore exempts medical/senior animals - this animal stays recommended, but only act if the effort is near-free. `
        : '');
    return { count: tries.length, ids, base, pBundle, recommendation,
      exactDeltaPts, naiveSumPts, saturationGapPts,
      supportedPts, priorPhotoPts, sensitivity, support,
      extraPer1000Views: Math.round((pBundle - base) * 1000),
      // sisir37: headline defaults to the starter-measured bundle;
      // the photo prior is an opt-in range, never the lead number.
      text: gateText + `Starter-measured fixes together (photo count, story, health marks; model-predicted from starter fields, not a measured causal lift): +${supportedPts} conversion points. Including the photo-quality prior - an assumption, the starter data has no such field - the total is +${exactDeltaPts} points (conversion ${Math.round(base * 100)} \u2192 ${Math.round(pBundle * 100)}, \u2248${Math.round((pBundle - base) * 1000)} extra sponsorship starts per 1,000 card views). Sensitivity: if the photo-quality effect were zero the bundle gain is +${sensitivity.zeroPriorPts} points; if half the assumed effect, +${sensitivity.halfPriorPts} points. Plan on the measured number; treat the rest as upside if better photos really do convert. Adding the individual lever gains gives +${naiveSumPts} points - ` +
        (saturationGapPts > 0
          ? `that sum overclaims by ${saturationGapPts} points because gains saturate as conversion rises`
          : saturationGapPts < 0
            ? `that sum understates the combined effect by ${Math.abs(saturationGapPts)} points because at low conversion the improvements reinforce each other`
            : 'the same as the exact combined rescore here') +
        `, so this panel always shows the exact combined rescore, never the sum.` +
        supportText +
        ` Per-lever audit on 2,250 held-out listings: adding photos to 6 helps the model score on only 61% of listings offered it (mean +1.4 points, 16.8% of train listings already have 6+ photos); extending the story helps 99% (mean +1.5, 40.3% train support).` +
        // sisir41b (panel astra DO-FIRST): calibration warning beside
        // the recommendation for the two weak-calibration subgroups.
        ((Number(a.medical) >= 1 || Number(a.ageMonths) >= 60)
          ? ` Calibration warning: ${Number(a.medical) >= 1 ? 'medical cases calibrate weakest (group-CV ECE 0.077, n=515' : 'senior (60+ months) cases calibrate weakly (group-CV ECE 0.049, n=591'} vs 0.028 overall out-of-fold). Suppressing recommendations for these animals was tested and rejected - it barely moved calibration and would deny 5.6% of recommendations averaging +2.5 measured points - so read the gain as rough and let urgency, not conversion rank, surface this animal.`
          : '') +
        ` Model estimate, not a guarantee for this animal.` };
  }

  /* Board policy (measured on synthetic n=4,000, top-10% exposure):
     blend 0.55/0.45 → 28.0% convert, 71.3% urgent.
     quota 30% urgent-reserved + 70% conversion → 50.7% convert, 42.0% urgent.
     Conversion-only → 62.5% convert but urgent share collapses to 20.7%
     and seniors to 0%. Quota is the Pareto choice a shelter can defend. */
  function rankBoard(animals) {
    const scored = animals.map(a => ({ a, s: scoreAnimal(a) }));
    const n = scored.length;
    const urgentSlots = Math.max(n > 2 ? 1 : 0, Math.round(n * 0.30));
    const byUrg = [...scored].sort((m, n2) => n2.s.pUrg - m.s.pUrg);
    // sisir31: one urgent-quota slot is guaranteed to the most urgent
    // medical>=2 animal (conversion read unreliable there); it comes
    // out of the urgent quota, conversion slots are untouched.
    const medTop = byUrg.find(x => Number(x.a.medical) >= 2);
    const urg = [];
    if (medTop && urgentSlots >= 1) urg.push({ ...medTop, slot: 'medical-review' });
    for (const x of byUrg) {
      if (urg.length >= urgentSlots) break;
      if (!urg.some(u => u.a.id === x.a.id)) urg.push({ ...x, slot: 'urgent-reserved' });
    }
    const reserved = new Set(urg.map(x => x.a.id));
    const rest = scored.filter(x => !reserved.has(x.a.id))
      .sort((m, n2) => n2.s.pConv - m.s.pConv);
    const out = [];
    // interleave so reserved urgent animals are seen early, not appended
    let ui = 0, ri = 0;
    for (let i = 0; i < n; i++) {
      const wantUrgent = ui < urg.length && (i % 3 === 0 || ri >= rest.length);
      if (wantUrgent) out.push(urg[ui++]);
      else if (ri < rest.length) out.push({ ...rest[ri++], slot: 'conversion' });
      else if (ui < urg.length) out.push(urg[ui++]);
    }
    return out;
  }

  /* ---- Daily rotation (sisir23): the static quota board has a blind
     spot over TIME — the same top-10 monopolises every day, so urgent
     animal #4 onwards is never seen at all. Rotation keeps the quota
     structure (30% urgent-reserved) but draws each day's slots from a
     quality-capped pool (3x the urgent slots by urgency, 2x the
     conversion slots by conversion), least-shown first. Measured on
     200 synthetic 40-animal boards x 14 days, 10 slots/day
     (work/sisir23-20261215): urgent animals (urgency>=60) ever shown
     33% -> 77% (aggregate; shipped-path check rotation-shipped.cjs), unique animals shown 10.0 -> 22.6 of 40, exposure
     Gini 0.750 -> 0.485, at expected-conversion cost 56.3 -> 55.6
     (-1.2%). Wider pools see more urgent animals but cost more
     conversion (pool 12/21: 95% seen, -7.5%) — 3x/2x is the knee.
     Paired bootstrap 95% CI over boards: conversion -1.7%..-0.6%,
     urgent-seen +44..+46 points.
     REAL-DATA re-run sisir49 (500 boards sampled from starter
     val+test n=4,499, preregistered): urgent ever shown 54.4% ->
     95.2% (+40.8pp, CI 39.4-42.1), unique 10 -> 22.4/40, Gini
     0.750 -> 0.491, expected conversion +0.95% (CI +0.55..+1.35,
     no cost on real data), shown-slot historical y-rate 55.4% ->
     57.5% (not causal); senior slot share -1.43pp named.
     Synthetic numbers above retired as headline evidence. */
  function rotateBoard(animals, shownCounts, slots) {
    const S = Math.max(1, Math.min(slots || 10, animals.length));
    const shown = (id) => Number((shownCounts || {})[id] || 0);
    if (animals.length <= S)
      return rankBoard(animals).map(r => ({ ...r, shown: shown(r.a.id) }));
    const scored = animals.map(a => ({ a, s: scoreAnimal(a) }));
    const urgentSlots = Math.max(1, Math.round(S * 0.30));
    const urg = [...scored].sort((m, n) => n.s.pUrg - m.s.pUrg)
      .slice(0, urgentSlots * 3)
      .sort((m, n) => (shown(m.a.id) - shown(n.a.id)) || (n.s.pUrg - m.s.pUrg))
      .slice(0, urgentSlots).map(x => ({ ...x, slot: 'urgent-reserved', shown: shown(x.a.id) }));
    // sisir31: guarantee a medical>=2 animal inside the urgent quota
    // (least-shown first), replacing the last urgent pick if needed.
    if (!urg.some(x => Number(x.a.medical) >= 2)) {
      const medPool = scored.filter(x => Number(x.a.medical) >= 2)
        .sort((m, n) => (shown(m.a.id) - shown(n.a.id)) || (n.s.pUrg - m.s.pUrg));
      if (medPool.length && urg.length)
        urg[urg.length - 1] = { ...medPool[0], slot: 'medical-review', shown: shown(medPool[0].a.id) };
    } else {
      const first = urg.find(x => Number(x.a.medical) >= 2);
      if (first) first.slot = 'medical-review';
    }
    const used = new Set(urg.map(x => x.a.id));
    let convPool = scored.filter(x => !used.has(x.a.id))
      .sort((m, n) => n.s.pConv - m.s.pConv)
      .slice(0, (S - urgentSlots) * 2);
    // sisir50 senior pool-include (shipped, predeclared pass): least-shown
    // senior guaranteed a conversion-pool place; least-shown sorting does
    // the rest, no guaranteed slot. Real boards: senior share 5.29%->6.29%
    // (+1.00pp CI 0.86-1.15), exp. conversion -0.81%, urgent-seen +0.21pp.
    if (!convPool.some(x => Number(x.a.ageMonths) >= 60)) {
      const sen = scored.filter(x => !used.has(x.a.id) && Number(x.a.ageMonths) >= 60)
        .sort((m, n) => (shown(m.a.id) - shown(n.a.id)) || (n.s.pConv - m.s.pConv));
      if (sen.length && convPool.length) convPool[convPool.length - 1] = sen[0];
    }
    const rest = [...convPool]
      .sort((m, n) => (shown(m.a.id) - shown(n.a.id)) || (n.s.pConv - m.s.pConv))
      .slice(0, S - urgentSlots).map(x => ({ ...x, slot: 'conversion', shown: shown(x.a.id) }));
    const out = []; let ui = 0, ri = 0;
    for (let i = 0; i < S; i++) {
      const wantUrgent = ui < urg.length && (i % 3 === 0 || ri >= rest.length);
      if (wantUrgent) out.push(urg[ui++]);
      else if (ri < rest.length) out.push(rest[ri++]);
      else if (ui < urg.length) out.push(urg[ui++]);
    }
    return out;
  }

  /* Funding goal: monthly care cost is the goal; pledges fill it.
     Monthly pledges count in full, one-time pledges count once. */
  function goalProgress(animal, pledges) {
    const goal = Number(animal.monthlyCost) || 0;
    const mine = (pledges || []).filter(p => p.animalId === animal.id && p.status !== 'cancelled');
    const raisedMonthly = mine.filter(p => p.frequency === 'monthly')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const raisedOnce = mine.filter(p => p.frequency !== 'monthly')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const covered = raisedMonthly + raisedOnce;
    return { goal, raisedMonthly, raisedOnce, covered,
      pct: goal > 0 ? Math.min(100, Math.round(covered / goal * 100)) : 0,
      gap: Math.max(0, goal - covered),
      daysCovered: goal > 0 ? Math.round(covered / goal * 30) : 0,
      sponsors: mine.length };
  }

  const niceRound = (v) => {
    if (v <= 20) return Math.max(5, Math.round(v / 5) * 5);
    if (v <= 100) return Math.round(v / 10) * 10;
    return Math.round(v / 25) * 25;
  };

  /* Suggested amounts anchor on real care cost (days of care covered),
     nudged by urgency — never above one month of cost, no dark patterns:
     every tier states exactly what it covers. */
  function suggestAmounts(a, scores) {
    const cost = Number(a.monthlyCost);
    const urgencyBoost = 1 + (scores.urgency - 50) / 250; // 0.8–1.2
    const tiers = [
      { id: 'snack', label: 'A few days of food', frac: 0.12 },
      { id: 'week', label: 'About a week of care', frac: 0.30, recommended: true },
      { id: 'month', label: 'A full month, covered', frac: 1.0 },
    ].map(t => {
      const amount = t.id === 'month' ? cost
        : clamp(niceRound(cost * t.frac * urgencyBoost), 5, cost);
      return { ...t, amount, daysCovered: Math.max(1, Math.round(amount / cost * 30)) };
    });
    for (let i = 1; i < tiers.length; i++)
      if (tiers[i].amount <= tiers[i - 1].amount) tiers[i].amount = tiers[i - 1].amount + 5;
    return tiers;
  }

  /* ---- Medical review lane (sisir31): medical>=2 animals not on
     today's board, UNRANKED by conversion (that read is unreliable
     for them, AUC 0.51-0.57 by pattern) - ordered by days waiting,
     longest first, for shelter review. Nobody medical stays buried
     behind a score the data cannot support. */
  function reviewLane(animals, todaysRows) {
    const onBoard = new Set((todaysRows || []).map(r => r.a.id));
    return animals
      .filter(a => Number(a.medical) >= 2 && !onBoard.has(a.id))
      .map(a => ({ a, s: scoreAnimal(a) }))
      .sort((m, n) => (Number(n.a.daysWaiting) - Number(m.a.daysWaiting)) || (n.s.pUrg - m.s.pUrg));
  }

  /* ---- Budget splitter (sisir20): one donor budget, up to 3 animals ----
     Greedy RM5 steps maximising urgency-weighted sqrt(coverage of the
     remaining gap) — diminishing returns stop one animal eating the whole
     budget, the 3-animal cap stops it spreading into confetti. Measured on
     200 synthetic shelter boards of 20, RM100/month: urgent-weighted
     coverage 0.462 vs 0.174 all-to-top-conversion, 0.303 all-to-most-urgent,
     0.257 equal split; 51.9% of RM reaches senior/medical animals vs 0%
     for top-conversion. Synthetic only — re-run on starter data. */
  function allocateBudget(animals, budget, pledges) {
    const total = Math.floor(Number(budget) / 5) * 5;
    if (!(total >= 5) || !animals.length) return { rows: [], total: 0, unallocated: Math.max(0, Number(budget) || 0) };
    const pool = animals.map(a => {
      const gap = goalProgress(a, pledges || []).gap;
      return { a, s: scoreAnimal(a), gap, amount: 0 };
    }).filter(x => x.gap >= 5);
    const util = (x, amt) => (0.35 + 0.65 * x.s.pUrg) * Math.sqrt(Math.min(amt, x.gap) / x.gap);
    let spent = 0; const started = new Set();
    // sisir31 medical floor: measured before, the splitter sent 0% of
    // RM to medical animals on synthetic boards (higher care cost ->
    // bigger gap -> sqrt-coverage gain always loses, and the urgency
    // head barely weights medical). Seed RM10 (or the gap) to the
    // most urgent medical>=2 animal first; greedy fills the rest.
    if (total >= 20) {
      const medPool = pool.filter(x => Number(x.a.medical) >= 2 && x.gap >= 5)
        .sort((m, n) => n.s.pUrg - m.s.pUrg);
      if (medPool.length) {
        const seedAmt = Math.min(10, Math.floor(medPool[0].gap / 5) * 5, total);
        if (seedAmt >= 5) {
          medPool[0].amount += seedAmt; started.add(medPool[0].a.id); spent += seedAmt;
        }
      }
    }
    while (spent + 5 <= total) {
      let best = null, bestGain = 0;
      for (const x of pool) {
        if (x.amount + 5 > x.gap && x.amount >= x.gap) continue;
        if (x.amount === 0 && started.size >= 3) continue;
        const gain = util(x, Math.min(x.amount + 5, x.gap)) - util(x, x.amount);
        if (gain > bestGain) { bestGain = gain; best = x; }
      }
      if (!best) break;
      best.amount += 5; started.add(best.a.id); spent += 5;
    }
    const rows = pool.filter(x => x.amount > 0)
      .sort((m, n) => n.amount - m.amount)
      .map(x => ({ id: x.a.id, name: x.a.name, amount: x.amount,
        pctOfGap: Math.round(x.amount / x.gap * 100),
        daysCovered: Math.max(1, Math.round(x.amount / Number(x.a.monthlyCost) * 30)),
        urgency: x.s.urgency, conversion: x.s.conversion }));
    return { rows, total: spent, unallocated: (Number(budget) || 0) - spent };
  }

  /* ---- Out-of-support honesty flag ----
     Observed ranges in the synthetic training set (n=4,000). Outside them
     the score is extrapolation and the UI must say so instead of printing
     a confident number. Recompute from starter data after join. */
  const SUPPORT = { ageMonths: [1, 180], daysWaiting: [1, 634],
    monthlyCost: [44, 1451], storyChars: [0, 674] };
  function supportFlags(a) {
    const flags = [];
    const storyChars = a.storyChars != null ? Number(a.storyChars) : String(a.story || '').trim().length;
    const vals = { ageMonths: Number(a.ageMonths), daysWaiting: Number(a.daysWaiting),
      monthlyCost: Number(a.monthlyCost), storyChars };
    const names = { ageMonths: 'age', daysWaiting: 'days waiting',
      monthlyCost: 'monthly cost', storyChars: 'story length' };
    for (const k in SUPPORT)
      if (vals[k] < SUPPORT[k][0] || vals[k] > SUPPORT[k][1])
        flags.push(`${names[k]} (${vals[k]}) is outside the training range ${SUPPORT[k][0]}–${SUPPORT[k][1]}`);
    if (a.species === 'other')
      flags.push('species "other" was only ~5% of training data and was over-predicted there — treat this score as rough');
    return flags;
  }

  /* ---- Shelter bulk import/export (CSV, no server) ----
     Shelters keep lists, not one-animal forms. Paste CSV with a header row;
     bad rows are reported by line, good rows still import (cap 50). */
  const CSV_ALIASES = { name: 'name', species: 'species', size: 'size',
    agemonths: 'ageMonths', age_months: 'ageMonths', dayswaiting: 'daysWaiting',
    days_waiting: 'daysWaiting', monthlycost: 'monthlyCost',
    monthly_cost_rm: 'monthlyCost', monthly_cost: 'monthlyCost',
    medical: 'medical', photoquality: 'photoQuality', photo_quality: 'photoQuality',
    photocount: 'photoCount', photo_count: 'photoCount', shelter: 'shelter', story: 'story',
    breed: 'breed', state: 'state', gender: 'gender', furlength: 'furLength', fur_length: 'furLength',
    quantity: 'quantity', adoptionfee: 'adoptionFee', adoption_fee: 'adoptionFee' };
  function splitCsvLine(line) {
    const out = []; let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') quoted = false;
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur); return out.map(v => v.trim());
  }
  function splitCsvRecords(text) {
    const out = []; let cur = '', quoted = false;
    const s = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { quoted = !quoted; cur += c; }
      else if ((c === '\n' || c === '\r') && !quoted) {
        if (c === '\r' && s[i + 1] === '\n') i++;
        if (cur.trim()) out.push(cur); cur = '';
      } else cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  const csvNum = (v) => Number(String(v ?? '').trim().replace(/^RM/i, '').replace(/,/g, ''));
  function parseAnimalsCsv(text) {
    const lines = splitCsvRecords(text);
    if (lines.length < 2) return { animals: [], errors: ['Paste a header row plus at least one animal row.'] };
    const header = splitCsvLine(lines[0]).map(h => CSV_ALIASES[h.toLowerCase().replace(/\s+/g, '')] || null);
    if (!header.includes('name') || !header.includes('monthlyCost'))
      return { animals: [], errors: ['Header must include at least name and monthlyCost columns.'] };
    const animals = [], errors = [], seen = new Set();
    if (!header.includes('ageMonths') || !header.includes('daysWaiting'))
      errors.push('Note: missing ageMonths/daysWaiting defaulted to 12 months / 30 days — add those columns for a truer score.');
    for (let i = 1; i < lines.length && animals.length < 50; i++) {
      const cells = splitCsvLine(lines[i]); const raw = {};
      header.forEach((k, j) => { if (k) raw[k] = cells[j] ?? ''; });
      const a = { id: 'csv-' + i + '-' + String(raw.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + (raw.species || 'dog').toLowerCase(),
        name: raw.name || '', species: (raw.species || 'dog').toLowerCase(),
        size: (raw.size || 'medium').toLowerCase(),
        ageMonths: raw.ageMonths === '' || raw.ageMonths == null ? 12 : csvNum(raw.ageMonths),
        daysWaiting: raw.daysWaiting === '' || raw.daysWaiting == null ? 30 : csvNum(raw.daysWaiting),
        monthlyCost: csvNum(raw.monthlyCost), medical: csvNum(raw.medical || 0),
        photoQuality: raw.photoQuality === '' || raw.photoQuality == null ? 5 : csvNum(raw.photoQuality),
        photoCount: raw.photoCount ? csvNum(raw.photoCount) : 3,
        shelter: raw.shelter || '', story: raw.story || '',
        breed: raw.breed || undefined, state: raw.state || undefined,
        gender: raw.gender ? raw.gender.toLowerCase() : undefined,
        furLength: raw.furLength ? raw.furLength.toLowerCase() : undefined,
        quantity: raw.quantity ? csvNum(raw.quantity) : undefined,
        adoptionFee: raw.adoptionFee !== '' && raw.adoptionFee != null ? csvNum(raw.adoptionFee) : undefined };
      const errs = validateAnimal(a);
      const key = a.name.toLowerCase() + '|' + a.species;
      if (errs.length) errors.push(`Line ${i + 1} (${a.name || 'unnamed'}): ${errs.join(' ')}`);
      else if (seen.has(key)) errors.push(`Line ${i + 1} (${a.name}): duplicate name+species, skipped.`);
      else { seen.add(key); animals.push(a); }
    }
    if (lines.length - 1 > 50) errors.push('Import capped at 50 animals per paste.');
    return { animals, errors };
  }
  function boardToCsv(rows) {
    const q = (v) => '"' + (/^[=+\-@\t\r]/.test(String(v ?? '')) ? "'" : '') + String(v ?? '').replace(/"/g, '""') + '"';
    const head = 'rank,slot,name,species,ageMonths,daysWaiting,monthlyCost,medical,conversion,urgency,campaignRank';
    return [head, ...rows.map((r, i) => [i + 1, r.slot, q(r.a.name), r.a.species,
      r.a.ageMonths, r.a.daysWaiting, r.a.monthlyCost, r.a.medical,
      r.s.conversion, r.s.urgency, r.s.rank].join(','))].join('\n');
  }

  /* ---- Pledge anti-abuse (local demo rules; server would re-check) ---- */
  const PLEDGE_RULES = { maxPerWindow: 3, windowMs: 10 * 60 * 1000, minFillMs: 2000, dedupMs: 24 * 3600 * 1000, minAmount: 5, maxAmount: 5000 };

  function checkPledge(input, history, now) {
    const reasons = [];
    const email = String(input.email || '').trim().toLowerCase();
    const amount = Number(input.amount);
    if (input.honeypot) reasons.push('bot-honeypot');
    if (now - Number(input.formStartedAt || now) < PLEDGE_RULES.minFillMs) reasons.push('filled-too-fast');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) reasons.push('invalid-email');
    if (!(amount >= PLEDGE_RULES.minAmount && amount <= PLEDGE_RULES.maxAmount)) reasons.push('amount-out-of-range');
    if (/(.)\1{7,}/.test(String(input.name || ''))) reasons.push('suspicious-name');
    const mine = (history || []).filter(p => p.status !== 'cancelled');
    const recent = mine.filter(p => now - p.createdAt < PLEDGE_RULES.windowMs);
    if (recent.length >= PLEDGE_RULES.maxPerWindow) reasons.push('rate-limit');
    const dup = mine.some(p => p.email === email && p.animalId === input.animalId &&
      Number(p.amount) === amount && now - p.createdAt < PLEDGE_RULES.dedupMs);
    if (dup) reasons.push('duplicate-pledge');
    return { ok: reasons.length === 0, reasons };
  }

  const REASON_TEXT = {
    'bot-honeypot': 'This looks automated, so the pledge was not recorded.',
    'filled-too-fast': 'That was very fast — please review the details and confirm again.',
    'invalid-email': 'Enter a valid email so the shelter can send your receipt.',
    'amount-out-of-range': 'Pledges in this demo run from RM5 to RM5,000.',
    'suspicious-name': 'Please use the name the shelter should thank.',
    'rate-limit': 'Three pledges in 10 minutes is the demo limit. Please wait a little.',
    'duplicate-pledge': 'You already pledged this amount for this animal today — it is already counted.',
  };

  function pledgeCode(input, now) {
    let h = 0; const s = input.email + input.animalId + input.amount + now;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return 'PAW-' + Math.abs(h).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
  }

  /* ---- On-device photo-quality estimator (sisir22) ----
     Until now photoQuality was a manual slider: the judge had to guess
     the very feature the model prices highest. This measures the actual
     uploaded pixels on-device (no upload, no API): exposure + clipping,
     contrast, sharpness (mean gradient), colourfulness
     (Hasler–Süsstrunk). It is a documented heuristic feature extractor,
     NOT a trained CV model and NOT subject/face detection — the UI says
     so, and the slider stays as a manual override. Calibrated on
     synthetic degradation fixtures (work/sisir22): a sharp, well-lit
     textured image scores ~8-9, the same image blurred/darkened/washed
     scores strictly lower, a flat frame ~1. Refit the mapping if the
     starter data carries real photo-quality labels after join. */
  function estimatePhotoQuality(data, width, height) {
    const w = Math.floor(width), h = Math.floor(height);
    if (!data || !(w >= 8) || !(h >= 8) || data.length < w * h * 4) return null;
    const n = w * h, lum = new Float32Array(n);
    let sum = 0, dark = 0, blown = 0, rgSum = 0, ybSum = 0;
    const rg = new Float32Array(n), yb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lum[i] = y; sum += y;
      if (y < 16) dark++; if (y > 242) blown++;
      rg[i] = r - g; yb[i] = 0.5 * (r + g) - b;
      rgSum += rg[i]; ybSum += yb[i];
    }
    const mean = sum / n;
    let varSum = 0, rgVar = 0, ybVar = 0;
    const rgMean = rgSum / n, ybMean = ybSum / n;
    for (let i = 0; i < n; i++) {
      varSum += (lum[i] - mean) ** 2;
      rgVar += (rg[i] - rgMean) ** 2; ybVar += (yb[i] - ybMean) ** 2;
    }
    const contrast = Math.sqrt(varSum / n);
    const colourfulness = Math.sqrt(rgVar / n + ybVar / n)
      + 0.3 * Math.sqrt(rgMean ** 2 + ybMean ** 2);
    let grad = 0, gradN = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w) { grad += Math.abs(lum[i + 1] - lum[i]); gradN++; }
      if (y + 1 < h) { grad += Math.abs(lum[i + w] - lum[i]); gradN++; }
    }
    const sharpness = grad / Math.max(gradN, 1);
    const darkPct = dark / n, blownPct = blown / n;
    // Component scores 0-10, saturating (log) so one extreme cannot win.
    const exposure = clamp(10 - Math.abs(mean - 132) / 13
      - darkPct * 22 - blownPct * 26, 0, 10);
    const contrastScore = clamp(10 * Math.sqrt(contrast / 60), 0, 10);
    const sharpScore = clamp(10 * Math.log1p(sharpness) / Math.log1p(14), 0, 10);
    const colourScore = clamp(10 * Math.sqrt(colourfulness / 70), 0, 10);
    let raw = 0.24 * exposure + 0.22 * contrastScore
      + 0.42 * sharpScore + 0.12 * colourScore
      - blownPct * 3 - darkPct * 2; // clipped pixels carry no animal
    // A well-exposed blank wall is still a blank wall: detail caps score.
    raw = Math.min(raw, 1.5 + 0.85 * Math.max(sharpScore, contrastScore));
    raw = clamp(raw, 0, 10);
    const tips = [];
    if (mean < 72 || darkPct > 0.22) tips.push('Too dark — retake facing daylight, not against it.');
    if (blownPct > 0.18) tips.push('Highlights are blown out — step out of harsh midday sun or shade the lens.');
    if (sharpScore < 6.5) tips.push('Looks soft/blurry — tap to focus on the eyes and hold still.');
    if (contrastScore < 5) tips.push('Very flat — a plainer background behind the animal will make it stand out.');
    if (colourScore < 3) tips.push('Colours look washed out — daylight beats indoor yellow light.');
    if (!tips.length) tips.push('Photo looks usable: lit, sharp and contrasty enough for the card.');
    return { score: Math.round(clamp(raw, 0, 10)), raw: +raw.toFixed(2),
      metrics: { meanBrightness: +mean.toFixed(1), darkPct: +darkPct.toFixed(3),
        blownPct: +blownPct.toFixed(3), contrast: +contrast.toFixed(1),
        sharpness: +sharpness.toFixed(2), colourfulness: +colourfulness.toFixed(1) },
      components: { exposure: +exposure.toFixed(2), contrast: +contrastScore.toFixed(2),
        sharpness: +sharpScore.toFixed(2), colour: +colourScore.toFixed(2) },
      tips };
  }

  /* ---- Shelter statement (sisir24): the treasurer's door ----
     "Funds land with the shelter" was a claim; this makes it checkable.
     Active pledges are grouped per animal into a statement the shelter
     can reconcile against its own provider payout: one-time vs monthly
     kept separate (monthly is recurring, never silently annualised),
     due-now = once + first monthly instalment, provider fee at the
     shelter's OWN entered rate (demo default 0% — no provider rate is
     assumed or invented), net to shelter, and the pledge codes behind
     every row. Fees round to sen per row and totals are the sum of the
     rounded rows, so the statement always reconciles to the sen.
     Cancelled pledges never appear. */
  const sen = (v) => Math.round(v * 100) / 100;
  function shelterStatement(pledges, feePct) {
    const pct = clamp(Number(feePct) || 0, 0, 20);
    const byAnimal = new Map();
    for (const p of pledges || []) {
      if (!p || p.status === 'cancelled' || !(Number(p.amount) > 0)) continue;
      const key = p.animalId || p.animalName || 'unknown';
      if (!byAnimal.has(key)) byAnimal.set(key, {
        animalId: key, animalName: p.animalName || key, pledges: 0,
        once: 0, monthly: 0, codes: [] });
      const r = byAnimal.get(key);
      r.pledges++;
      if (p.frequency === 'monthly') r.monthly += Number(p.amount);
      else r.once += Number(p.amount);
      if (p.code) r.codes.push(p.code);
    }
    const rows = [...byAnimal.values()].map(r => {
      const once = sen(r.once), monthly = sen(r.monthly);
      const dueNow = sen(once + monthly);
      const fee = sen(dueNow * pct / 100);
      const monthlyFee = sen(monthly * pct / 100);
      return { ...r, once, monthly, dueNow, fee,
        netDue: sen(dueNow - fee), monthlyNet: sen(monthly - monthlyFee) };
    }).sort((m, n) => n.dueNow - m.dueNow || m.animalName.localeCompare(n.animalName));
    const total = { pledges: 0, once: 0, monthly: 0, dueNow: 0, fee: 0, netDue: 0, monthlyNet: 0 };
    for (const r of rows) for (const k in total) total[k] = sen(total[k] + r[k]);
    return { feePct: pct, rows, total };
  }
  function statementToCsv(st) {
    const q = (v) => '"' + (/^[=+\-@\t\r]/.test(String(v ?? '')) ? "'" : '') + String(v ?? '').replace(/"/g, '""') + '"';
    const rm = (v) => Number(v).toFixed(2);
    const head = 'animal,pledges,once_rm,monthly_rm,due_now_rm,provider_fee_rm,net_to_shelter_rm,monthly_net_rm,pledge_codes';
    const line = (name, r, codes) => [q(name), r.pledges, rm(r.once), rm(r.monthly),
      rm(r.dueNow), rm(r.fee), rm(r.netDue), rm(r.monthlyNet), q(codes)].join(',');
    return [head,
      ...st.rows.map(r => line(r.animalName, r, r.codes.join(' '))),
      line('TOTAL', st.total, '')].join('\n');
  }

  /* ---- Score uncertainty interval (sisir25): a point score printed
     alone is fake precision. 90% Wald interval on the logit scale from
     the sandwich (robust) covariance of the shipped coefficients
     (train+val refit n=3,400/target; triangular-packed 20x20 incl.
     intercept, feature order = FEATURE_ORDER below). Method was
     CHOSEN by coverage simulation against the known synthetic DGP
     (120 fresh n=3,400 datasets/target x 20 probe animals, pseudo-true
     = fit on n=100,000): diagonal-SE interval covered 100% at mean
     width 21/33 points (uselessly wide), Fisher full covariance
     95.9%/91.6% (width 8.5/10.3), sandwich 89.6%/89.2% at width
     6.9/9.7 points -- nominal 90%. This is PARAMETER uncertainty of a
     synthetic-trained model, not a promise about any real animal;
     recompute from starter data after join. */
  const FEATURE_ORDER = ['age_log','young','senior','wait_log','photo_quality_n','photo_count_n','story_n','medical_n','cost_log','breed_popularity','shelter_pressure','sterilized','vaccinated','special_needs','mixed_breed','species_cat','species_other','size_medium','size_large'];
  const COV_TRI = {
    conversion: [
      0.016917,-0.000995,-0.001627,-0.001119,-0.001706,-0.002966,-0.00295,-0.002312,-0.000744,-0.000361,
      -0.002251,-0.003791,-0.001919,-0.003746,-0.000697,-0.002369,-0.001594,-0.000802,-0.001272,-0.001205,
      0.002383,-0.000462,0.000668,-0.000143,4e-06,1.7e-05,2.1e-05,-3.3e-05,-5.8e-05,1e-05,
      -0.000115,-0.000308,5.4e-05,-0.000145,4.3e-05,1.4e-05,-6.8e-05,1.1e-05,3.3e-05,0.004379,
      0.001092,0.000164,1e-05,5.3e-05,-2.6e-05,0.000362,0.000178,-4.6e-05,3.2e-05,0.000399,
      -0.000147,6.5e-05,-2e-06,-0.000129,0.000121,-0.000151,5.5e-05,0.005118,-0.000132,8.4e-05,
      -3.2e-05,0.000221,-0.000325,-0.000255,-0.00015,5.2e-05,-0.00053,2.7e-05,-4.8e-05,-8.1e-05,
      -4e-06,-5e-05,-2.9e-05,-0.000101,0.004919,-8e-05,3.2e-05,-5.8e-05,0.000431,1.2e-05,
      -0.000295,-3e-05,-8e-05,-8.1e-05,8.5e-05,-0.000178,-3e-05,-1.3e-05,2e-05,4.7e-05,
      0.005427,0.00013,0.000355,2.9e-05,5.7e-05,-9.3e-05,3.7e-05,-4.4e-05,-7.9e-05,0.0001,
      -6.6e-05,5.6e-05,7.7e-05,-1.7e-05,2.3e-05,0.005336,0.000314,0.000208,-1.1e-05,-1e-05,
      -6.2e-05,4e-06,4.2e-05,-3e-05,7.6e-05,-2.5e-05,-0.000116,-1.6e-05,-3e-05,0.005165,
      -6.6e-05,4.1e-05,-4e-06,8.8e-05,-4.1e-05,-2.7e-05,6.8e-05,-8.2e-05,-3.5e-05,0.000124,
      5.8e-05,1.9e-05,0.005252,0.000592,-0.000122,0.000127,-0.000183,6.5e-05,0.000292,0.000107,
      -0.000106,9.2e-05,-0.000201,-0.000396,0.00532,1.4e-05,6.3e-05,-2.1e-05,-8.2e-05,7e-06,
      1.8e-05,0.000409,0.000203,0.000103,0.000316,0.006639,5.5e-05,9.6e-05,-7.7e-05,-2.7e-05,
      0.000543,-5.2e-05,-0.000189,-0.000152,-0.000185,0.00703,1.6e-05,-2.7e-05,0.000154,6e-06,
      -0.00022,1.7e-05,-2e-06,-7.4e-05,0.003989,6.7e-05,-8.4e-05,-7.5e-05,-0.000126,3.5e-05,
      -3.9e-05,4e-05,0.004806,-2e-06,0.000117,7.4e-05,3.3e-05,-3.7e-05,7.4e-05,0.005935,
      -0.000132,9.5e-05,7.7e-05,-2.9e-05,-0.000106,0.003998,-6.9e-05,0.000375,-0.000318,-9.3e-05,
      0.004044,0.000278,0.000296,0.000635,0.006414,0.000197,4.2e-05,0.004191,0.000636,0.005279,
    ],
    urgency: [
      0.067313,-0.036284,-0.015222,0.008816,-0.022259,-0.007846,-0.009476,0.000743,0.001763,0.004651,
      -0.012716,-0.013708,-0.0016,-0.005879,-0.001534,-0.005598,-0.003696,-0.007145,-0.00393,-0.004138,
      0.061991,0.019726,-0.013664,-0.000967,-0.001089,0.000806,-2.7e-05,-0.004489,0.000985,0.000193,
      3.2e-05,-0.001819,-0.000538,2.6e-05,6.5e-05,-0.00048,0.000647,8.3e-05,-0.000261,0.015563,
      -0.001781,0.002389,-0.000276,-0.000185,0.000153,-0.000138,0.000101,-0.000188,-7e-05,-4e-05,
      -0.000594,-0.000257,0.000128,-0.000458,0.000137,-0.000505,-0.000655,0.018317,-0.003734,-1e-05,
      -0.000488,-4.4e-05,-0.005396,-0.000666,-0.000705,-0.000263,-0.001335,-0.000173,0.000712,-6e-06,
      0.00018,0.000163,2e-06,0.000779,0.053084,0.000315,-0.000336,-0.000226,-0.006715,-0.001416,
      0.002297,0.000384,-0.000561,6.9e-05,-0.001503,0.000445,0.000226,0.000526,0.000315,-0.001325,
      0.041338,-0.011653,-0.017469,-0.000639,0.000201,-0.000958,-0.000414,-7.6e-05,-0.00076,0.000371,
      -0.000126,0.000545,0.000248,0.000505,0.000674,0.042655,-0.0151,-0.000167,0.000158,0.000303,
      -0.0006,-0.0005,0.000331,-2.4e-05,0.000124,0.000258,0.000833,3.5e-05,-0.000336,0.041876,
      0.00088,-0.000531,0.001123,-3.7e-05,0.000273,-0.000188,-0.000723,0.000159,-0.000461,-0.000716,
      -0.000492,-0.000501,0.037534,-0.011817,-0.000503,0.000964,-0.000184,-0.000131,-0.001199,7.3e-05,
      0.000124,-0.000119,0.00157,0.002775,0.045175,-0.000289,0.000369,-4.7e-05,0.000145,-0.004965,
      -0.000283,0.000409,-0.000455,-0.005534,-0.010766,0.027702,-0.000114,4.4e-05,0.000197,-0.000623,
      0.003796,0.000368,0.003252,-0.00052,-0.000584,0.025337,0.000375,0.00023,0.000519,-7.3e-05,
      -0.000145,-0.000554,0.000101,-0.000255,0.005971,6.7e-05,0.00012,7.3e-05,-0.000263,0.000306,
      -0.000256,-0.000278,0.008036,0.00031,0.000282,-1.3e-05,-0.000157,-7.8e-05,-0.000174,0.013417,
      8.5e-05,-0.000186,6.8e-05,0.000651,0.001547,0.006353,-3.3e-05,0.001973,-0.000327,-0.000124,
      0.006819,0.003214,0.001619,0.003052,0.027389,0.00299,0.003695,0.008155,0.004723,0.015154,
    ],
  };
  function scoreInterval(a) {
    const x = features(a);
    const v = [1, ...FEATURE_ORDER.map(k => x[k])];
    const out = {};
    { // conversion v0.4: sandwich cov of ordinal (c2,w) refit (train
      // n=10,494, model/starter_v2.py); prior-lever uncertainty added
      // as independent variance from the v0.2 synthetic covariance diag.
      const pat = convPattern(a);
      const order = pat === 'full' ? V2_ORDER : CONV_PATTERN[pat].keys;
      const tri = pat === 'full' ? COV2_TRI : CONV_PATTERN[pat].covTri;
      const mI = pat === 'full' ? CONV2 : CONV_PATTERN[pat];
      const v = [1, ...order.map(k => x[k]),
        ...(mI.inter || []).map(([ia, ib]) => x[ia] * x[ib])]; // sisir39
      let variance = 0, idx = 0;
      for (let i = 0; i < v.length; i++) for (let j = i; j < v.length; j++, idx++)
        variance += (i === j ? 1 : 2) * v[i] * v[j] * tri[idx];
      const plattB = clamp(numOr(a.medical, 0), 0, 3) >= 1 ? MED_PLATT[pat].b
        : (pat === 'full' ? CONV2.plattB : CONV_PATTERN[pat].plattB);
      variance *= plattB ** 2;
      const z = Math.log(prob(a, 'conversion') / (1 - prob(a, 'conversion')));
      const half = 1.644854 * Math.sqrt(Math.max(variance, 0));
      const lo = sigmoid(z - half), hi = sigmoid(z + half);
      out.conversion = { lo: Math.round(lo * 100), hi: Math.round(hi * 100),
        widthPts: +((hi - lo) * 100).toFixed(1) };
    }
    for (const target of ['urgency']) {
      const c = COEF[target];
      let z = c.intercept;
      for (const k in c.w) z += c.w[k] * x[k];
      const tri = COV_TRI[target];
      let variance = 0, idx = 0;
      for (let i = 0; i < 20; i++) for (let j = i; j < 20; j++, idx++)
        variance += (i === j ? 1 : 2) * v[i] * v[j] * tri[idx];
      const half = 1.644854 * Math.sqrt(Math.max(variance, 0));
      const lo = sigmoid(z - half), hi = sigmoid(z + half);
      out[target] = { lo: Math.round(lo * 100), hi: Math.round(hi * 100),
        widthPts: +((hi - lo) * 100).toFixed(1) };
    }
    return out;
  }

  return { validateAnimal, scoreAnimal, suggestAmounts, checkPledge, pledgeCode, PLEDGE_RULES, REASON_TEXT, levers, goalProgress, rankBoard, rotateBoard, reviewLane, reliability, supplyCounterfactual, leverBundle, allocateBudget, supportFlags, parseAnimalsCsv, boardToCsv, estimatePhotoQuality, shelterStatement, statementToCsv, scoreInterval, MODEL_META, features, prob, BREED_TE, STATE_TE, STATE_FREQ };
});
