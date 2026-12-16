#!/usr/bin/env python3
"""Stdlib unittest — no pytest/sklearn needed. Run: python3 -m unittest discover -s tests -v"""
import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import train as T  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.path.join(HERE, "..")


class TestData(unittest.TestCase):
    def test_deterministic_and_schema(self):
        a, b = T.generate_synthetic(300, seed=7), T.generate_synthetic(300, seed=7)
        self.assertEqual(a, b)
        for r in a:
            self.assertIn(r["species"], ("dog", "cat", "other"))
            self.assertIn(r["size"], ("small", "medium", "large"))
            self.assertTrue(0 <= r["photo_quality"] <= 10)
            self.assertTrue(0 <= r["medical"] <= 3)
            self.assertIn(r["converted_30d"], (0, 1))
            self.assertIn(r["urgent_need"], (0, 1))

    def test_prevalence_sane(self):
        rows = T.generate_synthetic(2000, seed=1)
        for col in ("converted_30d", "urgent_need"):
            p = np.mean([r[col] for r in rows])
            self.assertTrue(0.15 < p < 0.60, (col, p))

    def test_transform_bounds_and_defaults(self):
        minimal = {"species": "dog", "age_months": 3, "days_waiting": 10,
                   "photo_quality": 8, "medical": 0}  # optional fields absent
        x = T.transform([minimal])[0]
        self.assertEqual(len(x), len(T.FEATURES))
        self.assertTrue(np.all(np.isfinite(x)))
        self.assertTrue(np.all(x >= -1.0) and np.all(x <= 1.0))


class TestMetrics(unittest.TestCase):
    def test_auc_known_values(self):
        self.assertAlmostEqual(T.auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]), 1.0)
        self.assertAlmostEqual(T.auc([0, 0, 1, 1], [0.9, 0.8, 0.2, 0.1]), 0.0)
        self.assertAlmostEqual(T.auc([0, 1], [0.5, 0.5]), 0.5)  # ties

    def test_calibration_bins_sum_to_n(self):
        rng = np.random.default_rng(0)
        y = rng.integers(0, 2, 500); p = rng.random(500)
        m = T.metrics(y, p)
        self.assertEqual(sum(c["n"] for c in m["calibration"]), 500)


class TestModel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = T.generate_synthetic(2500, seed=3)
        cls.res = {t: T.train_target(cls.rows, c, t) for t, c in
                   (("conversion", "converted_30d"), ("urgency", "urgent_need"))}
        cls.model = T.export_model(cls.res, cls.rows)

    def test_beats_both_baselines(self):
        for t, r in self.res.items():
            self.assertGreater(r["test"]["auc"], 0.60, t)
            self.assertGreater(r["test"]["auc"],
                               r["baseline_heuristic"]["auc"], t)
            self.assertLess(r["test"]["log_loss"],
                            r["baseline_prevalence"]["log_loss"], t)

    def test_export_roundtrip_matches_direct(self):
        row = self.rows[0]
        scored = T.score_row(row, self.model)
        x = T.transform([row])
        for t in ("conversion", "urgency"):
            w = np.array([self.res[t]["coefficients"][f] for f in T.FEATURES])
            direct = float(T.predict_proba(x, w, self.res[t]["intercept"])[0])
            self.assertAlmostEqual(scored[t], direct, places=5)

    def test_monotonicity_photo_and_wait(self):
        base = {"species": "dog", "age_months": 24, "size": "medium",
                "days_waiting": 30, "photo_quality": 3, "photo_count": 2,
                "story_chars": 100, "medical": 0, "monthly_cost_rm": 150}
        better_photo = dict(base, photo_quality=9)
        longer_wait = dict(base, days_waiting=600)
        self.assertGreater(T.score_row(better_photo, self.model)["conversion"],
                           T.score_row(base, self.model)["conversion"])
        self.assertGreater(T.score_row(longer_wait, self.model)["urgency"],
                           T.score_row(base, self.model)["urgency"])

    def test_senior_medical_high_urgency_low_conversion(self):
        demo = {"species": "cat", "age_months": 96, "size": "small",
                "days_waiting": 400, "photo_quality": 4, "photo_count": 2,
                "story_chars": 90, "medical": 2, "monthly_cost_rm": 260,
                "special_needs": 1}
        s = T.score_row(demo, self.model)
        self.assertGreater(s["urgency"], 0.8)
        self.assertLess(s["conversion"], 0.25)


class TestArtifacts(unittest.TestCase):
    def test_exported_json_on_disk(self):
        path = os.path.join(MODEL_DIR, "paw_sponsor_model.json")
        if not os.path.exists(path):
            self.skipTest("run train.py first")
        model = json.load(open(path))
        self.assertIn("SYNTHETIC", model["trained_on"])
        self.assertEqual(model["features"], T.FEATURES)
        for t in ("conversion", "urgency"):
            self.assertEqual(set(model["targets"][t]["coefficients"]),
                             set(T.FEATURES))

    def test_notebook_executed_and_honest(self):
        path = os.path.join(MODEL_DIR, "paw_sponsor.ipynb")
        if not os.path.exists(path):
            self.skipTest("notebook not built yet")
        nb = json.load(open(path))
        self.assertEqual(nb["nbformat"], 4)
        text = json.dumps(nb).lower()
        self.assertIn("synthetic", text)
        self.assertIn("not real-world", text)
        code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
        self.assertTrue(code_cells)
        for c in code_cells:
            self.assertIsNotNone(c.get("execution_count"))
            self.assertTrue(c.get("outputs"), "code cell without output")


if __name__ == "__main__":
    unittest.main()
