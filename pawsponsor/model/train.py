#!/usr/bin/env python3
"""PawSponsor — conversion + urgency logistic regression (numpy only).

WHY SYNTHETIC: the Kaggle starter dataset is not accessible yet (join /
accept-rules pending, see ../PREP-20261215.md). This module therefore trains
on a fully documented synthetic dataset so the whole pipeline — features,
training, validation, error analysis, coefficient export for the web demo —
is real and testable today. When the starter data lands, keep the feature
schema below, replace `generate_synthetic()` with a loader that emits the
same columns, and re-run. Nothing here scrapes PetFinder.my.

HONESTY NOTE: synthetic labels are drawn from a known logit (GROUND_TRUTH
below) plus unobserved noise, so held-out AUC measures "does the pipeline
recover a known signal", NOT real-world performance. The notebook and
README state this plainly; the writeup must too.

Only numpy is required (no sklearn), so the identical code runs locally,
in the public Kaggle notebook, and its coefficients export 1:1 to JS.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os

import numpy as np

SEED = 42
N_DEFAULT = 4000

# --------------------------------------------------------------------------
# Feature schema. Raw columns mirror the web demo inputs (app/model.js):
#   species dog|cat|other, age_months, days_waiting, photo_quality 0-10,
#   medical 0-3, size small|medium|large, story_chars, monthly_cost_rm
# plus shelter-side fields the demo can default/impute:
#   photo_count, sterilized, vaccinated, special_needs, mixed_breed,
#   breed_popularity 0-1, shelter_pressure 0-1.
# Transforms are FIXED (no sample mean/std), so the exported JSON is all
# the browser needs and new judge input is scored identically everywhere.
# --------------------------------------------------------------------------

FEATURES = [
    "age_log", "young", "senior", "wait_log", "photo_quality_n",
    "photo_count_n", "story_n", "medical_n", "cost_log",
    "breed_popularity", "shelter_pressure",
    "sterilized", "vaccinated", "special_needs", "mixed_breed",
    "species_cat", "species_other", "size_medium", "size_large",
]

# Ground-truth logits used ONLY to draw synthetic labels (documented so
# coefficient recovery can be audited). Signs encode domain priors:
# clear photo / young / retellable story help conversion; senior, medical,
# special needs, large size, long wait and high cost hurt organic
# conversion. Urgency rises with wait, medical need, special needs,
# seniority and shelter crowding.
GROUND_TRUTH = {
    "conversion": {
        "intercept": -1.55, "age_log": -0.55, "young": 0.80, "senior": -0.85,
        "wait_log": -0.45, "photo_quality_n": 1.15, "photo_count_n": 0.35,
        "story_n": 0.55, "medical_n": -0.55, "cost_log": -0.30,
        "breed_popularity": 0.45, "shelter_pressure": -0.10,
        "sterilized": 0.30, "vaccinated": 0.20, "special_needs": -0.40,
        "mixed_breed": -0.15, "species_cat": -0.10, "species_other": -0.50,
        "size_medium": -0.15, "size_large": -0.35,
    },
    "urgency": {
        "intercept": -2.15, "age_log": 0.25, "young": -0.30, "senior": 0.90,
        "wait_log": 2.00, "photo_quality_n": -0.15, "photo_count_n": 0.0,
        "story_n": -0.10, "medical_n": 1.60, "cost_log": 0.30,
        "breed_popularity": -0.20, "shelter_pressure": 0.70,
        "sterilized": 0.0, "vaccinated": 0.0, "special_needs": 1.10,
        "mixed_breed": 0.10, "species_cat": 0.05, "species_other": 0.20,
        "size_medium": 0.15, "size_large": 0.40,
    },
}
# Unobserved heterogeneity (temperament, luck, timing) caps achievable AUC.
LABEL_NOISE_SD = {"conversion": 0.60, "urgency": 0.50}


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -35, 35)))


def transform(rows):
    """Raw dict rows -> (n, len(FEATURES)) float matrix, fixed transforms."""
    X = np.zeros((len(rows), len(FEATURES)))
    for i, r in enumerate(rows):
        age = float(r["age_months"]); wait = float(r["days_waiting"])
        vals = {
            "age_log": math.log1p(age) / math.log1p(240),
            "young": 1.0 if age <= 6 else 0.55 if age <= 12 else 0.0,
            "senior": 1.0 if age >= 96 else 0.5 if age >= 72 else 0.0,
            "wait_log": math.log1p(wait) / math.log1p(730),
            "photo_quality_n": min(max(float(r["photo_quality"]), 0), 10) / 10,
            "photo_count_n": min(float(r.get("photo_count", 3)), 8) / 8,
            "story_n": min(float(r.get("story_chars", 120)), 600) / 600,
            "medical_n": min(max(float(r["medical"]), 0), 3) / 3,
            "cost_log": float(np.clip(
                math.log(max(float(r.get("monthly_cost_rm", 150)), 1) / 150)
                / math.log(10), -1, 1)),
            "breed_popularity": float(r.get("breed_popularity", 0.5)),
            "shelter_pressure": float(r.get("shelter_pressure", 0.5)),
            "sterilized": float(r.get("sterilized", 0)),
            "vaccinated": float(r.get("vaccinated", 0)),
            "special_needs": float(r.get("special_needs", 0)),
            "mixed_breed": float(r.get("mixed_breed", 0)),
            "species_cat": 1.0 if r["species"] == "cat" else 0.0,
            "species_other": 1.0 if r["species"] == "other" else 0.0,
            "size_medium": 1.0 if r.get("size") == "medium" else 0.0,
            "size_large": 1.0 if r.get("size") == "large" else 0.0,
        }
        X[i] = [vals[f] for f in FEATURES]
    return X


def generate_synthetic(n=N_DEFAULT, seed=SEED):
    """Documented synthetic shelter population.

    Correlations baked in (so the data is not iid toy noise):
    - latent shelter effort drives photo quality, photo count, story length
    - medical need rises with age; special_needs correlates with medical
    - days_waiting grows for senior / medical / large animals (they are
      passed over), i.e. wait is partly a *consequence* of low conversion
    - monthly cost scales with size and medical need
    - breed_popularity is lower for mixed breeds
    Labels: converted_30d / urgent_need ~ Bernoulli(sigmoid(true logit
    + N(0, LABEL_NOISE_SD))).
    """
    rng = np.random.default_rng(seed)
    species = rng.choice(["dog", "cat", "other"], n, p=[0.55, 0.40, 0.05])
    # age: mixture of young intake bulge + long tail of adults/seniors
    u = rng.random(n)
    age = np.where(u < 0.45, rng.gamma(2.0, 4.0, n),
                   np.where(u < 0.85, rng.gamma(3.0, 14.0, n),
                            rng.uniform(72, 180, n)))
    age = np.clip(np.round(age), 1, 240)
    size = np.array([rng.choice(["small", "medium", "large"],
                                 p=[0.35, 0.40, 0.25]) if s == "dog"
                     else rng.choice(["small", "medium", "large"],
                                     p=[0.70, 0.27, 0.03]) if s == "cat"
                     else "small" for s in species])
    effort = rng.beta(2.2, 2.2, n)                      # shelter effort 0-1
    photo_quality = np.clip(np.round(1 + 8.5 * effort
                                     + rng.normal(0, 1.2, n)), 0, 10)
    photo_count = np.clip(np.round(1 + 6 * effort
                                   + rng.normal(0, 1.0, n)), 1, 8)
    story_chars = np.clip(np.round(30 + 520 * effort ** 1.5
                                   + rng.normal(0, 60, n)), 0, 900)
    med_latent = -1.6 + age / 70 + rng.normal(0, 1.0, n)
    medical = np.clip(np.floor(med_latent + 1.2), 0, 3).astype(int)
    special_needs = (rng.random(n) < sigmoid(-2.4 + 0.9 * medical)).astype(int)
    sterilized = (rng.random(n) < sigmoid(-0.4 + age / 60)).astype(int)
    vaccinated = (rng.random(n) < 0.78).astype(int)
    mixed = (rng.random(n) < np.where(species == "other", 0.2, 0.62)).astype(int)
    breed_pop = np.clip(rng.beta(2, 2.4, n) - 0.18 * mixed
                        + np.where(species == "other", -0.15, 0), 0.02, 0.98)
    shelter_pressure = rng.beta(2.4, 2.0, n)
    wait_mu = (2.6 + 0.55 * (age >= 72) + 0.35 * medical
               + 0.30 * (size == "large") + 0.25 * special_needs
               - 0.45 * (age <= 6) - 0.30 * breed_pop)
    days_waiting = np.clip(np.round(np.exp(rng.normal(wait_mu, 0.85))), 1, 1500)
    cost = np.round(np.exp(rng.normal(
        np.log(110) + 0.35 * (size == "medium") + 0.65 * (size == "large")
        + 0.28 * medical + 0.30 * special_needs, 0.30)))
    rows = []
    for i in range(n):
        rows.append({
            "animal_id": f"SYN-{i:05d}", "species": species[i],
            "age_months": int(age[i]), "size": size[i],
            "days_waiting": int(days_waiting[i]),
            "photo_quality": float(photo_quality[i]),
            "photo_count": int(photo_count[i]),
            "story_chars": int(story_chars[i]),
            "medical": int(medical[i]),
            "monthly_cost_rm": float(cost[i]),
            "sterilized": int(sterilized[i]), "vaccinated": int(vaccinated[i]),
            "special_needs": int(special_needs[i]),
            "mixed_breed": int(mixed[i]),
            "breed_popularity": round(float(breed_pop[i]), 4),
            "shelter_pressure": round(float(shelter_pressure[i]), 4),
        })
    X = transform(rows)
    for target in ("conversion", "urgency"):
        gt = GROUND_TRUTH[target]
        w = np.array([gt[f] for f in FEATURES])
        logit = gt["intercept"] + X @ w + rng.normal(
            0, LABEL_NOISE_SD[target], n)
        y = (rng.random(n) < sigmoid(logit)).astype(int)
        col = "converted_30d" if target == "conversion" else "urgent_need"
        for i, r in enumerate(rows):
            r[col] = int(y[i])
    return rows


# --------------------------------------------------------------------------
# Logistic regression: full-batch gradient descent, L2 (intercept exempt).
# Loss = mean log-loss + (lam/2)||w||^2. Deterministic given the data.
# --------------------------------------------------------------------------

def fit_logreg(X, y, lam=0.01, lr=0.5, iters=4000, tol=1e-9):
    n, d = X.shape
    w = np.zeros(d); b = math.log(max(y.mean(), 1e-6)
                                  / max(1 - y.mean(), 1e-6))
    prev = np.inf
    for it in range(iters):
        p = sigmoid(X @ w + b)
        gw = X.T @ (p - y) / n + lam * w
        gb = float(np.mean(p - y))
        w -= lr * gw; b -= lr * gb
        if it % 200 == 0:
            loss = log_loss(y, sigmoid(X @ w + b)) + 0.5 * lam * w @ w
            if abs(prev - loss) < tol:
                break
            prev = loss
    return w, b


def predict_proba(X, w, b):
    return sigmoid(X @ w + b)


# --------------------------------------------------------------------------
# Metrics (from scratch; AUC via Mann-Whitney ranks with tie handling)
# --------------------------------------------------------------------------

def auc(y, p):
    y = np.asarray(y); p = np.asarray(p, dtype=float)
    order = np.argsort(p); ranks = np.empty(len(p), dtype=float)
    ranks[order] = np.arange(1, len(p) + 1)
    # average ranks for ties
    srt = p[order]; i = 0
    r_sorted = ranks[order]
    while i < len(p):
        j = i
        while j + 1 < len(p) and srt[j + 1] == srt[i]:
            j += 1
        if j > i:
            r_sorted[i:j + 1] = r_sorted[i:j + 1].mean()
        i = j + 1
    ranks[order] = r_sorted
    pos, neg = y == 1, y == 0
    if pos.sum() == 0 or neg.sum() == 0:
        return float("nan")
    return float((ranks[pos].sum() - pos.sum() * (pos.sum() + 1) / 2)
                 / (pos.sum() * neg.sum()))


def log_loss(y, p):
    p = np.clip(p, 1e-12, 1 - 1e-12)
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def metrics(y, p, thresh=0.5):
    y = np.asarray(y); pred = (p >= thresh).astype(int)
    tp = int(((pred == 1) & (y == 1)).sum()); fp = int(((pred == 1) & (y == 0)).sum())
    fn = int(((pred == 0) & (y == 1)).sum()); tn = int(((pred == 0) & (y == 0)).sum())
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = tp / (tp + fn) if tp + fn else 0.0
    k = max(1, int(round(0.10 * len(y))))
    top = np.argsort(-p)[:k]
    bins = np.linspace(0, 1, 11); ece = 0.0; calib = []
    for lo, hi in zip(bins[:-1], bins[1:]):
        m = (p >= lo) & (p < hi if hi < 1 else p <= hi)
        if m.sum():
            ece += m.mean() * abs(p[m].mean() - y[m].mean())
            calib.append({"bin": f"{lo:.1f}-{hi:.1f}", "n": int(m.sum()),
                          "pred_mean": round(float(p[m].mean()), 4),
                          "obs_rate": round(float(y[m].mean()), 4)})
    return {
        "n": int(len(y)), "prevalence": round(float(y.mean()), 4),
        "auc": round(auc(y, p), 4), "log_loss": round(log_loss(y, p), 4),
        "brier": round(float(np.mean((p - y) ** 2)), 4),
        "accuracy@0.5": round(float((pred == y).mean()), 4),
        "precision@0.5": round(prec, 4), "recall@0.5": round(rec, 4),
        "f1@0.5": round(2 * prec * rec / (prec + rec), 4) if prec + rec else 0.0,
        "lift@top10%": round(float(y[top].mean() / y.mean()), 3) if y.mean() else None,
        "ece": round(float(ece), 4), "calibration": calib,
        "confusion@0.5": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
    }


def stratified_split(y, seed=SEED, fracs=(0.70, 0.15, 0.15)):
    rng = np.random.default_rng(seed)
    idx = [[] for _ in fracs]
    for cls in (0, 1):
        pool = np.where(np.asarray(y) == cls)[0]
        rng.shuffle(pool)
        cuts = np.cumsum([int(round(f * len(pool))) for f in fracs[:-1]])
        for part, chunk in enumerate(np.split(pool, cuts)):
            idx[part].extend(chunk.tolist())
    return [np.array(sorted(i)) for i in idx]


def heuristic_score(rows, target):
    """Pre-model rule a shelter might use today (baseline to beat)."""
    X = transform(rows); f = {name: X[:, i] for i, name in enumerate(FEATURES)}
    if target == "conversion":   # 'cute + good photo first'
        return 0.6 * f["photo_quality_n"] + 0.4 * f["young"]
    return 0.6 * f["wait_log"] + 0.4 * f["medical_n"]   # 'longest waiting first'


def train_target(rows, col, target):
    X = transform(rows); y = np.array([r[col] for r in rows])
    tr, va, te = stratified_split(y)
    best = None
    for lam in (0.0, 0.001, 0.01, 0.05, 0.2):
        w, b = fit_logreg(X[tr], y[tr], lam=lam)
        va_ll = log_loss(y[va], predict_proba(X[va], w, b))
        if best is None or va_ll < best[0]:
            best = (va_ll, lam, w, b)
    _, lam, w, b = best
    # refit on train+val with chosen lambda; test stays untouched until here
    trva = np.concatenate([tr, va])
    w, b = fit_logreg(X[trva], y[trva], lam=lam)
    p_te = predict_proba(X[te], w, b)
    prev = float(y[trva].mean())
    base_prev = np.full(len(te), prev)
    heur = heuristic_score([rows[i] for i in te], target)
    result = {
        "target": target, "lambda": lam,
        "split": {"train": len(tr), "val": len(va), "test": len(te)},
        "test": metrics(y[te], p_te),
        "baseline_prevalence": metrics(y[te], base_prev),
        "baseline_heuristic": {"auc": round(auc(y[te], heur), 4),
                               "note": "rule score, not a probability"},
        "intercept": round(float(b), 6),
        "coefficients": {f: round(float(w[i]), 6)
                         for i, f in enumerate(FEATURES)},
        "_test_idx": te, "_p_test": p_te, "_y": y,
    }
    return result


def error_analysis(rows, res, col):
    """Subgroup AUC / calibration + FP/FN profile on the test split."""
    te, p, y = res["_test_idx"], res["_p_test"], res["_y"][res["_test_idx"]]
    sub = [rows[i] for i in te]
    groups = {
        "species": lambda r: r["species"],
        "age_band": lambda r: ("young<=12m" if r["age_months"] <= 12
                               else "senior>=72m" if r["age_months"] >= 72
                               else "adult"),
        "medical": lambda r: f"medical={r['medical']}",
        "photo_quality": lambda r: ("low<4" if r["photo_quality"] < 4
                                    else "high>=7" if r["photo_quality"] >= 7
                                    else "mid"),
        "size": lambda r: r["size"],
        "special_needs": lambda r: f"special_needs={r['special_needs']}",
    }
    out = {}
    for gname, key in groups.items():
        buckets = {}
        for i, r in enumerate(sub):
            buckets.setdefault(key(r), []).append(i)
        out[gname] = {}
        for k, idxs in sorted(buckets.items()):
            idxs = np.array(idxs)
            out[gname][k] = {
                "n": int(len(idxs)),
                "prevalence": round(float(y[idxs].mean()), 4),
                "pred_mean": round(float(p[idxs].mean()), 4),
                "auc": (round(auc(y[idxs], p[idxs]), 4)
                        if 0 < y[idxs].sum() < len(idxs) else None),
            }
    pred = (p >= 0.5).astype(int)
    def profile(mask):
        sel = [sub[i] for i in np.where(mask)[0]]
        if not sel:
            return {"n": 0}
        return {"n": len(sel),
                "median_age_months": float(np.median([r["age_months"] for r in sel])),
                "median_days_waiting": float(np.median([r["days_waiting"] for r in sel])),
                "mean_photo_quality": round(float(np.mean([r["photo_quality"] for r in sel])), 2),
                "mean_medical": round(float(np.mean([r["medical"] for r in sel])), 2),
                "share_senior": round(float(np.mean([r["age_months"] >= 72 for r in sel])), 3)}
    out["false_positives"] = profile((pred == 1) & (y == 0))
    out["false_negatives"] = profile((pred == 0) & (y == 1))
    gt = GROUND_TRUTH[res["target"]]
    out["coef_recovery_vs_ground_truth"] = {
        f: {"true": gt[f], "fitted": res["coefficients"][f]}
        for f in FEATURES}
    return out


def export_model(results, rows):
    """JSON the web demo consumes: fixed transforms + coefficients."""
    return {
        "model": "paw-sponsor-logreg", "version": "0.1.0-synthetic",
        "trained_on": ("SYNTHETIC documented dataset (starter dataset not "
                       "yet accessible). Refit before any real claim."),
        "n_train_total": len(rows), "seed": SEED,
        "features": FEATURES,
        "transforms": {
            "age_log": "log1p(age_months)/log1p(240)",
            "young": "age<=6 ? 1 : age<=12 ? 0.55 : 0",
            "senior": "age>=96 ? 1 : age>=72 ? 0.5 : 0",
            "wait_log": "log1p(days_waiting)/log1p(730)",
            "photo_quality_n": "clamp(photo_quality,0,10)/10",
            "photo_count_n": "min(photo_count,8)/8  (default 3)",
            "story_n": "min(story_chars,600)/600  (default 120)",
            "medical_n": "clamp(medical,0,3)/3",
            "cost_log": "clamp(log(monthly_cost_rm/150)/log(10),-1,1) (default 150)",
            "breed_popularity": "0-1 (default 0.5)",
            "shelter_pressure": "0-1 (default 0.5)",
            "sterilized/vaccinated/special_needs/mixed_breed": "0/1 (default 0)",
            "species_cat/species_other": "one-hot, dog = reference",
            "size_medium/size_large": "one-hot, small = reference",
        },
        "web_input_map": {
            "species": "species", "ageMonths": "age_months",
            "daysWaiting": "days_waiting", "photoQuality": "photo_quality",
            "medical": "medical", "size": "size",
            "story": "story_chars = story.length",
            "monthlyCost": "monthly_cost_rm",
        },
        "targets": {
            t: {"intercept": results[t]["intercept"],
                "coefficients": results[t]["coefficients"],
                "test_auc_synthetic": results[t]["test"]["auc"]}
            for t in ("conversion", "urgency")
        },
        "scoring": ("p = sigmoid(intercept + sum(coef * transformed)); "
                    "rank_score = 0.55*conversion + 0.45*urgency "
                    "(matches app/model.js weighting)"),
        "rank_weights": {"conversion": 0.55, "urgency": 0.45},
    }


def score_row(row, model):
    """Reference scorer: proves the exported JSON reproduces the model."""
    x = transform([row])[0]
    out = {}
    for t in ("conversion", "urgency"):
        spec = model["targets"][t]
        z = spec["intercept"] + sum(
            spec["coefficients"][f] * x[i] for i, f in enumerate(FEATURES))
        out[t] = float(sigmoid(np.array([z]))[0])
    out["rank"] = (model["rank_weights"]["conversion"] * out["conversion"]
                   + model["rank_weights"]["urgency"] * out["urgency"])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=N_DEFAULT)
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--out", default=os.path.dirname(os.path.abspath(__file__)))
    args = ap.parse_args()
    rows = generate_synthetic(args.n, args.seed)
    os.makedirs(os.path.join(args.out, "data"), exist_ok=True)
    with open(os.path.join(args.out, "data", "synthetic_pets.csv"),
              "w", newline="") as fh:
        wtr = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        wtr.writeheader(); wtr.writerows(rows)
    results, report = {}, {}
    for target, col in (("conversion", "converted_30d"),
                        ("urgency", "urgent_need")):
        res = train_target(rows, col, target)
        results[target] = res
        report[target] = {k: v for k, v in res.items()
                          if not k.startswith("_")}
        report[target]["error_analysis"] = error_analysis(rows, res, col)
        t, bp, bh = res["test"], res["baseline_prevalence"], res["baseline_heuristic"]
        print(f"[{target}] prevalence={t['prevalence']:.3f} "
              f"AUC={t['auc']:.4f} (prevalence baseline {bp['auc']:.3f}, "
              f"heuristic {bh['auc']:.4f}) logloss={t['log_loss']:.4f} "
              f"(baseline {bp['log_loss']:.4f}) ECE={t['ece']:.4f} "
              f"lift@10%={t['lift@top10%']} lambda={res['lambda']}")
    model = export_model(results, rows)
    with open(os.path.join(args.out, "paw_sponsor_model.json"), "w") as fh:
        json.dump(model, fh, indent=2)
    with open(os.path.join(args.out, "metrics.json"), "w") as fh:
        json.dump(report, fh, indent=2)
    demo = {"species": "cat", "age_months": 96, "size": "small",
            "days_waiting": 400, "photo_quality": 4, "photo_count": 2,
            "story_chars": 90, "medical": 2, "monthly_cost_rm": 260,
            "sterilized": 1, "vaccinated": 1, "special_needs": 1,
            "mixed_breed": 1, "breed_popularity": 0.3,
            "shelter_pressure": 0.8}
    print("demo senior medical cat:", {k: round(v, 4)
                                       for k, v in score_row(demo, model).items()})
    print(f"wrote {args.out}/paw_sponsor_model.json, metrics.json, "
          f"data/synthetic_pets.csv ({len(rows)} rows)")


if __name__ == "__main__":
    main()
