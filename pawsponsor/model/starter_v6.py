#!/usr/bin/env python3
"""Sisir39 PawSponsor v0.8.0 interaction ordinal refit.
Val/group-selected (work/sisir39-20261216/exp_*.py): pairwise
interactions among top-12 |coef| features, top-24 by train |interaction
coef| (full) / top-16 (default), lam=1. Full val AUC 0.7015->0.7061,
default 0.6897->0.6941, both val halves up, paired val bootstrap AUC
+0.0049 CI 0.0013-0.0086 (66-pair), RescuerID group-CV OOF full
0.6759->0.6777 (all 5 folds up). Bare flat on val -> bit-identical.
GBM ceiling measured val 0.711 / ensemble 0.7148, NOT shipped:
export ~4,350 nodes, breaks factor attribution, sandwich interval and
exact supply logit-shift; recorded as next door. Platt + medical Platt
on val (lam=1 medical), sandwich cov lam=1, test read once here.
Outputs model/starter_v6.json."""
import json, math, os, sys
from collections import Counter
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from starter_eval import auc, metrics, fit_logreg
src = open(os.path.join(HERE, "starter_v4.py")).read()
ns = {"__file__": os.path.join(HERE, "starter_v4.py")}
exec(src.split("\ntr,va,te")[0], ns)
rows, speed, y, P, X62, BASE, EXTRA = ns["rows"], ns["speed"], ns["y"], ns["P"], ns["X62"], ns["BASE"], ns["EXTRA"]
fit_ord, sandwich_tri, sig, bare_keys = ns["fit_ord"], ns["sandwich_tri"], ns["sig"], ns["bare_keys"]
tr, va, te = P["train"], P["val"], P["test"]
KEYS = BASE + EXTRA + ["breed_te", "state_te"]
v5 = json.load(open(os.path.join(HERE, "starter_v5.json")))
def freq_of(vals):
    c = Counter(vals[i] for i in tr)
    return np.array([math.log1p(c.get(k, 0)) / math.log1p(len(tr)) for k in vals])
X = np.hstack([X62, freq_of([r["Breed1"] for r in rows])[:, None],
               freq_of([r["State"] for r in rows])[:, None]])
KEYS64 = KEYS + ["breed_freq", "state_freq"]
health = np.array([int(float(r["Health"] or 1)) for r in rows]); med = health >= 2
def ll(yy, p):
    p = np.clip(p, 1e-9, 1 - 1e-9); return -(yy*np.log(p)+(1-yy)*np.log(1-p))
w0, _ = fit_ord(X[tr], speed[tr])
top = list(np.argsort(-np.abs(w0))[:12])
pairs_all = [(i, j) for a, i in enumerate(top) for j in top[a+1:]]
def build(keys, K):
    idx = [KEYS64.index(k) for k in keys]
    pairs = [(i, j) for i, j in pairs_all if i in idx and j in idx]
    inter = np.column_stack([X[:, i] * X[:, j] for i, j in pairs])
    Xa = np.hstack([X[:, idx], inter])
    w, _ = fit_ord(Xa[tr], speed[tr], lam=1.0)
    sel = sorted(list(np.argsort(-np.abs(w[len(idx):])))[:K])
    return idx, [pairs[s] for s in sel], np.hstack([X[:, idx], inter[:, sel]])
def old_pred(pat):
    spec = v5["patterns"][pat]; idx = [KEYS64.index(k) for k in spec["keys"]]
    w = np.array([spec["coef"][k] for k in spec["keys"]])
    z = spec["intercept_c2"] + X[:, idx] @ w
    p = sig(spec["platt"]["a"] + spec["platt"]["b"] * z)
    mp = spec["med_platt"]; return np.where(med, sig(mp["a"] + mp["b"] * z), p)
patterns = {}
for pat, keys, K in (("full", KEYS64, 24),
                     ("default", bare_keys + ["breed_te", "state_te", "breed_freq", "state_freq"], 16),
                     ("bare", bare_keys, 0)):
    if K == 0:
        spec = dict(v5["patterns"]["bare"]); p = old_pred("bare")
        spec["test_v08_note"] = "bit-identical to v0.7 (interactions flat on val)"
        patterns[pat] = {**spec, "_p": p}
        print(pat, "unchanged test", spec["test"], flush=True); continue
    idx, pairs, Xa = build(keys, K)
    w, c = fit_ord(Xa[tr], speed[tr], lam=1.0); z = c[2] + Xa @ w
    wp = fit_logreg(z[va].reshape(-1, 1), y[va], lam=0.0)
    mva = va[med[va]]; wm = fit_logreg(z[mva].reshape(-1, 1), y[mva], lam=1.0)
    tri, cov = sandwich_tri(w, c, Xa[tr], speed[tr], lam=1.0)
    p = np.where(med, sig(wm[0] + wm[1] * z), sig(wp[0] + wp[1] * z))
    po = old_pred(pat)
    rng = np.random.default_rng(7); da, dl = [], []; yt = y[te]
    for _ in range(2000):
        ii = rng.integers(0, len(yt), len(yt))
        if yt[ii].sum() in (0, len(yt)): continue
        da.append(auc(yt[ii], p[te][ii]) - auc(yt[ii], po[te][ii]))
        dl.append(ll(yt[ii], po[te][ii]).mean() - ll(yt[ii], p[te][ii]).mean())
    def sub(idx_):
        mi = idx_[med[idx_]]
        return {"n": int(len(mi)), "auc": round(auc(y[mi], p[mi]), 4),
                "logloss": round(float(ll(y[mi], p[mi]).mean()), 4),
                "mean_p": round(float(p[mi].mean()), 4), "prev": round(float(y[mi].mean()), 4)}
    inter_names = [f"{KEYS64[i]}__x__{KEYS64[j]}" for i, j in pairs]
    patterns[pat] = {
        "keys": keys, "interactions": [[KEYS64[i], KEYS64[j]] for i, j in pairs],
        "coef": {k: round(float(v), 6) for k, v in zip(keys + inter_names, w)},
        "inter_means_train": {n: round(float(Xa[tr, len(keys)+t].mean()), 6)
                              for t, n in enumerate(inter_names)},
        "intercept_c2": round(float(c[2]), 6),
        "platt": {"a": round(float(wp[0]), 4), "b": round(float(wp[1]), 4)},
        "med_platt": {"a": round(float(wm[0]), 6), "b": round(float(wm[1]), 6)},
        "val_auc": round(auc(y[va], p[va]), 4),
        "val_logloss": round(float(ll(y[va], p[va]).mean()), 4),
        "test": metrics(y[te], p[te]),
        "test_v07_auc": round(auc(y[te], po[te]), 4),
        "test_v07_logloss": round(float(ll(y[te], po[te]).mean()), 4),
        "medical_val": sub(va), "medical_test": sub(te),
        "boot_test_vs_v07": {"auc_diff": round(float(np.mean(da)), 4),
            "auc_ci95": [round(float(np.percentile(da, 2.5)), 4), round(float(np.percentile(da, 97.5)), 4)],
            "p_auc_le_0": round(float((np.array(da) <= 0).mean()), 4),
            "ll_gain": round(float(np.mean(dl)), 4),
            "ll_ci95": [round(float(np.percentile(dl, 2.5)), 4), round(float(np.percentile(dl, 97.5)), 4)]},
        "cov_tri": tri, "_p": p}
    print(pat, "val", patterns[pat]["val_auc"], "test", patterns[pat]["test"],
          "v07auc", patterns[pat]["test_v07_auc"], "med_test", patterns[pat]["medical_test"],
          "boot", patterns[pat]["boot_test_vs_v07"], flush=True)
out = {"version": "0.8.0-interactions", "n": len(rows),
       "split": {k: int(len(v)) for k, v in P.items()},
       "top12": [KEYS64[i] for i in top],
       "patterns": {k: {kk: vv for kk, vv in v.items() if kk != "_p"} for k, v in patterns.items()}}
json.dump(out, open(os.path.join(HERE, "starter_v6.json"), "w"), indent=1)
print("wrote starter_v6.json")
