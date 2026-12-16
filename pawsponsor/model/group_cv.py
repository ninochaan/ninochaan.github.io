#!/usr/bin/env python3
"""RescuerID group-split validation (sisir38, promoted to permanent repro script sisir39).
5-fold group CV (no RescuerID in both train/test of a fold) vs 5-fold
stratified random CV, SAME protocol: ordinal cumulative-logit (lam=0.3,
as shipped), breed/state TE (smooth20) + breed/state freq refit on
fold-train ONLY, Platt + medical-Platt (lam=1) on an inner 15% holdout
of fold-train (group-disjoint for group CV, random for random CV).
Patterns: full (62+freq), default (bare+TE+freq), bare.
Temporal split: starter has no date column -> infeasible, columns listed.
No test-set selection: protocol frozen from shipped model."""
import csv, json, math, os, sys
from collections import Counter, defaultdict
import numpy as np
HERE = os.path.expanduser("~/workspace/opportunities/petfinder-ai-fur-good/model")
sys.path.insert(0, HERE)
from starter_eval import auc, fit_logreg
# reuse feature construction from starter_v4 prefix (rows, X62 w/ old TE, BASE, EXTRA, fit_ord, bare_keys)
src = open(os.path.join(HERE, "starter_v4.py")).read()
ns = {"__file__": os.path.join(HERE, "starter_v4.py")}
exec(src.split("\ntr,va,te")[0], ns)
rows, speed, y, P, X62, BASE, EXTRA = ns["rows"], ns["speed"], ns["y"], ns["P"], ns["X62"], ns["BASE"], ns["EXTRA"]
fit_ord, sig, bare_keys = ns["fit_ord"], ns["sig"], ns["bare_keys"]
KEYS2 = BASE + EXTRA + ["breed_te", "state_te"]
Xbase = X62[:, :len(BASE) + len(EXTRA)]  # 60 identified features, TE recomputed per fold
health = np.array([int(float(r["Health"] or 1)) for r in rows]); med = health >= 2
resc = np.array([r["RescuerID"] for r in rows])
cols = list(rows[0].keys())

def te_freq(train_idx, col):
    prior = float(y[train_idx].mean()); agg = {}
    for i in train_idx:
        k = rows[i][col]; s, n = agg.get(k, (0.0, 0)); agg[k] = (s + y[i], n + 1)
    te = {k: (s + 20 * prior) / (n + 20) for k, (s, n) in agg.items()}
    cnt = Counter(rows[i][col] for i in train_idx)
    return (np.array([te.get(r[col], prior) for r in rows]),
            np.array([math.log1p(cnt.get(r[col], 0)) / math.log1p(len(train_idx)) for r in rows]))

def design(train_idx):
    bte, bf = te_freq(train_idx, "Breed1"); ste, sf = te_freq(train_idx, "State")
    X = np.hstack([Xbase, bte[:, None], ste[:, None], bf[:, None], sf[:, None]])
    keys = KEYS2 + ["breed_freq", "state_freq"]
    return X, keys

def ll(yy, p):
    p = np.clip(p, 1e-9, 1 - 1e-9); return float((-(yy * np.log(p) + (1 - yy) * np.log(1 - p))).mean())

def run_fold(fit_idx, cal_idx, test_idx, pat):
    X, keys = design(fit_idx)
    if pat == "full": use = keys
    elif pat == "default": use = bare_keys + ["breed_te", "state_te", "breed_freq", "state_freq"]
    else: use = bare_keys
    idx = [keys.index(k) for k in use]
    w, c = fit_ord(X[fit_idx][:, idx], speed[fit_idx])
    z = c[2] + X[:, idx] @ w
    wp = fit_logreg(z[cal_idx].reshape(-1, 1), y[cal_idx], lam=0.0)
    mc = cal_idx[med[cal_idx]]
    wm = fit_logreg(z[mc].reshape(-1, 1), y[mc], lam=1.0) if len(mc) > 20 else wp
    p = sig(wp[0] + wp[1] * z)
    p = np.where(med, sig(wm[0] + wm[1] * z), p)
    return p[test_idx]

def group_folds(k=5, seed=42):
    groups = defaultdict(list)
    for i, g in enumerate(resc): groups[g].append(i)
    glist = list(groups.values())
    rng = np.random.default_rng(seed); rng.shuffle(glist)
    glist.sort(key=len, reverse=True)
    folds = [[] for _ in range(k)]; fpos = [0] * k
    for g in glist:  # greedy balance size + positives
        j = min(range(k), key=lambda j: len(folds[j]) + 2 * fpos[j])
        folds[j] += g; fpos[j] += int(y[g].sum())
    return [np.array(sorted(f)) for f in folds], len(groups)

def random_folds(k=5, seed=42):
    rng = np.random.default_rng(seed); folds = [[] for _ in range(k)]
    for cls in (0, 1):
        ii = np.where(y == cls)[0]; rng.shuffle(ii)
        for j, chunk in enumerate(np.array_split(ii, k)): folds[j] += list(chunk)
    return [np.array(sorted(f)) for f in folds]

def inner_cal(train_idx, mode, seed):
    rng = np.random.default_rng(seed)
    if mode == "group":
        groups = defaultdict(list)
        for i in train_idx: groups[resc[i]].append(i)
        glist = list(groups.values()); rng.shuffle(glist)
        cal, target = [], 0.15 * len(train_idx)
        for g in glist:
            if len(cal) >= target: break
            cal += g
        cal = np.array(sorted(cal))
    else:
        cal = np.array(sorted(rng.choice(train_idx, size=int(0.15 * len(train_idx)), replace=False)))
    fit = np.array(sorted(set(train_idx) - set(cal)))
    return fit, cal

out = {"sisir": 38, "n": len(rows), "columns": cols,
       "date_columns": [c for c in cols if any(t in c.lower() for t in ("date", "time", "created", "listed"))],
       "n_rescuers": int(len(set(resc))),
       "rescuer_size": {"median": float(np.median(list(Counter(resc).values()))),
                        "max": int(max(Counter(resc).values())),
                        "share_rows_in_multi_row_rescuers": round(float(np.mean([Counter(resc)[g] > 1 for g in resc])), 4)}}
# overlap in shipped random split (why group split matters)
tr, va, te = P["train"], P["val"], P["test"]
out["shipped_split_rescuer_overlap"] = {
    "test_rows_whose_rescuer_in_train_share": round(float(np.mean([g in set(resc[tr]) for g in resc[te]])), 4),
    "val_rows_whose_rescuer_in_train_share": round(float(np.mean([g in set(resc[tr]) for g in resc[va]])), 4)}

for mode in ("group", "random"):
    folds, ng = group_folds() if mode == "group" else (random_folds(), None)
    res = {}
    for pat in ("bare", "default", "full"):
        oof = np.full(len(rows), np.nan); per_fold = []
        for j, test_idx in enumerate(folds):
            train_idx = np.array(sorted(set(range(len(rows))) - set(test_idx)))
            if mode == "group":
                assert not (set(resc[train_idx]) & set(resc[test_idx])), "group leak"
            fit_idx, cal_idx = inner_cal(train_idx, mode, seed=100 + j)
            p = run_fold(fit_idx, cal_idx, test_idx, pat)
            oof[test_idx] = p
            per_fold.append({"fold": j, "n": int(len(test_idx)), "prev": round(float(y[test_idx].mean()), 4),
                             "auc": round(float(auc(y[test_idx], p)), 4), "logloss": round(ll(y[test_idx], p), 4)})
        # pooled OOF + cluster bootstrap CI (resample rescuers) for full/default/bare
        rng = np.random.default_rng(7)
        groups = defaultdict(list)
        for i, g in enumerate(resc): groups[g].append(i)
        glist = list(groups.values()); boots = []
        for _ in range(1000):
            pick = [glist[i] for i in rng.integers(0, len(glist), len(glist))]
            ii = np.concatenate(pick)
            if 0 < y[ii].sum() < len(ii): boots.append(auc(y[ii], oof[ii]))
        res[pat] = {"oof_auc": round(float(auc(y, oof)), 4), "oof_logloss": round(ll(y, oof), 4),
                    "fold_auc_mean": round(float(np.mean([f["auc"] for f in per_fold])), 4),
                    "fold_auc_sd": round(float(np.std([f["auc"] for f in per_fold])), 4),
                    "cluster_boot_auc_ci95": [round(float(np.percentile(boots, 2.5)), 4),
                                              round(float(np.percentile(boots, 97.5)), 4)],
                    "per_fold": per_fold}
        print(mode, pat, res[pat]["oof_auc"], res[pat]["oof_logloss"], res[pat]["cluster_boot_auc_ci95"],
              [f["auc"] for f in per_fold], flush=True)
    out[mode + "_cv"] = res
out["group_minus_random_oof_auc"] = {p: round(out["group_cv"][p]["oof_auc"] - out["random_cv"][p]["oof_auc"], 4)
                                     for p in ("bare", "default", "full")}
out["shipped_reference"] = {"test_auc_bare": 0.6443, "test_auc_default": 0.6793,
                            "test_auc_full_python": 0.6945, "app_path_test_auc": 0.6950,
                            "note": "single seed42 random split, train 10494/val 2249/test 2250; CV trains on ~68% per fold (inner cal) so levels not directly comparable - group-vs-random delta is the estimand"}
json.dump(out, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "group_cv.json"), "w"), indent=1)
print(json.dumps({k: out[k] for k in ("date_columns", "n_rescuers", "rescuer_size",
      "shipped_split_rescuer_overlap", "group_minus_random_oof_auc")}, indent=1))
