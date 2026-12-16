// Stallpoint analysis engine — pure functions, no DOM, no network.
// Input (normalised, see src/hevy-adapter.js):
//   workouts[{date, exercises[{name, muscle, sets[{weightKg, reps, rpe?}]}]}]
//   bodyweight[{date, kg}]
// Sample mode and real-account mode share this exact engine.
(function (root) {
  "use strict";
  const DAY = 86400000;
  // v0.22 large-account perf: date parsing + name normalisation are
  // pure and were the profiled hotspot (every lift rescans every
  // workout; a 5yr/100-lift account re-parsed the same dates ~100x).
  // Bounded memoisation, identical outputs by construction.
  const _memo = (fn) => { const c = new Map(); return (x) => {
    const k = String(x); let v = c.get(k);
    if (v === undefined) { if (c.size > 20000) c.clear();
      v = fn(k); c.set(k, v); }
    return v; }; };
  const d = _memo((s) => new Date(s.slice(0, 10) + "T00:00:00Z").getTime());
  const weeksBetween = (a, b) => (b - a) / (7 * DAY);
  // SISIR57: exact median via quickselect (same value as sort-median,
  // O(n) not O(n log n)); the Theil-Sen LOO loop medians ~780 slopes
  // per session, so sort-median dominated multi-year accounts.
  const median = (xs) => {
    if (!xs.length) return 0;
    const a = [...xs], m = Math.floor(a.length / 2);
    const nth = (k) => { // iterative quickselect, median-of-3 pivot
      let lo = 0, hi = a.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const piv = [a[lo], a[mid], a[hi]].sort((x, y) => x - y)[1];
        let i = lo, j = hi;
        while (i <= j) {
          while (a[i] < piv) i++;
          while (a[j] > piv) j--;
          if (i <= j) { [a[i], a[j]] = [a[j], a[i]]; i++; j--; }
        }
        if (k <= j) hi = j; else if (k >= i) lo = i; else break;
      }
      return a[k];
    };
    return a.length % 2 ? nth(m) : (nth(m - 1) + nth(m)) / 2;
  };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  // SISIR34 calibration: drift-boundary confidence discount. Shipped
  // -12 in sisir33 (chosen, uncalibrated); Brier calibration over a
  // 50/50 fatigue-true/bw-causal regime mixture (tuning seeds,
  // disjoint held-out) chose 0 - flagged leads were ~73% correct at
  // implied p ~0.70, so -12 made the score underconfident and
  // worsened held-out Brier (0.2245 -> 0.2134 when removed). The
  // flag still tags contested + switches the action; the number
  // now follows the calibration, not a guess.
  const BOUNDARY_DISCOUNT = 0;
  // SISIR36 decision policy (panel DO-FIRST x2: surface the prior limit
  // in the autopsy, lock the conditional policy into the decision
  // sheet). Sisir35 exposed the fragility in the lab only and the
  // panel punished it: risk named, product unchanged. Policy is now
  // locked in-product: shipped discount 0 is claimed ONLY while the
  // fatigue-true share of flagged stalls stays below the break-even
  // prior 0.60; the autopsy shows this lift's confidence band across
  // the whole prior sweep (discounts chosen per prior in sisir35) and
  // labels the verdict prior-sensitive when the band moves - in which
  // case the lead cause is not actionable alone and the locked action
  // is hold-bodyweight-steady-first, whatever the lead says.
  const PRIOR_BREAK_EVEN = 0.60;
  const PRIOR_DISCOUNT_TABLE = [
    { fatigueTruePrior: 0.10, chosenDiscount: 0 },
    { fatigueTruePrior: 0.25, chosenDiscount: 0 },
    { fatigueTruePrior: 0.50, chosenDiscount: 0 },
    { fatigueTruePrior: 0.75, chosenDiscount: 20 },
    { fatigueTruePrior: 0.90, chosenDiscount: 28 }];
  const confidenceBandFor = (score) => score >= 75 ? "high"
    : score >= 60 ? "medium-high" : score >= 45 ? "medium" : "low";
  // SISIR44 BW-attribution missingness gate (panel DO-FIRST sisir43):
  // sisir43 showed bodyweight-cause correctness collapsing to 0.5%
  // when 70% of bodyweight readings are missing, yet the product
  // still graded BW evidence on the surviving endpoints. Gate: BW
  // attribution is actionable only with >=4 readings in the last
  // 56 days, no gap >21 days, and >=50% of expected weekly readings.
  // Below that the cause is named, capped weak, and routed to
  // "log bodyweight weekly" instead of a calorie prescription.
  function bwAttributionGate(readings) {
    const ts = (readings || []).map((r) => d(r.date))
      .sort((a, b) => a - b);
    const n = ts.length;
    const spanDays = n >= 2 ? (ts[n - 1] - ts[0]) / DAY : 0;
    let maxGapDays = 0;
    for (let i = 1; i < n; i++)
      maxGapDays = Math.max(maxGapDays, (ts[i] - ts[i - 1]) / DAY);
    const expected = Math.floor(spanDays / 7) + 1;
    const coverage = n ? Math.min(1, n / Math.max(1, expected)) : 0;
    const gated = n < 4 || maxGapDays > 21 || coverage < 0.5;
    return { gated, readings: n, spanDays: Math.round(spanDays),
      maxGapDays: Math.round(maxGapDays),
      coverage: +coverage.toFixed(2),
      rule: ">=4 readings/56d, max gap <=21d, coverage >=0.50" };
  }
  function priorDecisionSheet(confidenceScore, boundaryFlags) {
    if (!boundaryFlags || !boundaryFlags.length) return null;
    const rows = PRIOR_DISCOUNT_TABLE.map((r) => {
      const score = clamp(confidenceScore - r.chosenDiscount, 5, 80);
      return { ...r, score, band: confidenceBandFor(score) }; });
    const shippedBand = rows[2].band; // pi=0.50, shipped discount 0
    const worstBand = rows[rows.length - 1].band;
    const priorSensitive = worstBand !== shippedBand;
    return { kind: "prior-decision-sheet",
      shippedDiscount: BOUNDARY_DISCOUNT,
      breakEvenPrior: PRIOR_BREAK_EVEN,
      thresholdKgPerWeek: -0.30,
      bwSlopeKgPerWeek: boundaryFlags[0].bwSlopeKgPerWeek,
      rows, shippedBand, worstPriorBand: worstBand,
      confidenceRange: [rows[rows.length - 1].score, rows[0].score],
      priorSensitive,
      label: priorSensitive
        ? "prior-sensitive - lead cause not actionable alone"
        : "prior-robust - band holds across the prior sweep",
      rule: "Shipped discount 0 holds only while the fatigue-true " +
        "share of flagged stalls is below break-even prior 0.60 " +
        "(sisir35 sweep); above it a 20-28 discount calibrates " +
        "better. Only real exports can measure that share.",
      lockedAction: "hold-bodyweight-steady-first (one variable, " +
        "then retest) - locked while the drift boundary is crossed, " +
        "whatever cause leads" };
  }
  const roundToPlate = (kg, step = 1.25) => Math.round(kg / step) * step;

  // Plates per side for a barbell load (20 kg bar default). Greedy over
  // standard denominations; remainderKg is what cannot be loaded exactly,
  // reported rather than rounded away silently.
  function plateBreakdown(loadKg, barKg = 20) {
    if (!Number.isFinite(loadKg) || !(loadKg > barKg))
      return { barKg, perSide: [], achievableKg: barKg,
        remainderKg: Number.isFinite(loadKg) ? +(loadKg - barKg).toFixed(2) : 0 };
    let side = (loadKg - barKg) / 2; const perSide = [];
    // Cap the plate list: an absurd load (mislog upstream) must not build
    // a thousand-plate array; the unloaded rest lands in remainderKg.
    for (const plate of [25, 20, 15, 10, 5, 2.5, 1.25])
      while (side >= plate - 1e-9 && perSide.length < 40) { perSide.push(plate); side -= plate; }
    const loaded = perSide.reduce((a, x) => a + x, 0);
    return { barKg, perSide, achievableKg: barKg + loaded * 2,
      remainderKg: +(loadKg - (barKg + loaded * 2)).toFixed(2) };
  }

  // Epley. Sets above 12 reps extrapolate badly, so they are discounted
  // toward the 12-rep estimate instead of trusted linearly. RPE, when
  // logged, adds reps-in-reserve: 100x5 @RPE8 ≈ 7 reps to failure.
  function e1rm(w, r, rpe) {
    if (!(w > 0) || !(r > 0)) return 0;
    const rir = rpe >= 5 && rpe <= 10 ? Math.min(5, 10 - rpe) : 0;
    const reps = r + rir;
    if (reps <= 1) return w;
    const eff = reps <= 12 ? reps : 12 + Math.log2(reps - 11);
    return w * (1 + eff / 30);
  }
  const setE1rm = (s) => e1rm(s.weightKg, s.reps, s.rpe);

  // Lift identity: templateId when the account provides one (renames merge,
  // barbell vs dumbbell stay apart), else canonical name. v0.23
  // (sisir9 adversarial benchmark): a CSV has no templateIds, and
  // renaming "Bench Press (Barbell)" to "Barbell Bench Press"
  // mid-history split one lift into two — stall clock halved, and
  // the same lift twice fabricated a "chest-local" pattern. Identity
  // is now the token MULTISET with common abbreviations expanded, so
  // word-order/abbrev renames merge while dumbbell-vs-barbell and
  // incline-vs-flat (different tokens) stay apart. Subset names
  // ("Bench" vs "Bench Press (Barbell)") deliberately do NOT merge —
  // that guess could fuse different lifts. Merged aliases are named
  // in dataQuality, never silent.
  const _normName = _memo((n) => n.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
  const normName = (n) => _normName(n || "");
  const ABBREV = { bb: "barbell", db: "dumbbell", ohp: "overhead press",
    rdl: "romanian deadlift", sldl: "stiff leg deadlift" };
  // SISIR70: compound/plural name forms. Measured before: a custom
  // rename "Pull-Up"->"Pullup" (also Pushup, Dead Lift vs Deadlift,
  // Benchpress, Lat Pull Down vs Lat Pulldown, Lateral Raises vs
  // Raise, Bicep vs Biceps Curl) split one lift into two and
  // equipmentFor/isTotalLoadLift read "unknown"/false. Curated maps
  // only, no stemming (panel): compounds expand/collapse to one form,
  // plurals normalise ONLY as the terminal token from a whitelist,
  // muscle tokens (abs/lats/glutes) are never touched, modifiers are
  // kept (Straight Arm Pulldown != Lat Pulldown), subset names still
  // do not merge. Identity hashes the sorted expanded tokens;
  // equipment/total-load read the ORDERED expanded form (adjacency).
  const COMPOUND = { pullup: "pull up", chinup: "chin up",
    pushup: "push up", situp: "sit up", muscleup: "muscle up",
    benchpress: "bench press", legpress: "leg press",
    facepull: "face pull", hipthrust: "hip thrust",
    bicep: "biceps", tricep: "triceps" };
  const TERMINAL_PLURAL = { raises: "raise", curls: "curl", rows: "row",
    squats: "squat", dips: "dip", presses: "press",
    extensions: "extension", lunges: "lunge", shrugs: "shrug",
    deadlifts: "deadlift", flyes: "fly", flies: "fly",
    pulldowns: "pulldown", pushdowns: "pushdown", ups: "up" };
  // SISIR71: "ups" was missing from the terminal-plural whitelist
  // (Pull-Ups/Chin-Ups/Push-Ups/Muscle-Ups split from their singular
  // twins, equipmentFor(Pull-Ups)=unknown), and abbreviations merged
  // in canonName (OHP=Overhead Press, RDL=Romanian Deadlift) while
  // equipmentFor read the UNexpanded name (unknown for both).
  // Expanded form now also expands ABBREV in order; canon identity
  // is unchanged (it already expanded abbreviations after).
  const _expandedName = _memo((n) => {
    let toks = n.split(" ").filter(Boolean);
    const joined = [];
    for (let i = 0; i < toks.length; i++) {
      if (toks[i] === "dead" && toks[i + 1] === "lift") {
        joined.push("deadlift"); i++;
      } else if (toks[i] === "pull" && toks[i + 1] === "down") {
        joined.push("pulldown"); i++;
      } else if (toks[i] === "air" && toks[i + 1] === "squat") {
        joined.push("bodyweight", "squat"); i++; // SISIR72
      } else joined.push(toks[i]);
    }
    toks = joined.flatMap((t) => (COMPOUND[t] || t).split(" "));
    const last = toks.length - 1;
    if (last >= 0 && TERMINAL_PLURAL[toks[last]])
      toks[last] = TERMINAL_PLURAL[toks[last]];
    toks = toks.flatMap((t) => (ABBREV[t] || t).split(" "));
    return toks.join(" ");
  });
  const expandedName = (n) => _expandedName(normName(n));
  // SISIR71b: Hevy canonical names carry an equipment suffix
  // ("Bench Press (Barbell)", "Face Pull (Cable)", "Pull Up
  // (Bodyweight)") that split from plain renames even though
  // equipmentFor infers the SAME equipment for both forms.
  // Identity only: drop an equipment token when inference on the
  // name without it returns that same equipment (redundant token).
  // Non-redundant equipment stays: "Bench Press (Dumbbell)" !=
  // "Bench Press", "Curl (Cable)" != "Curl" (plain = unknown),
  // "Squat (Smith Machine)" != "Squat", "Barbell Row" != "Row".
  // Panel edge named: a wrong default inference (Smith work logged
  // as plain "Bench Press") can fuse lifts — templateId-keyed
  // lifts never reach this path, and the alias merge is named in
  // dataQuality, never silent. Drop-anywhere (not terminal-only)
  // keeps "Barbell Bench Press" = "Bench Press (Barbell)" (sisir9).
  const EQUIP_TOKENS = ["barbell", "dumbbell", "cable", "machine",
    "bodyweight"];
  const _canonName = _memo((n) => {
    let toks = _expandedName(n).split(" ").filter(Boolean)
      .flatMap((t) => (ABBREV[t] || t).split(" "));
    for (const eq of EQUIP_TOKENS) {
      const i = toks.indexOf(eq);
      if (i < 0 || toks.length < 2) continue;
      const plain = toks.filter((_, j) => j !== i).join(" ");
      if (equipmentFor(plain) === eq)
        toks = toks.filter((_, j) => j !== i);
    }
    return toks.sort().join(" ");
  });
  const canonName = (n) => _canonName(normName(n));
  const nameKey = (name) => `name:${canonName(name)}`;
  const liftKey = (ex) => ex.templateId ? `tid:${ex.templateId}` : nameKey(ex.name);

  // Equipment from the exercise name (gap #8: not everything is a barbell).
  // Unknown/custom names get NO plate arithmetic — a guessed bar is worse
  // than no plates (panel). Only recognised barbell lifts load plates.
  function equipmentFor(name) {
    const n = expandedName(name);
    // SISIR72: explicit equipment token beats movement inference
    // ("Chest Fly (Machine)" read cable via fly, "Lat Pulldown
    // (Machine)" cable via pulldown), then curated defaults:
    // machine-only lifts read unknown so Hevy "(Machine)" forms
    // split from plain renames (Leg Extension/Curl, Hip
    // Abduction/Adduction, Belt/Pendulum Squat), and the squat
    // regex presumed a barbell for Goblet/Sissy/Split/Pistol/
    // Jump/Air/Spanish Squat (plate math on a guessed bar).
    // Ambiguous plains stay unknown (Lateral Raise, Chest Fly,
    // Seated Row, Calf Raise, Split Squat): never false-merge.
    if (/\b(db|dumbbell|kettlebell)\b/.test(n)) return "dumbbell";
    if (/\bmachine\b/.test(n) || /\bsmith\b/.test(n)) return "machine";
    if (/\bcable\b/.test(n)) return "cable";
    if (/\bbodyweight\b/.test(n)) return "bodyweight";
    if (/\bbarbell\b/.test(n)) return "barbell";
    if (/\b(leg extension|leg curl|hip abduction|hip adduction|belt squat|pendulum squat|v squat|leg press|hack squat|pec deck)\b/.test(n))
      return "machine";
    if (/\b(sissy squat|pistol squat|jump squat)\b/.test(n))
      return "bodyweight";
    if (/\bgoblet squat\b/.test(n)) return "dumbbell";
    if (/\b(split squat|spanish squat)\b/.test(n)) return "unknown";
    // SISIR73: exact bare-name curated defaults (panel agy Carbon:
    // substring matching false-merges Rope Hammer Curl / Plate
    // Loaded Seated Calf Raise; Standing Calf Raise + Z Press
    // dropped as genuinely ambiguous bodyweight/dumbbell forms).
    // Before: all read unknown, Hevy suffix forms split from plain
    // renames (Muscle Up vs Muscle Up (Bodyweight) etc).
    if (["muscle up", "nordic curl", "copenhagen plank"].includes(n))
      return "bodyweight";
    if (n === "seated calf raise") return "machine";
    if (["arnold press", "hammer curl", "concentration curl"].includes(n))
      return "dumbbell";
    if (n === "push press") return "barbell";
    if (/\b(pulldown|pushdown|fly|face pull)\b/.test(n)) return "cable";
    if (/\b(pull up|chin up|push up|dip)\b/.test(n)) return "bodyweight";
    if (/\b(bench press|squat|deadlift|overhead press|military press|bent over row|hip thrust|good morning)\b/.test(n)
        || n === "bench press" || n === "squat" || n === "deadlift") return "barbell";
    return "unknown";
  }

  function slopePerWeek(points) { // least squares, points [{t (ms), y}]
    if (points.length < 2) return 0;
    const xs = points.map((p) => p.t / (7 * DAY)), ys = points.map((p) => p.y);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0, den = 0;
    xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
    return den === 0 ? 0 : num / den;
  }
  // Theil–Sen: median pairwise slope. One heroic / one sick session cannot
  // flip the verdict the way it can with least squares.
  function robustSlopePerWeek(points) {
    // Theil-Sen is O(n^2); an era can hold hundreds of sessions and the
    // leave-one-out robustness check re-runs this per session. A slope
    // estimate does not need every session: subsample evenly to <=40
    // points (deterministic, endpoints kept).
    if (points.length > 40) {
      const step = (points.length - 1) / 39, sub = [];
      for (let i = 0; i < 40; i++) sub.push(points[Math.round(i * step)]);
      points = sub;
    }
    const slopes = [];
    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++) {
        const dt = weeksBetween(points[i].t, points[j].t);
        if (dt >= 0.5) slopes.push((points[j].y - points[i].y) / dt);
      }
    return slopes.length ? median(slopes) : 0;
  }

  // Brzycki — a second e1RM formula, used only to check the verdict does
  // not hinge on Epley. High reps blow up Brzycki, so cap effective reps.
  function brzycki(w, r, rpe) {
    if (!(w > 0) || !(r > 0)) return 0;
    const rir = rpe >= 5 && rpe <= 10 ? Math.min(5, 10 - rpe) : 0;
    const reps = Math.min(20, r + rir);
    return reps <= 1 ? w : w * 36 / (37 - reps);
  }

  // Stall onset (change-point): the split where a climbing trend broke
  // flat. Causes that started AFTER this date cannot explain the stall —
  // timing is evidence, and the chart marks it. Null when no clean break
  // (never climbed, or still climbing): we do not invent an onset.
  // v0.6: segmented fit (linear-before + flat-after, linear-after when
  // regressing) minimising SSE. The old earliest-flat split dated A/G
  // ~2 weeks before the designed stall week; segmented fit lands on it.
  function linearFit(points) {
    const xs = points.map((p) => p.t / (7 * DAY)), ys = points.map((p) => p.best);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0, den = 0;
    xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
    const slope = den ? num / den : 0, intercept = my - slope * mx;
    return { slope,
      sse: ys.reduce((a, y, i) => a + (y - (intercept + slope * xs[i])) ** 2, 0),
      sseMean: ys.reduce((a, y) => a + (y - my) ** 2, 0) };
  }
  function stallOnset(series) {
    if (!series || series.length < 6) return null;
    let best = null;
    // Exact search on sample-size series. A real multi-year account
    // (400+ sessions of one lift) made the naive split search take ~8s:
    // stride the candidate splits and cap the Theil-Sen input there —
    // onset granularity coarsens, the verdict does not change.
    const stride = series.length > 90 ? Math.ceil(series.length / 80) : 1;
    // SISIR57: prefix sums make each split's linearFit O(1) (was two
    // O(n) slice fits per candidate). Same least-squares formulas;
    // FP association differs ~1e-12, verdict-diffed on fixtures.
    const n = series.length, px = [0], py = [0], pxx = [0], pxy = [0], pyy = [0];
    const x0 = series[0].t / (7 * DAY); // shift origin: slope-invariant,
    for (let k = 0; k < n; k++) {        // avoids prefix cancellation
      const x = series[k].t / (7 * DAY) - x0, y = series[k].best;
      px.push(px[k] + x); py.push(py[k] + y); pxx.push(pxx[k] + x * x);
      pxy.push(pxy[k] + x * y); pyy.push(pyy[k] + y * y);
    }
    const fitRange = (a, b) => { // points [a,b)
      const m = b - a, sx = px[b] - px[a], sy = py[b] - py[a];
      const sxx = pxx[b] - pxx[a], sxy = pxy[b] - pxy[a], syy = pyy[b] - pyy[a];
      const den = m * sxx - sx * sx;
      const slope = den ? (m * sxy - sx * sy) / den : 0;
      const sseMean = syy - sy * sy / m;
      return { slope, sseMean, sse: Math.max(0, sseMean - slope * slope * den / m) };
    };
    // Relative slopes (% of typical e1RM/week): 0.3 kg/wk is progress on a
    // 30 kg lift and noise on a 300 kg deadlift (gap #3).
    const ref = median(series.map((p) => p.best)) || 1;
    for (let i = 3; i <= series.length - 3; i += stride) {
      const beforeFit = fitRange(0, i);
      if (beforeFit.slope <= ref * 0.0025) continue;
      const afterFit = fitRange(i, n);
      let afterPts = series.slice(i).map((p) => ({ t: p.t, y: p.best }));
      if (afterPts.length > 120) {
        const step = afterPts.length / 120, capped = [];
        for (let k = 0; k < 120; k++) capped.push(afterPts[Math.floor(k * step)]);
        afterPts = capped;
      }
      const after = robustSlopePerWeek(afterPts);
      if (after > ref * 0.0015) continue;
      // Flat-after model for a stall; linear-after for a regression —
      // a constant cannot describe a line going backwards.
      const sse = beforeFit.sse + (after < -ref * 0.003 ? afterFit.sse : afterFit.sseMean);
      if (!best || sse < best.sse)
        best = { date: series[i].date, t: series[i].t, sse,
          beforeSlopeKgPerWeek: beforeFit.slope, afterSlopeKgPerWeek: after,
          weeksAgo: weeksBetween(series[i].t, series[series.length - 1].t) };
    }
    if (!best) return null;
    const { sse, ...onset } = best;
    return onset;
  }

  // The stall criterion, isolated so robustness checks can re-run it on
  // perturbed series (leave-one-out, alternate e1RM formula).
  function stallCriterion(points) {
    if (!points || points.length < 4) return false;
    const lastT = points[points.length - 1].t;
    // SISIR57: top-2 in one pass (was map+full sort per LOO re-run).
    let pr = -Infinity, second = -Infinity;
    for (const p of points) {
      if (p.best > pr) { second = pr; pr = p.best; }
      else if (p.best > second) second = p.best;
    }
    // Same corroborated-PR clock as analyseLift: one lucky day does not
    // reset the stall clock; a repeated level does.
    const prLevel = points.length > 1 ? second : pr;
    const prPoint = points.find((p) => p.best >= prLevel * 0.995);
    const recent = points.filter((p) => p.t >= lastT - 42 * DAY);
    // Sparse/clustered recent data cannot carry a stall verdict (gap #4):
    // >=3 recent sessions spanning >=14 days.
    if (recent.length < 3 ||
        recent[recent.length - 1].t - recent[0].t < 14 * DAY) return false;
    const eraPts = points.filter((p) => p.t >= prPoint.t);
    const trendPts = eraPts.length >= 4 && weeksBetween(eraPts[0].t, lastT) >= 4 ? eraPts : recent;
    const trend = (slopePerWeek(trendPts.map((p) => ({ t: p.t, y: p.best }))) +
      robustSlopePerWeek(trendPts.map((p) => ({ t: p.t, y: p.best })))) / 2;
    return weeksBetween(prPoint.t, lastT) >= 4 && trend <= pr * 0.0015 &&
      recent.every((p) => p.best <= pr * 1.005);
  }

  // Robustness: does the verdict survive removing any single session, and
  // does it survive a different e1RM formula? A verdict one session (or
  // one formula) can flip is reported as fragile, in those words.
  function robustness(series, stalled, metric = null) {
    let holds = 0;
    // SISIR57: a point before the PR-point, not in the top-2, and not
    // recent cannot change stallCriterion (its inputs are pr, 2nd
    // best, PR-point, recent window, era from PR-point) — removing it
    // is a proven no-op, counted as a hold without re-running.
    let prIdx = -1, secondIdx = -1;
    for (let i = 0; i < series.length; i++) {
      if (prIdx < 0 || series[i].best > series[prIdx].best) { secondIdx = prIdx; prIdx = i; }
      else if (secondIdx < 0 || series[i].best > series[secondIdx].best) secondIdx = i;
    }
    const prLevel = secondIdx >= 0 ? series[secondIdx].best
      : prIdx >= 0 ? series[prIdx].best : 0;
    const prPointIdx = series.findIndex((p) => p.best >= prLevel * 0.995);
    const lastT = series.length ? series[series.length - 1].t : 0;
    for (let i = 0; i < series.length; i++) {
      const noop = prPointIdx >= 0 && i < prPointIdx && i !== prIdx
        && i !== secondIdx && series[i].t < lastT - 42 * DAY;
      if (noop || stallCriterion(series.filter((_, j) => j !== i)) === stalled) holds++;
    }
    const alt = metric ? series
      : series.map((p) => ({ ...p, best: brzycki(p.bestWeight, p.topReps, p.bestRpe) }));
    const altStalled = stallCriterion(alt);
    const fraction = series.length ? holds / series.length : 0;
    return { leaveOneOut: { holds, total: series.length, fraction },
      altFormula: { name: metric ? "metric (no formula)" : "Brzycki",
        stalled: altStalled, agrees: altStalled === stalled },
      label: fraction >= 0.9 && altStalled === stalled ? "robust"
        : fraction >= 0.7 ? "mostly stable" : "fragile — one session can flip it" };
  }

  // Set-type semantics (v0.25, sisir11): Hevy set_type dropset/failure
  // was discarded by the adapter (only warmup read). A dropset is a
  // fatigued extension of the previous set, not a normal hard set:
  // counting it manufactured "Volume dropped" when dropsets were
  // removed with hard sets unchanged, and its load is not e1RM
  // evidence. A failure set is known effort (RPE 10, zero RIR).
  const setTypeOf = (s) => {
    const t = String((s && (s.setType || s.type)) || "").toLowerCase()
      .replace(/[^a-z]/g, "");
    return t.startsWith("drop") ? "dropset"
      : t.startsWith("fail") ? "failure" : "normal";
  };
  const isDropset = (s) => setTypeOf(s) === "dropset";
  const effortRpe = (s) => s && s.rpe >= 5 && s.rpe <= 10 ? s.rpe
    : setTypeOf(s) === "failure" ? 10 : null;
  const validSet = (s) => s && s.weightKg > 0 && s.reps > 0 && !isDropset(s);
  // incl. bodyweight (0) and assisted (negative = assistance, v0.24);
  // dropsets excluded from hard-set volume (named, not silent)
  const hardSet = (s) => s && !isDropset(s) &&
    (s.weightKg ?? 0) >= -200 &&
    (s.reps > 0 || s.durationSec > 0 || s.distanceM > 0);

  // Total-load lifts (v0.24, sisir10): pull-up/chin-up/dip move the
  // whole bodyweight plus added load (minus assistance). Judging the
  // ADDED load alone called +20 kg flat while bodyweight rose
  // 70->85 kg (total 90->105) a 15-week stall, and added load rising
  // while bodyweight fell (total flat) "progressing" — both wrong
  // by construction. Push-up is deliberately NOT here: its load is
  // a variable fraction of bodyweight, so judging it as full
  // bodyweight would invent precision; it abstains, named.
  function isTotalLoadLift(name) {
    const n = expandedName(name);
    if (/\bpush up/.test(n) || /\bpulldown\b/.test(n)) return false;
    return /\b(pull up|chin up|muscle up|dip)s?\b/.test(n);
  }

  // Bodyweight at a date: interpolate between bracketing readings
  // (gap <=56d), extrapolate <=21d past the ends, else unknown.
  // A single lbs-typed-as-kg reading (180 among 82s) is cleaned by
  // the same median filter the diagnosis uses.
  function cleanBodyweight(bodyweight) {
    let bw = [...(bodyweight || [])]
      .filter((p) => p && p.kg > 20 && p.kg < 500 && p.date)
      .sort((a, b) => d(a.date) - d(b.date));
    if (bw.length >= 4) {
      const medKg = median(bw.map((p) => p.kg));
      bw = bw.filter((p) => Math.abs(p.kg - medKg) <= medKg * 0.35);
    }
    const byDate = new Map();
    for (const p of bw) byDate.set(p.date,
      [...(byDate.get(p.date) || []), p.kg]);
    return [...byDate.entries()].map(([date, kgs]) =>
      ({ date, t: d(date), kg: median(kgs) })).sort((a, b) => a.t - b.t);
  }
  function bodyweightAt(bw, t) {
    if (!bw.length) return null;
    if (t <= bw[0].t) return bw[0].t - t <= 21 * DAY ? bw[0].kg : null;
    const last = bw[bw.length - 1];
    if (t >= last.t) return t - last.t <= 21 * DAY ? last.kg : null;
    for (let i = 1; i < bw.length; i++) {
      if (t > bw[i].t) continue;
      const a = bw[i - 1], b = bw[i];
      if (b.t - a.t > 56 * DAY) return null;
      return a.kg + (b.kg - a.kg) * (t - a.t) / (b.t - a.t);
    }
    return null;
  }

  // Superset context (v0.26, sisir12): Hevy's export carries
  // superset_id and the adapter discarded it. A lift moved into a
  // superset tests its top set under fatigue context — same strength,
  // lower load — which read as "regressing"; leaving a superset read
  // as progress and reset the stall clock; alternating contexts
  // manufactured "Inconsistent performance". Sessions are tagged,
  // and when BOTH contexts have >=3 sessions the context offset is
  // estimated with time trend + context dummy (so a progressing era
  // is not priced as offset) and superset sessions are judged on
  // solo-equivalent e1RM, offset/switch/partners named, raw PR kept.
  // Guards: all-solo/all-superset unadjusted, offset <2% of level =
  // no adjustment, offset >25% = implausible (mislog/unit territory,
  // named, unadjusted), <3 sessions in a context = insufficient.
  const supersetIdOf = (ex) => {
    if (!ex) return null;
    for (const k of ["supersetId", "superset_id", "supersets_id", "supersetID"])
      if (k in ex) {
        const v = ex[k];
        return v == null || v === "" || v === 0 || v === "0" ? null : String(v);
      }
    return undefined; // field absent: context unknown, never claimed solo
  };
  function contextAdjust(series, meta) {
    const ss = series.filter((x) => x.superset).length;
    const solo = series.length - ss;
    const base = { sessionsSuperset: ss, sessionsSolo: solo,
      sessionsTotal: series.length, partners: meta.partners,
      partnerMuscles: meta.partnerMuscles, offsetKg: null,
      offsetPct: null, switch: null, pattern: null,
      rawPr: series.length ? +Math.max(...series.map((x) => x.best)).toFixed(1) : null };
    if (!meta.known) return { series, context: { ...base, mode: "unknown" } };
    if (ss === 0) return { series, context: { ...base, mode: "none" } };
    if (solo === 0) return { series, context: { ...base, mode: "all-superset" } };
    let transitions = 0, switchAt = null;
    for (let i = 1; i < series.length; i++)
      if (!!series[i].superset !== !!series[i - 1].superset) {
        transitions++; if (switchAt == null) switchAt = i;
      }
    base.pattern = transitions <= 2 ? "era-switch" : "mixed";
    if (base.pattern === "era-switch" && switchAt != null)
      base.switch = { date: series[switchAt].date,
        direction: series[switchAt].superset ? "started" : "ended" };
    if (ss < 3 || solo < 3)
      return { series, context: { ...base, mode: "insufficient" } };
    // OLS best ~ a + b*weeks + c*superset (3x3 normal equations).
    const t0 = series[0].t;
    const X = series.map((x) => [1, weeksBetween(t0, x.t), x.superset ? 1 : 0]);
    const y = series.map((x) => x.best);
    const A = [[0,0,0],[0,0,0],[0,0,0]], v = [0,0,0];
    X.forEach((row, i) => row.forEach((a, j) => {
      v[j] += a * y[i]; row.forEach((b, k) => { A[j][k] += a * b; });
    }));
    const M = A.map((row, i) => [...row, v[i]]);
    for (let c = 0; c < 3; c++) {
      let piv = c;
      for (let r = c + 1; r < 3; r++)
        if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      if (Math.abs(M[piv][c]) < 1e-9)
        return { series, context: { ...base, mode: "insufficient" } };
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
      }
    }
    const offset = M[2][3] / M[2][2];
    const med = median(y) || 1;
    base.offsetKg = +offset.toFixed(1);
    base.offsetPct = +(offset / med * 100).toFixed(1);
    if (Math.abs(offset) < med * 0.02)
      return { series, context: { ...base, mode: "mixed-small" } };
    if (Math.abs(offset) > med * 0.25)
      return { series, context: { ...base, mode: "implausible-offset" } };
    const adjusted = series.map((x) => x.superset
      ? { ...x, rawBest: x.best, best: x.best - offset } : x);
    return { series: adjusted, context: { ...base, mode: "adjusted" } };
  }

  // Notes context (v0.28, sisir14): Hevy's export carries description
  // + exercise_notes and the adapter discarded both. The lifter's own
  // words are measurement context: a paused era is a harder test than
  // touch-and-go, a belt era is not a beltless era, planned deload
  // weeks and sick sessions are not verdict evidence, and pain noted
  // every session is not a "blind spot" — it is in the log. Notes are
  // categorised (EN + ID), never quoted: raw text stays out of the
  // autopsy card/JSON (privacy), only counts/dates/categories travel.
  // Absence of a note is never read as absence of a belt/variant on
  // its own — a comparability break needs explicit states on both
  // sides, or one state noted with era coverage against a long
  // unnoted era. Negation and slang are inert ("no pain", "sick
  // pump", "no pain no gain", "tidak nyeri").
  function classifyNoteContext(text) {
    let t = " " + String(text || "").toLowerCase()
      .replace(/[^a-z0-9à-ÿ]+/g, " ").replace(/\s+/g, " ") + " ";
    // Idioms/slang first: they contain keywords without the meaning.
    t = t.replace(/\bno pain no gain\b/g, " ")
      .replace(/\bsick (pump|workout|session|lift|pr)\b/g, " ")
      .replace(/\bpain (cave|in the (ass|butt|neck))\b/g, " ")
      .replace(/\bhurt so good\b/g, " ");
    const out = { pain: false, illness: false, deload: false,
      variant: {}, equipment: {} };
    // Explicit absence states are data, not negation to discard.
    if (/\b(beltless|no belt|without (a )?belt|tanpa (sabuk|belt)|nggak pakai sabuk|gak pakai sabuk)\b/.test(t))
      out.equipment.belt = false;
    if (/\b(strapless|no straps?|without straps?|tanpa strap)\b/.test(t))
      out.equipment.straps = false;
    // Strip negated/resolved mentions before positive matching:
    // "no pain", "pain free", "tidak nyeri", "nyeri hilang",
    // "recovered from injury", "sudah sembuh".
    t = t.replace(/\b(no|not|without|never|tidak|tanpa|bebas( dari)?) (\w+ ){0,2}(pain|nyeri|cedera|injury|injured|sick|flu|demam)\b/g, " ")
      .replace(/\b(pain|nyeri) (free|gone|hilang|sembuh)\b/g, " ")
      .replace(/\b(recovered from|healed from|sembuh dari) (\w+ ){0,2}(injury|cedera|pain|nyeri)\b/g, " ")
      .replace(/\bbebas nyeri\b/g, " ");
    if (/\b(pain|hurts?|hurting|aching|injured|injury|tweaked?|strain(ed)?|sprain(ed)?|physio|physical therapy|nyeri|cedera|kambuh)\b/.test(t) ||
        /\b(sakit) (bahu|lutut|punggung|siku|pergelangan|pinggang)\b/.test(t) ||
        /\b(bahu|lutut|punggung|siku|pinggang) sakit\b/.test(t))
      out.pain = true;
    if (/\b(sick|ill|flu|fever|covid|caught a cold|demam|batuk|pilek|kurang tidur|no sleep|poor sleep|barely slept|sleep deprived|jet ?lag|travel(l?ing|led)?|perjalanan|dinas|lembur|kurang istirahat|exhausted|work stress|stres kerja)\b/.test(t) ||
        /\blagi sakit\b/.test(t))
      out.illness = true;
    if (/\b(deload|de load|light week|easy week|recovery week|planned light|minggu ringan|taper week)\b/.test(t))
      out.deload = true;
    // Variant families: pause has two explicit states; the rest are
    // presence states (era coverage decides comparability).
    if (/\b(touch and go|touch n go|tng)\b/.test(t)) out.variant.pause = "touch-and-go";
    if (/\b(paused|pause bench|pause squat|pause deadlift|\d ?ct pause|jeda)\b/.test(t) ||
        /\bpause\b/.test(t)) out.variant.pause = "paused";
    if (/\bclose grip\b/.test(t)) out.variant.grip = "close-grip";
    else if (/\bwide grip\b/.test(t)) out.variant.grip = "wide-grip";
    if (/\btempo\b/.test(t)) out.variant.tempo = "tempo";
    if (/\bdeficit\b/.test(t)) out.variant.deficit = "deficit";
    if (/\b(form|technique) change\b|\bnew (form|technique)\b|\b(ubah|ganti) (teknik|form)\b/.test(t))
      out.variant.technique = "technique-change";
    if (/\b(board press|floor press|pin press)\b/.test(t))
      out.variant.board = "board/floor/pin";
    if (out.equipment.belt == null &&
        /\b(belt on|with belt|pakai sabuk|pakai belt|belt)\b/.test(t))
      out.equipment.belt = true;
    if (out.equipment.straps == null && /\bstraps?\b/.test(t))
      out.equipment.straps = true;
    if (/\b(knee sleeves?|sleeves)\b/.test(t)) out.equipment.sleeves = true;
    if (/\b(knee wraps?|wrist wraps?|wraps)\b/.test(t)) out.equipment.wraps = true;
    if (/\b(chalk|kapur)\b/.test(t)) out.equipment.chalk = true;
    if (/\b(different gym|new gym|gym baru|beda gym|different bar|bar baru)\b/.test(t))
      out.equipment.gym = true;
    return out;
  }
  // Per-lift note context over the judged series. Attribution:
  // exercise notes belong to that lift; workout description is
  // session-wide for illness/deload, but pain/variant/equipment in a
  // description only counts when it names the lift (shoulder pain in
  // a leg-day description must not taint the squat).
  function noteContextFor(workouts, name, key, series) {
    const want = key || nameKey(name);
    const liftTokens = canonName(name).split(" ")
      .filter((x) => x.length >= 4 && !["press", "barbell", "dumbbell"].includes(x));
    const byDate = new Map();
    for (const w of workouts || []) {
      let exText = "", hasLift = false;
      for (const ex of w.exercises || []) {
        if (liftKey(ex) !== want) continue;
        hasLift = true;
        const nt = ex.notes || ex.exercise_notes || ex.exerciseNotes || "";
        if (nt) exText += " " + nt;
      }
      if (!hasLift) continue;
      const desc = w.description || w.notes || "";
      const c = classifyNoteContext(exText);
      if (desc) {
        const dc = classifyNoteContext(desc);
        if (dc.illness) c.illness = true;
        if (dc.deload) c.deload = true;
        const descNorm = " " + normName(desc) + " ";
        const namesLift = liftTokens.some((tok) =>
          descNorm.includes(" " + tok + " ") || descNorm.includes(" " + tok + "s "));
        if (namesLift) {
          if (dc.pain) c.pain = true;
          Object.assign(c.variant, dc.variant);
          Object.assign(c.equipment, dc.equipment);
        }
      }
      const prev = byDate.get(w.date);
      if (prev) { // AM/PM: merge categories, later explicit state wins
        prev.pain = prev.pain || c.pain;
        prev.illness = prev.illness || c.illness;
        prev.deload = prev.deload || c.deload;
        Object.assign(prev.variant, c.variant);
        Object.assign(prev.equipment, c.equipment);
      } else byDate.set(w.date, c);
    }
    const rows = (series || []).map((p) => ({ date: p.date, t: p.t,
      c: byDate.get(p.date) || { pain: false, illness: false,
        deload: false, variant: {}, equipment: {} } }));
    const count = (f) => rows.filter((r) => f(r.c)).length;
    const dates = (f) => rows.filter((r) => f(r.c)).map((r) => r.date);
    const painDates = dates((c) => c.pain);
    const illnessDates = dates((c) => c.illness);
    const deloadDates = dates((c) => c.deload);
    const lastT = rows.length ? rows[rows.length - 1].t : 0;
    const recentRows = rows.slice(-6);
    // Comparability break: explicit states both sides (>=3 each), or
    // one state with era coverage (>=3 noted, >=60% of its segment)
    // against a >=4-session segment with zero notes for that family.
    let switchInfo = null;
    const families = [];
    for (const r of rows) {
      for (const k of Object.keys(r.c.variant))
        if (!families.includes("variant:" + k)) families.push("variant:" + k);
      for (const k of Object.keys(r.c.equipment))
        if (!families.includes("equipment:" + k)) families.push("equipment:" + k);
    }
    for (const fam of families) {
      const [kind, k] = fam.split(":");
      const stateOf = (r) => {
        const v = r.c[kind][k];
        return v == null ? null : v === true ? "on" : v === false ? "off" : v;
      };
      const states = {};
      for (const r of rows) { const st = stateOf(r);
        if (st) states[st] = (states[st] || 0) + 1; }
      const noted = Object.values(states).reduce((a, b) => a + b, 0);
      const label = k === "pause" ? "paused vs touch-and-go"
        : k === "belt" ? "belt vs beltless"
        : k === "straps" ? "straps vs strapless"
        : `${k} (${Object.keys(states).join("/")})`;
      const strong = Object.entries(states).filter(([, n]) => n >= 3);
      if (strong.length >= 2) {
        switchInfo = { family: fam, kind, label, mode: "explicit-states",
          states, withheldReason:
            `Notes show a ${kind} context change (${label}: ` +
            strong.map(([st, n]) => `${st} ${n} sessions`).join(", ") +
            `) — those are different tests at the same strength, so the verdict is withheld rather than calling the harder context a stall or the easier one progress. Judge each context era separately, or note the context every session.` };
        break;
      }
      if (noted >= 3 && rows.length >= 8) {
        for (let i = 4; i <= rows.length - 3 && !switchInfo; i++) {
          const before = rows.slice(0, i), after = rows.slice(i);
          const nb = before.filter((r) => stateOf(r)).length;
          const na = after.filter((r) => stateOf(r)).length;
          const era = (seg, n) => n >= 3 && n >= seg.length * 0.6;
          if ((era(after, na) && nb === 0) || (era(before, nb) && na === 0))
            switchInfo = { family: fam, kind, label, mode: "era-coverage",
              states, switchDate: rows[i].date, withheldReason:
                `Notes show a ${kind} context era (${label} noted on ` +
                `${Math.max(nb, na)} sessions from ~${rows[i].date}, ` +
                `never noted before) — as logged, the eras are not the same test, so the verdict is withheld rather than calling a context step a strength step. If the context never actually changed, note it every session and re-import.` };
        }
        if (switchInfo) break;
      }
    }
    // Consistent/sporadic context naming (no break): what was noted.
    const notedLabels = [];
    for (const fam of families) {
      const [kind, k] = fam.split(":");
      const n = rows.filter((r) => r.c[kind][k] != null).length;
      const human = { pause: "paused variant", belt: "belt equipment",
        straps: "straps equipment", grip: "grip variant",
        tempo: "tempo variant", deficit: "deficit variant",
        technique: "technique variant", board: "board/floor/pin variant",
        sleeves: "sleeves equipment", wraps: "wraps equipment",
        chalk: "chalk equipment", gym: "gym/bar equipment" }[k] || k;
      if (n) notedLabels.push(`${human} noted ${n}/${rows.length} sessions`);
    }
    // Exclusions: noted deload (planned light) and transient illness
    // are not verdict evidence — capped, named, never era-scale.
    const excludedDates = new Map();
    let deloadExcluded = 0, illnessExcluded = 0;
    if (deloadDates.length && deloadDates.length <= rows.length * 0.4 &&
        rows.length - deloadDates.length >= 4) {
      for (const dt of deloadDates) excludedDates.set(dt, "deload");
      deloadExcluded = deloadDates.length;
    }
    if (illnessDates.length && illnessDates.length <= 3 &&
        illnessDates.length <= rows.length * 0.25 &&
        rows.length - excludedDates.size - illnessDates.length >= 4) {
      for (const dt of illnessDates)
        if (!excludedDates.has(dt)) { excludedDates.set(dt, "illness"); illnessExcluded++; }
    }
    return { context: {
        sessionsTotal: rows.length,
        painSessions: painDates.length, painDates,
        painRecent: recentRows.filter((r) => r.c.pain).length,
        illnessSessions: illnessDates.length, illnessDates,
        deloadSessions: deloadDates.length, deloadDates,
        deloadRecent: rows.some((r) => r.c.deload && r.t >= lastT - 56 * DAY),
        deloadExcluded, illnessExcluded,
        excludedDates: [...excludedDates.keys()],
        notedLabels, switch: switchInfo,
      }, excludedDates };
  }

  function liftSeriesMeta(workouts, name, key, bodyweight) {
    const want = key || nameKey(name);
    const totalLift = isTotalLoadLift(name);
    const byDate = new Map(); // AM/PM splits + duplicate entries = one session
    const allByDate = new Map(); // every set shape, for metric classification
    const ctxByDate = new Map();
    let dropsetsExcluded = 0, failureSets = 0, ctxKnown = false;
    const partnerNames = new Set(), partnerMuscles = new Set();
    for (const w of workouts || []) for (const ex of w.exercises || []) {
      if (liftKey(ex) !== want) continue;
      const ssId = supersetIdOf(ex);
      if (ssId !== undefined) ctxKnown = true;
      if (ssId) for (const other of w.exercises || [])
        if (other !== ex && supersetIdOf(other) === ssId) {
          partnerNames.add(other.name); partnerMuscles.add(other.muscle);
        }
      const ctx = ctxByDate.get(w.date) || { superset: false };
      if (ssId) ctx.superset = true;
      ctxByDate.set(w.date, ctx);
      dropsetsExcluded += (ex.sets || []).filter(isDropset).length;
      failureSets += (ex.sets || []).filter((s) => setTypeOf(s) === "failure").length;
      const allSets = (ex.sets || []).filter((x) => x && !isDropset(x) &&
        (x.reps > 0 || x.durationSec > 0 || x.distanceM > 0));
      if (allSets.length)
        allByDate.set(w.date, [...(allByDate.get(w.date) || []), ...allSets]);
      const sets = (ex.sets || []).filter(totalLift
        ? (s) => s && s.reps > 0 && Number.isFinite(s.weightKg) &&
            s.weightKg >= -200 && s.weightKg <= 1000 && !isDropset(s)
        : validSet);
      if (!sets.length) continue;
      byDate.set(w.date, [...(byDate.get(w.date) || []), ...sets]);
    }
    const raw = [...byDate.entries()]
      .map(([date, sets]) => ({ date, t: d(date), sets,
        superset: !!(ctxByDate.get(date) || {}).superset }))
      .sort((a, b) => a.t - b.t);
    const ctxMeta = { known: ctxKnown, partners: [...partnerNames],
      partnerMuscles: [...partnerMuscles] };
    // Effort-logging comparability (v0.25): the RIR adjustment is only
    // comparable across sessions when effort logging is consistent.
    // Starting RPE8 logging on a flat lift flipped stalled->unclear
    // (RPE7: fake progressing); stopping it on a progressing lift
    // manufactured a stall. Mixed coverage is therefore judged on
    // UNADJUSTED e1RM (comparable, conservative) with the switch
    // named; consistent coverage (>=85% of top sets) keeps the
    // adjustment, because RPE 9->7 at the same load is real progress.
    const coveredFlags = raw.map(({ sets }) => {
      const topSet = sets.reduce((a, x) => x.weightKg > a.weightKg ||
        (x.weightKg === a.weightKg && x.reps > a.reps) ? x : a, sets[0]);
      return effortRpe(topSet) != null;
    });
    const anyEffort = raw.some(({ sets }) => sets.some((x) => effortRpe(x) != null));
    const coverage = raw.length
      ? coveredFlags.filter(Boolean).length / raw.length : 0;
    let effortSwitch = null;
    for (let i = 3; i <= raw.length - 3; i++) {
      const before = coveredFlags.slice(0, i).filter(Boolean).length / i;
      const after = coveredFlags.slice(i).filter(Boolean).length / (raw.length - i);
      if (Math.abs(after - before) >= 0.5 &&
          (!effortSwitch || Math.abs(after - before) > effortSwitch.diff))
        effortSwitch = { date: raw[i].date, diff: Math.abs(after - before),
          direction: after > before ? "started" : "stopped" };
    }
    if (effortSwitch) delete effortSwitch.diff;
    const effortLogging = {
      mode: !anyEffort ? "none" : coverage >= 0.85 ? "consistent" : "mixed-stripped",
      coverage: +coverage.toFixed(2),
      sessionsCovered: coveredFlags.filter(Boolean).length,
      sessionsTotal: raw.length,
      switch: effortSwitch, dropsetsExcluded, failureSets,
    };
    const stripRpe = effortLogging.mode === "mixed-stripped";
    const build = (rows) => rows.map(({ date, t, sets, bwKg, superset }) => {
      const eff = sets.map((s) => ({ ...s,
        rpe: stripRpe ? undefined : (effortRpe(s) ?? undefined),
        weightKg: bwKg != null ? bwKg + s.addedKg : s.weightKg }))
        // assistance >= bodyweight is not a set; legacy loads keep
        // even a 10 kg typo session for the suspect-exclusion path.
        .filter((s) => bwKg != null ? s.weightKg > 10 : s.weightKg > 0);
      if (!eff.length) return null;
      const bestSet = eff.reduce((a, s) =>
        (setE1rm(s) > setE1rm(a) ? s : a), eff[0]);
      return {
        date, t,
        best: setE1rm(bestSet),
        topWeight: Math.max(...eff.map((s) => s.weightKg)),
        bestWeight: bestSet.weightKg, bestRpe: bestSet.rpe || null,
        topReps: bestSet.reps, rpeLogged: bestSet.rpe != null,
        sets: eff.length,
        volumeLoad: eff.reduce((a, s) => a + s.weightKg * s.reps, 0),
        highRepOnly: eff.every((s) => s.reps > 12),
        superset: !!superset,
        ...(bwKg != null ? { bodyweightKg: +bwKg.toFixed(1),
          addedKg: bestSet.addedKg } : {}),
      };
    }).filter(Boolean);
    const finish = (series, totalLoad, metric = null) => {
      const { series: adj, context } = contextAdjust(series, ctxMeta);
      // v0.28: notes context over the series; deload/transient-
      // illness points are flagged (kept for gap maths, excluded
      // from verdict clocks in analyseLift), never silently dropped.
      const { context: noteContext, excludedDates } =
        noteContextFor(workouts, name, want, adj);
      const flagged = excludedDates.size
        ? adj.map((x) => excludedDates.has(x.date)
            ? { ...x, noteExcluded: excludedDates.get(x.date) } : x)
        : adj;
      return { series: flagged, totalLoad, effortLogging,
        supersetContext: context, metric, noteContext };
    };
    // Non-weight exercise types (v0.27, sisir13): Hevy logs duration
    // (plank/dead hang), distance (sled), weight+distance (carry) and
    // reps-only (push-up) sets. Judging only weighted reps made a
    // 16-session plank history throw at import and a push-up climbing
    // 20->35 reps read "insufficient-data". A lift is classified by
    // its dominant set shape; when a metric shape dominates (or ties
    // the weighted subset, e.g. BW push-up era + weighted era), the
    // SAME verdict clocks judge the metric series (best value per
    // session) — no invented bodyweight fraction, no e1RM fiction.
    // Mixed metric shapes with no dominant kind abstain, named.
    if (!totalLift) {
      const shapeOf = (x) => x.durationSec > 0 && !(x.reps > 0) ? "duration"
        : x.distanceM > 0 && !(x.reps > 0) ? "distance"
        : x.reps > 0 && x.weightKg > 0 ? "weighted"
        : x.reps > 0 ? "reps" : null;
      const sessRows = [...allByDate.entries()]
        .map(([date, sets]) => ({ date, t: d(date), sets,
          superset: !!(ctxByDate.get(date) || {}).superset }))
        .sort((a, b) => a.t - b.t);
      const sessKind = sessRows.map((r) => {
        const c = {};
        for (const x of r.sets) { const k = shapeOf(x);
          if (k) c[k] = (c[k] || 0) + 1; }
        // Within-session tie prefers weighted (a BW set among bench
        // sets is a placeholder/finisher, not a metric era).
        return Object.entries(c).sort((a, b) => b[1] - a[1] ||
          (b[0] === "weighted") - (a[0] === "weighted"))[0]?.[0] || null;
      });
      const kindSessions = {};
      for (const k of sessKind) if (k) kindSessions[k] = (kindSessions[k] || 0) + 1;
      const metricKinds = ["duration", "distance", "reps"]
        .filter((k) => kindSessions[k] > 0)
        .sort((a, b) => kindSessions[b] - kindSessions[a]);
      const weightedSessions = kindSessions.weighted || 0;
      if (metricKinds.length) {
        const top = metricKinds[0], topN = kindSessions[top];
        const secondN = metricKinds[1] ? kindSessions[metricKinds[1]] : 0;
        const metricSessions = metricKinds
          .reduce((a, k) => a + kindSessions[k], 0);
        if (secondN >= 3 && topN < metricSessions * 0.7 &&
            metricSessions >= weightedSessions)
          return finish([], null, { kind: "mixed",
            sessionsTotal: sessRows.length, kindSessions,
            withheldReason: `Mixed logging metric (${metricKinds
              .map((k) => `${k} ${kindSessions[k]} sessions`).join(", ")}) — no single metric dominates, so no verdict is manufactured across incomparable units. Log one metric consistently and re-import.` });
        // Tie goes to metric only at era scale (>=4 sessions each,
        // BW push-up era vs weighted era); a single BW set inside a
        // weighted session must not flip a bench to reps-judging.
        if (topN > weightedSessions ||
            (topN === weightedSessions && topN >= 4)) {
          // Reps kind also carries weighted-rep sessions (BW push-up
          // era -> weighted era): best reps is the metric, the load
          // change is then detected and withheld below instead of
          // silently judging only the bodyweight era.
          const rows = sessRows.filter((r, i) => sessKind[i] === top ||
            (top === "reps" && sessKind[i] === "weighted"));
          const distSets = rows.flatMap((r) => r.sets
            .filter((x) => shapeOf(x) === "distance"));
          const loadDistance = top === "distance" && distSets.length &&
            distSets.filter((x) => x.weightKg > 0).length >=
              distSets.length / 2;
          const kind = loadDistance ? "load-distance" : top;
          const valueOf = (x) => kind === "duration" ? x.durationSec
            : kind === "distance" ? x.distanceM
            : kind === "load-distance" ? x.weightKg * x.distanceM
            : x.reps;
          const series = rows.map((r) => {
            const sets = r.sets.filter((x) =>
              (shapeOf(x) === top ||
                (top === "reps" && shapeOf(x) === "weighted")) &&
              valueOf(x) > 0);
            if (!sets.length) return null;
            const bestSet = sets.reduce((a, x) =>
              valueOf(x) > valueOf(a) ? x : a, sets[0]);
            return { date: r.date, t: r.t, best: valueOf(bestSet),
              topWeight: Math.max(...sets.map((x) => x.weightKg || 0)),
              bestWeight: bestSet.weightKg || 0, bestRpe: null,
              topReps: bestSet.reps || 0, rpeLogged: false,
              sets: sets.length,
              volumeLoad: sets.reduce((a, x) => a + valueOf(x), 0),
              bestDistanceM: bestSet.distanceM || null,
              highRepOnly: false, superset: r.superset };
          }).filter(Boolean);
          // Load-era change (BW plank -> +20 kg plank, same seconds):
          // eras are not comparable; analyseLift withholds unless the
          // verdict direction is conservative under the load change.
          let loadChange = null;
          if ((kind === "duration" || kind === "reps") &&
              series.length >= 6) {
            const third = Math.max(3, Math.floor(series.length / 3));
            const loadThen = median(series.slice(0, third)
              .map((x) => x.topWeight));
            const loadNow = median(series.slice(-third)
              .map((x) => x.topWeight));
            if (Math.abs(loadNow - loadThen) >= 5)
              loadChange = { loadThenKg: loadThen, loadNowKg: loadNow,
                deltaKg: +(loadNow - loadThen).toFixed(1) };
          }
          const unit = kind === "duration" ? "s" : kind === "distance"
            ? "m" : kind === "load-distance" ? "kg·m" : "reps";
          const label = kind === "duration" ? "best duration"
            : kind === "distance" ? "best distance"
            : kind === "load-distance" ? "best load×distance"
            : "best reps";
          return finish(series, null, { kind, unit, label,
            sessionsTotal: sessRows.length, sessionsJudged: series.length,
            kindSessions, loadChange,
            withheldReason: loadChange
              ? `Logged load changed ${loadChange.loadThenKg} → ${loadChange.loadNowKg} kg across this history — ${label} at a different load is not the same test, so the verdict is withheld rather than calling harder work a stall (or easier work progress). Judge each load era separately.` : null });
        }
      }
      return finish(build(raw), null);
    }
    const bw = cleanBodyweight(bodyweight);
    const topAdded = raw.map((r) =>
      Math.max(...r.sets.map((s) => s.weightKg)));
    if (!bw.length) {
      // No bodyweight log at all: a consistently weighted lift can
      // still be judged on added load IF the stable-bodyweight
      // assumption is named; bodyweight-only/assisted cannot.
      const weighted = raw.length && topAdded.every((a) => a > 0);
      if (!weighted) return finish([], { mode: "withheld-no-bodyweight",
        sessionsTotal: raw.length, sessionsCovered: 0 });
      return finish(build(raw), { mode: "added-only",
        sessionsTotal: raw.length, sessionsCovered: 0 });
    }
    const covered = raw.map((r) => ({ ...r, bwKg: bodyweightAt(bw, r.t) }));
    const coveredRows = covered.filter((r) => r.bwKg != null);
    const lastCovered = covered.length &&
      covered[covered.length - 1].bwKg != null;
    if (!lastCovered || coveredRows.length < raw.length * 0.5)
      return finish([], { mode: "withheld-stale-bodyweight",
        sessionsTotal: raw.length, sessionsCovered: coveredRows.length });
    // Added-vs-total logging switch: +20 kg era, then 100 kg era at
    // 80 kg bodyweight is the SAME total load logged the other way.
    // Detect an abrupt sustained jump to ~bodyweight+previous added
    // (or the reverse) and normalise; a flat elite +70 kg with no
    // jump is added load, never reinterpreted.
    let switchAt = null, switchDir = null;
    const tops = coveredRows.map((r) =>
      Math.max(...r.sets.map((s) => s.weightKg)));
    for (let i = 3; i <= coveredRows.length - 3 && switchAt == null; i++) {
      const bwI = coveredRows[i].bwKg;
      const prev = median(tops.slice(i - 3, i));
      const next = median(tops.slice(i, i + 3));
      if (prev < bwI * 0.6 && next >= bwI * 0.85 &&
          next - prev >= bwI * 0.5 &&
          Math.abs((next - bwI) - prev) <= Math.max(10, bwI * 0.15)) {
        switchAt = i; switchDir = "added-to-total";
      } else if (prev >= bwI * 0.85 && next < bwI * 0.6 &&
          prev - next >= bwI * 0.5 &&
          Math.abs((prev - bwI) - next) <= Math.max(10, bwI * 0.15)) {
        switchAt = i; switchDir = "total-to-added";
      }
    }
    const rows = coveredRows.map((r, i) => {
      const totalEra = switchAt != null &&
        (switchDir === "added-to-total" ? i >= switchAt : i < switchAt);
      return { ...r, sets: r.sets.map((s) => ({ ...s,
        addedKg: totalEra && s.weightKg > r.bwKg * 0.6
          ? s.weightKg - r.bwKg : s.weightKg })) };
    });
    const series = build(rows);
    const medAdded = median(series.map((p) => p.addedKg));
    const medBw = median(series.map((p) => p.bodyweightKg));
    return finish(series, { mode: "total",
      sessionsTotal: raw.length, sessionsCovered: coveredRows.length,
      bodyweightThenKg: series.length ? series[0].bodyweightKg : null,
      bodyweightNowKg: series.length
        ? series[series.length - 1].bodyweightKg : null,
      loggingSwitch: switchAt != null
        ? { date: coveredRows[switchAt].date, direction: switchDir } : null,
      // Added load near/above bodyweight is elite-or-total-logging;
      // the verdict stands either way, the PR level may not — named.
      addedAmbiguity: medBw > 0 && medAdded >= medBw * 0.85 });
  }
  function liftSeries(workouts, name, key, bodyweight) {
    return liftSeriesMeta(workouts, name, key, bodyweight).series;
  }

  // Isolated extreme sessions are mislogs (extra zero, lbs typed as kg,
  // 10 for 100), not PRs or collapses. A point far from the median with no
  // neighbour corroborating it is excluded and REPORTED, never silently
  // used. Genuine progress corroborates itself week over week.
  function excludeSuspects(series) {
    if (series.length < 6) return { clean: series, excluded: [] };
    const med = median(series.map((p) => p.best));
    const excluded = series.filter((p) =>
      (p.best > med * 1.4 || p.best < med * 0.55) &&
      !series.some((q) => q !== p && Math.abs(q.best - p.best) <= p.best * 0.15));
    return { clean: series.filter((p) => !excluded.includes(p)), excluded };
  }

  // Sustained unmarked kg/lb unit switch (v0.23, sisir9): the lifter
  // flips the app unit mid-history and the export carries lb VALUES
  // in a kg column (or reverse) — a level step of almost exactly
  // 2.20462x (or 0.45359x) between two stable eras. That is not a
  // PR and not a collapse; any stall verdict across it is fiction.
  // Calibrated abstention: verdict withheld, switch date/ratio/era
  // levels named, no diagnosis/proposal. Guards against false
  // abstention: >=3 sessions per era (one session is a mislog,
  // handled above), era stability (>=75% of points within 15% of
  // the era median), an ABRUPT adjacent-session step whose own
  // ratio sits within 6% of the unit ratio (gradual progress
  // crossing 2.2x over months is training, not units; a 2.0x
  // per-hand/total change is 9.3% off the unit ratio and does not
  // trigger it, nor does a 1.4x equipment jump). Local 4-session
  // windows, not whole-era medians: a lifter progressing INTO the
  // switch (or switching back) dilutes whole-era ratios below
  // detection — the step itself is the signal, windows corroborate.
  const LB_PER_KG = 2.2046226218;
  function detectUnitSwitch(series) {
    if (!series || series.length < 6) return null;
    const unitErr = (r) => Math.min(Math.abs(r / LB_PER_KG - 1),
      Math.abs(r * LB_PER_KG - 1));
    const stable = (pts, med) => med > 0 &&
      pts.filter((p) => Math.abs(p.best / med - 1) <= 0.15).length >=
        Math.ceil(pts.length * 0.75);
    let best = null;
    for (let i = 3; i <= series.length - 3; i++) {
      const step = series[i].best / series[i - 1].best;
      const err = unitErr(step);
      if (err > 0.06) continue; // abrupt step at the unit ratio
      const before = series.slice(Math.max(0, i - 4), i);
      const after = series.slice(i, i + 4);
      const medB = median(before.map((p) => p.best));
      const medA = median(after.map((p) => p.best));
      if (!(medB > 0) || !(medA > 0)) continue;
      const ratio = medA / medB;
      if (unitErr(ratio) > 0.12) continue; // windows corroborate
      if ((step > 1) !== (ratio > 1)) continue;
      if (!stable(before, medB) || !stable(after, medA)) continue;
      if (!best || err < best.err)
        best = { err, date: series[i].date, ratio: +ratio.toFixed(3),
          beforeKg: +medB.toFixed(1), afterKg: +medA.toFixed(1),
          direction: ratio > 1 ? "kg-values-to-lb-values"
            : "lb-values-to-kg-values" };
    }
    if (!best) return null;
    const { err, ...out } = best;
    return out;
  }

  function muscleSetsPerWeek(workouts, muscle, fromT, toT) {
    let sets = 0;
    for (const w of workouts || []) {
      const t = d(w.date); if (t <= fromT || t > toT) continue; // (from, to] — no boundary double-count
      for (const ex of w.exercises || [])
        if (ex.muscle === muscle) sets += (ex.sets || []).filter(hardSet).length;
    }
    return sets / Math.max(1, weeksBetween(fromT, toT));
  }

  // Weekly hard-set matrix per muscle (last `weeks` buckets ending at lastT).
  function muscleHeatmap(workouts, weeks = 8) {
    const all = (workouts || []).filter((w) => (w.exercises || []).length);
    if (!all.length) return { muscles: [], weeks };
    const lastT = Math.max(...all.map((w) => d(w.date)));
    const byMuscle = {};
    for (const w of all) {
      const idx = weeks - 1 - Math.floor(weeksBetween(d(w.date), lastT));
      if (idx < 0 || idx >= weeks) continue;
      for (const ex of w.exercises) {
        if (!ex.muscle) continue;
        byMuscle[ex.muscle] = byMuscle[ex.muscle] || Array(weeks).fill(0);
        byMuscle[ex.muscle][idx] += (ex.sets || []).filter(hardSet).length;
      }
    }
    return {
      weeks,
      muscles: Object.entries(byMuscle)
        .map(([muscle, cells]) => ({ muscle, cells, avg: cells.reduce((a, b) => a + b, 0) / weeks }))
        .sort((a, b) => b.avg - a.avg),
    };
  }

  // date -> hard sets for one muscle, sorted; sliding-window friendly.
  function muscleDailySets(workouts, muscle) {
    const byDate = new Map();
    for (const w of workouts || []) for (const ex of w.exercises || [])
      if (ex.muscle === muscle)
        byDate.set(w.date, (byDate.get(w.date) || 0) + (ex.sets || []).filter(hardSet).length);
    return [...byDate.entries()].map(([date, sets]) => ({ date, t: d(date), sets }))
      .filter((x) => x.sets > 0).sort((a, b) => a.t - b.t);
  }
  // Best 6-week block this muscle ever had (personal benchmark, not a
  // population norm): "you once sustained 14 sets/wk; now 6".
  function bestMuscleBlock(workouts, muscle) {
    const days = muscleDailySets(workouts, muscle);
    if (!days.length) return null;
    let best = null, lo = 0, sum = 0;
    for (let hi = 0; hi < days.length; hi++) {
      sum += days[hi].sets;
      while (days[hi].t - days[lo].t >= 42 * DAY) { sum -= days[lo].sets; lo++; }
      const perWeek = sum / 6;
      if (!best || perWeek > best.setsPerWeek)
        best = { setsPerWeek: perWeek, endDate: days[hi].date };
    }
    return best;
  }

  // When did muscle volume actually change? Weekly buckets from the first
  // logged day; first bucket crossing the threshold that the next bucket
  // confirms (one light week is a holiday, not a volume drop). This date
  // is what lets timing be graded against stall onset.
  function volumeChangeDate(workouts, muscle, baselinePerWeek, direction) {
    const days = muscleDailySets(workouts, muscle);
    if (!days.length || !(baselinePerWeek > 0)) return null;
    const t0 = days[0].t, buckets = [];
    for (const x of days) {
      const idx = Math.floor((x.t - t0) / (7 * DAY));
      buckets[idx] = (buckets[idx] || 0) + x.sets;
    }
    const crosses = direction === "down"
      ? (v) => v <= baselinePerWeek * 0.75
      : (v) => v >= baselinePerWeek * 1.25;
    for (let i = 1; i < buckets.length; i++) {
      const v = buckets[i] || 0, next = buckets[i + 1];
      if (crosses(v) && (next == null || crosses(next)))
        return new Date(t0 + i * 7 * DAY).toISOString().slice(0, 10);
    }
    return null;
  }
  // First bodyweight reading ≥0.5 kg below the window's first reading that
  // is not immediately regained — the fall's start, not the window's start.
  function bodyweightFallStart(bw) {
    if (!bw || bw.length < 2) return null;
    const startKg = bw[0].kg;
    for (let i = 1; i < bw.length; i++)
      if (bw[i].kg <= startKg - 0.5 &&
          (i === bw.length - 1 || bw[i + 1].kg <= startKg - 0.25))
        return bw[i].date;
    return bw[bw.length - 1].date;
  }


  // Recovery spacing: does performance depend on days since the last
  // session of this lift? Ratio to the best of the previous 4 sessions
  // localises the comparison (a climbing lift's early sessions are not
  // "under-rested", they are just early). Short rest <=3d vs long >=5d;
  // 4d is neither. Needs 3+ sessions each side before it says anything.
  function spacingSignal(series) {
    const rows = [];
    for (let i = 1; i < series.length; i++) {
      const prior = series.slice(Math.max(0, i - 4), i);
      const priorBest = Math.max(...prior.map((p) => p.best));
      rows.push({ gapDays: (series[i].t - series[i - 1].t) / DAY,
        ratio: priorBest > 0 ? series[i].best / priorBest : 1 });
    }
    const grp = (xs) => ({ n: xs.length,
      medianRatio: xs.length ? median(xs.map((r) => r.ratio)) : null });
    const shortRest = grp(rows.filter((r) => r.gapDays <= 3));
    const longRest = grp(rows.filter((r) => r.gapDays >= 5));
    const enough = shortRest.n >= 3 && longRest.n >= 3;
    return { shortRest, longRest,
      gapPct: enough ? (longRest.medianRatio - shortRest.medianRatio) * 100 : null };
  }

  // Session order / pre-fatigue (v0.12, panel pick A): a lift can look
  // stalled because the MEASUREMENT changed — it slid later in the workout,
  // behind same-muscle work, so every top set is tested pre-fatigued.
  // Dashboards aggregate weekly volume and miss this intra-session
  // confounder entirely. Weighted preceding sets: same muscle = 1,
  // synergist group = 0.5, unrelated = 0 (rule exposed, not hidden).
  // Order is the recorded exercise order; where workouts are logged solo
  // or order is absent, coverage is graded and the cause REFUSES to fire —
  // an invented slot is worse than no cause.
  const SYNERGY = [
    ["chest", "shoulders", "triceps"], ["back", "biceps", "forearms"],
    ["legs", "glutes", "hamstrings", "quadriceps", "quads", "calves"],
  ];
  function overlapWeight(muscle, other) {
    const a = String(muscle || "").toLowerCase(), b = String(other || "").toLowerCase();
    if (!a || !b) return 0;
    if (a === b) return 1;
    return SYNERGY.some((g) => g.includes(a) && g.includes(b)) ? 0.5 : 0;
  }
  function sessionOrderSignal(workouts, name, muscle, key, series) {
    const want = key || nameKey(name);
    const byDate = new Map();
    for (const w of workouts || []) {
      const exs = w.exercises || [];
      const idx = exs.findIndex((ex) => liftKey(ex) === want);
      if (idx < 0 || byDate.has(w.date)) continue; // first slot of the day
      let preSame = 0, preWeighted = 0, preTotal = 0;
      for (const ex of exs.slice(0, idx)) {
        const sets = (ex.sets || []).filter(hardSet).length;
        preTotal += sets;
        if (ex.muscle === muscle) preSame += sets;
        preWeighted += sets * overlapWeight(muscle, ex.muscle);
      }
      byDate.set(w.date, { date: w.date, t: d(w.date), slot: idx,
        exercisesInSession: exs.length, preSameSets: preSame,
        preFatigueSets: +preWeighted.toFixed(1), preTotalSets: preTotal,
        precededBy: exs.slice(0, idx).map((ex) => ex.name) });
    }
    const rows = [...byDate.values()].sort((a, b) => a.t - b.t);
    const covered = rows.filter((r) => r.exercisesInSession >= 2);
    const coverage = rows.length ? covered.length / rows.length : 0;
    const base = { rows, coverage: +coverage.toFixed(2),
      coveredSessions: covered.length, totalSessions: rows.length };
    if (covered.length < 6 || coverage < 0.6)
      return { ...base, status: "insufficient-ordering-data",
        detail: `Exercise order is only meaningful in ${covered.length}/${rows.length} sessions (multi-exercise workouts) — session-order pre-fatigue cannot be judged from this log, so Stallpoint does not claim it.` };
    const lastT = rows[rows.length - 1].t;
    const recentRows = covered.filter((r) => r.t > lastT - 42 * DAY);
    // SISIR30: prior = earliest covered block, not the fixed 6-12wk-ago
    // window - a reorder 8+ weeks ago fills BOTH fixed windows and hid
    // itself (same anchoring flaw the volume-spike reference fixed in
    // v0.17; cause-specificity controls exposed it: order lead 17/24).
    const priorRows = covered.filter((r) => r.t <= lastT - 42 * DAY).slice(0, 6);
    if (recentRows.length < 3 || priorRows.length < 3)
      return { ...base, status: "insufficient-ordering-data",
        detail: `Only ${priorRows.length} covered session(s) before and ${recentRows.length} in the last 6 weeks — too few to compare session order then vs now.` };
    const med = (rs, f) => median(rs.map(f));
    const slotBefore = med(priorRows, (r) => r.slot), slotNow = med(recentRows, (r) => r.slot);
    const preBefore = med(priorRows, (r) => r.preFatigueSets);
    const preNow = med(recentRows, (r) => r.preFatigueSets);
    // Performance by pre-fatigue, localised like spacingSignal: each
    // session vs the best of its previous 4, so a climbing lift's early
    // sessions are not misread. Low <=2 weighted sets before, high >=4.
    const bestByDate = new Map((series || []).map((p) => [p.date, p.best]));
    const perf = [];
    const dated = covered.filter((r) => bestByDate.has(r.date));
    for (let i = 1; i < dated.length; i++) {
      const priorBest = Math.max(...dated.slice(Math.max(0, i - 4), i)
        .map((r) => bestByDate.get(r.date)));
      if (priorBest > 0) perf.push({ pre: dated[i].preFatigueSets,
        ratio: bestByDate.get(dated[i].date) / priorBest });
    }
    const grp = (xs) => ({ n: xs.length,
      medianRatio: xs.length ? median(xs.map((x) => x.ratio)) : null });
    const lowPre = grp(perf.filter((x) => x.pre <= 2));
    const highPre = grp(perf.filter((x) => x.pre >= 4));
    const perfGapPct = lowPre.n >= 3 && highPre.n >= 3
      ? (lowPre.medianRatio - highPre.medianRatio) * 100 : null;
    let sinceDate = null;
    for (let i = 0; i + 1 < covered.length; i++)
      if (covered[i].slot >= 2 && covered[i].preFatigueSets >= 4 &&
          covered[i + 1].slot >= 2 && covered[i + 1].preFatigueSets >= 4) {
        sinceDate = covered[i].date; break;
      }
    const changed = (slotNow - slotBefore >= 1.5 && preNow - preBefore >= 2) ||
      preNow - preBefore >= 4 || slotNow - slotBefore >= 2;
    return { ...base, status: changed ? "moved-later" : "stable",
      slotBefore, slotNow, preFatigueBefore: preBefore, preFatigueNow: preNow,
      lowPre, highPre, perfGapPct, sinceDate,
      precededByNow: [...new Set(recentRows.flatMap((r) => r.precededBy))].slice(0, 3) };
  }

  // Phase comparison — "last time it worked" vs now. Split at stall onset
  // (fallback: near-PR date, then series midpoint) and compare the
  // conditions, not just the outcome: muscle volume, lift frequency,
  // session spacing, bodyweight drift, top-set reps. A stall where every
  // row looks the same is itself a finding (Sample H) and is said aloud.
  function phaseComparison(workouts, name, muscle, series, splitT, bw) {
    const before = series.filter((p) => p.t < splitT);
    const after = series.filter((p) => p.t >= splitT);
    if (before.length < 3 || after.length < 3) return null;
    const daily = muscleDailySets(workouts, muscle);
    const setsPerWeek = (fromT, toT) => {
      const sets = daily.filter((x) => x.t >= fromT && x.t <= toT)
        .reduce((a, x) => a + x.sets, 0);
      return sets / Math.max(1, (toT - fromT) / (7 * DAY));
    };
    const spanWk = (pts) => Math.max(1, weeksBetween(pts[0].t, pts[pts.length - 1].t));
    const medGap = (pts) => pts.length > 1
      ? median(pts.slice(1).map((p, i) => (p.t - pts[i].t) / DAY)) : null;
    const bwSlope = (fromT, toT) => {
      const pts = (bw || []).filter((p) => d(p.date) >= fromT && d(p.date) <= toT);
      return pts.length >= 2
        ? (pts[pts.length - 1].kg - pts[0].kg) / Math.max(1, weeksBetween(d(pts[0].date), d(pts[pts.length - 1].date)))
        : null;
    };
    const rows = [];
    const add = (metric, b, a, unit, notable) => {
      if (b == null || a == null) return;
      rows.push({ metric, before: +b.toFixed(2), after: +a.toFixed(2), unit, notable: !!notable });
    };
    const volB = setsPerWeek(before[0].t, splitT - DAY);
    const volA = setsPerWeek(splitT, after[after.length - 1].t);
    add(`${muscle} hard sets/week`, volB, volA, "sets/wk",
      Math.abs(volA - volB) >= 1 && (volB === 0 || Math.abs(volA / volB - 1) >= 0.25));
    const freqB = before.length / spanWk(before), freqA = after.length / spanWk(after);
    add(`${name} sessions/week`, freqB, freqA, "/wk",
      freqB > 0 && Math.abs(freqA / freqB - 1) >= 0.3);
    const gapB = medGap(before), gapA = medGap(after);
    add("Median days between sessions", gapB, gapA, "days",
      gapB != null && gapA != null && Math.abs(gapA - gapB) >= 2);
    const bwB = bwSlope(before[0].t, splitT - DAY), bwA = bwSlope(splitT, after[after.length - 1].t);
    add("Bodyweight drift", bwB, bwA, "kg/wk",
      bwB != null && bwA != null && Math.abs(bwA - bwB) >= 0.15);
    const repsB = median(before.map((p) => p.topReps)), repsA = median(after.map((p) => p.topReps));
    add("Top-set reps (median)", repsB, repsA, "reps", Math.abs(repsA - repsB) >= 2);
    const notable = rows.filter((r) => r.notable);
    const fmtRow = (r) => `${r.metric} ${r.before} → ${r.after} ${r.unit}`;
    return { splitDate: new Date(splitT).toISOString().slice(0, 10), rows,
      summary: notable.length
        ? `What changed when it stopped working: ${notable.map(fmtRow).join("; ")}.`
        : "No condition changed when it stopped working — volume, frequency, spacing, bodyweight and reps look much the same as when it climbed. Whatever limits it now was already true then (and may only bite at today's load), or it lives in the blind spots." };
  }

  function exerciseNamesForMuscle(workouts, muscle, fromT, toT) {
    const names = new Set();
    for (const w of workouts || []) {
      const t = d(w.date); if (t < fromT || t > toT) continue;
      for (const ex of w.exercises || []) if (ex.muscle === muscle) names.add(ex.name);
    }
    return names;
  }

  const STRENGTH_SCORE = { strong: 3, moderate: 2, weak: 1 };

  function buildNextBlock(ctx) {
    const { name, muscle, evidence, volume, recentTopWeight, verdict, pr, medianGapDays, stale, staleDays } = ctx;
    const equipment = ctx.equipment || equipmentFor(name);
    const isBarbell = equipment === "barbell";
    const has = (c) => evidence.some((e) => e.cause === c);
    const fatigue = has("Volume spike / fatigue") || has("No deload in 8+ weeks");
    const gap = has("Training gap");
    const volumeDropped = volume.before > volume.now * 1.25 && volume.before >= 10;
    const targetSets = fatigue
      ? Math.max(8, Math.round(volume.now * 0.6))
      : volumeDropped
        ? Math.round(volume.before) // restore what was lost, not the shrunken now
        : volume.now < 10
          ? Math.max(12, Math.round(volume.before || 12))
          : Math.round(volume.now);
    // Bodyweight lifts (v0.24): loads below are ADDED load (negative =
    // assistance); total load = bodyweight + added. Prescribing the
    // total (90 kg) as added load would be a dangerous misread.
    const isBw = equipment === "bodyweight" && ctx.totalLoad;
    const base = isBw ? (recentTopWeight ?? 0) : (recentTopWeight || 60);
    const startPct = stale ? 0.85 : gap ? 0.85 : fatigue ? 0.9 : 1.0; // dormant account ramps back, never resumes at the old top weight
    const inc = isBw ? 1.25
      : !isBarbell ? Math.max(0.5, Math.round(base * 0.02 * 2) / 2)
      : base >= 100 ? 2.5 : 1.25; // stack/dumbbell steps are smaller than plate jumps
    const weeks = [0, 1, 2, 3].map((i) => {
      const deload = i === 3;
      const heavyKg = isBw
        ? roundToPlate(base + (stale || gap ? -5 : 0) +
            (deload ? -inc * 2 : inc * i))
        : roundToPlate(base * startPct + (deload ? -inc * 2 : inc * i));
      const volKg = isBw ? roundToPlate(heavyKg - 5)
        : roundToPlate(heavyKg * 0.72);
      return {
        week: i + 1,
        focus: deload ? "Deload — keep the groove, drop the fatigue"
          : i === 0 && gap ? "Ramp back — leave 3 reps in reserve"
          : i === 2 ? "Push week — top set at RPE 8–9" : "Build",
        heavy: { sets: deload ? 2 : 3, reps: "3–5", loadKg: heavyKg,
          ...(isBw ? { addedKg: heavyKg,
            totalLoadKg: roundToPlate(heavyKg + ctx.totalLoad.bodyweightNowKg) } : {}),
          platesPerSide: isBarbell ? plateBreakdown(heavyKg).perSide : [] },
        volumeDay: { sets: deload ? 2 : 3, reps: "8–12", loadKg: volKg,
          ...(isBw ? { addedKg: volKg,
            totalLoadKg: roundToPlate(volKg + ctx.totalLoad.bodyweightNowKg) } : {}),
          platesPerSide: isBarbell ? plateBreakdown(volKg).perSide : [] },
        targetMuscleSets: deload ? Math.round(targetSets * 0.55) : targetSets,
      };
    });
    const changes = [
      ...(stale ? [{ id: "return-ramp",
        label: `Ramp back from 85% — last session was ${Math.round((staleDays || 0) / 7)} weeks ago`,
        detail: "The autopsy describes the old block; the first two weeks back are re-entry, not a test of the diagnosis." }] : []),
      { id: "volume", label: fatigue
          ? `Cut ${muscle} to ~${targetSets} hard sets/week for one block`
          : `Set ${muscle} volume to ~${targetSets} hard sets/week`,
        detail: `Currently ${volume.now.toFixed(1)}/week (was ${volume.before.toFixed(1)}).` },
      { id: "split", label: `Two ${name} exposures: heavy 3–5 + volume 8–12`,
        detail: isBw
          ? `Heavy starts at ${weeks[0].heavy.loadKg >= 0 ? "+" : ""}${weeks[0].heavy.loadKg} kg added load (total ~${weeks[0].heavy.totalLoadKg} kg at current bodyweight), +${inc} kg/week if top set hits 5 reps. Log bodyweight weekly — the verdict is on total load.`
          : `Heavy starts at ${weeks[0].heavy.loadKg} kg, +${inc} kg/week if top set hits 5 reps.` },
      { id: "deload", label: "Deload in week 4, retest e1RM in week 5",
        detail: "The retest is the decision point: PR or the diagnosis was wrong." },
    ];
    if (has("Session-order pre-fatigue")) {
      const orderChange = { id: "order",
        label: `Train ${name} first in the session again for 4 weeks`,
        detail: "Same loads, same weekly volume — only the slot changes, so the week-5 retest can attribute any movement to measurement conditions." };
      if (evidence[0] && evidence[0].cause === "Session-order pre-fatigue")
        changes.unshift(orderChange); else changes.push(orderChange);
    }
    if (has("Sessions too close together"))
      changes.push({ id: "spacing", label: `Space ${name} sessions 72h+ apart for 4 weeks`,
        detail: "Same weekly work, recovered between exposures — the diagnosis is timing, so the change is timing." });
    if (has("Rep-range monotony") || has("Intensity monotony"))
      changes.push({ id: "variation", label: "Add one variation angle (pause / tempo / close-grip equivalent)",
        detail: "Same pattern, new stimulus — replaces one volume-day slot, not added on top." });
    if (has("Bodyweight falling") || has("Bodyweight loss offset added load"))
      changes.push({ id: "energy", label: "Eat at maintenance or a slight surplus during the block",
        detail: "Chasing a PR in a deficit is fighting the diagnosis, not the lift." });
    if (has("Exercise rotation churn"))
      changes.push({ id: "stability", label: `Freeze ${muscle} exercise selection for 4 weeks`,
        detail: "You cannot measure progression on a moving target." });
    if (has("Inconsistent performance"))
      changes.push({ id: "consistency", label: "Standardise the top-set test for 4 weeks",
        detail: "Same warm-up, same slot in the session, log RPE every time — first find out whether the good weeks are repeatable before adding load." });
    const w1Heavy = weeks[0].heavy.loadKg;
    const warmup = isBw ? [
      { label: "Assisted / feet-supported", loadKg: roundToPlate(w1Heavy - 15), reps: 5 },
      { label: "Bodyweight only", loadKg: Math.min(0, roundToPlate(w1Heavy - 7.5)), reps: 3 },
    ].filter((x, i, a) => x.loadKg < w1Heavy &&
        a.findIndex((y) => y.loadKg === x.loadKg) === i)
    : [
      ...(isBarbell ? [{ label: "Bar", loadKg: 20, reps: 8 }] : []),
      { label: "50%", loadKg: roundToPlate(w1Heavy * 0.5), reps: 5 },
      { label: "70%", loadKg: roundToPlate(w1Heavy * 0.7), reps: 3 },
      { label: "85%", loadKg: roundToPlate(w1Heavy * 0.85), reps: 1 },
    ].filter((x, i, a) => x.loadKg < w1Heavy && a.findIndex((y) => y.loadKg === x.loadKg) === i);
    // Week-5 retest: concrete attempts against the old PR, so "did it work"
    // is a number, not a feeling.
    const prBase = pr || w1Heavy * 1.15;
    const retest = {
      week: 5,
      attemptsKg: [0.9, 0.97, 1.02].map((f) => roundToPlate(prBase * f)),
      success: `Top attempt above ${prBase.toFixed(1)} kg ${isBw ? "total-load " : ""}e1RM = block worked; ` +
        `at or below = leading diagnosis was wrong, re-run the autopsy.`,
    };
    // The actionable decision, at next-session grain (Insight axis asks
    // for the next session, not just the next block): exact loads, the
    // stop rule, and what to log so the retest can judge the diagnosis.
    const nextSession = {
      typicalGapDays: medianGapDays ? Math.round(medianGapDays) : null,
      warmup,
      topSet: { sets: weeks[0].heavy.sets, reps: weeks[0].heavy.reps,
        loadKg: weeks[0].heavy.loadKg, platesPerSide: weeks[0].heavy.platesPerSide,
        ...(isBw ? { addedKg: weeks[0].heavy.addedKg,
          totalLoadKg: weeks[0].heavy.totalLoadKg } : {}) },
      backoff: { sets: weeks[0].volumeDay.sets, reps: weeks[0].volumeDay.reps,
        loadKg: weeks[0].volumeDay.loadKg,
        ...(isBw ? { addedKg: weeks[0].volumeDay.addedKg,
          totalLoadKg: weeks[0].volumeDay.totalLoadKg } : {}) },
      stopRule: "Stop a set at RPE 9 or form breakdown, whichever comes first — grind reps teach nothing the log can use.",
      logRule: isBw
        ? "Log bodyweight weekly and added load every session: total load is the measurement, and week 5 is judged on it."
        : "Log RPE on the top set: it feeds the e1RM estimate and makes week 5 a measurement, not an opinion.",
    };
    // Falsification: what the world looks like if the leading diagnosis
    // is right, stated BEFORE the block runs — so week 5 can prove the
    // autopsy wrong, not just fail to prove it right.
    const lead = evidence[0];
    const falsification = lead ? {
      leadingCause: lead.cause,
      prediction: `If "${lead.cause}" is the limiter, fixing it should move the week-5 retest above ${prBase.toFixed(1)} kg e1RM.`,
      ifWrong: "Retest at or below the old PR means the leading cause was wrong or insufficient — re-run the autopsy; do not repeat the same block louder.",
    } : { leadingCause: null,
      prediction: "No cause is visible in this data, so the block is an experiment: one variable family, retest in week 5.",
      ifWrong: "A flat retest narrows the search to the blind spots (sleep, stress, technique, pain)." };
    return {
      equipment,
      title: `Next block for ${name} (4 weeks)`,
      nextSession, falsification,
      warmup, retest,
      rationale: stale
        ? "Dormant account: re-enter at 85%, rebuild the groove for two weeks, then the block (and its retest) means something."
        : verdict === "regressing"
        ? "Performance is going backwards — first stop the slide, then rebuild."
        : "One variable family at a time, with a retest date attached.",
      weeks, changes,
      decisionRules: [
        "Top set hits 5 reps at RPE ≤8 → add the increment next week.",
        "Top set misses 3 reps twice in a row → repeat the week, do not add load.",
        "Week-5 retest below the old PR → the leading cause was wrong; re-run the autopsy.",
      ],
    };
  }

  // Metric next block (v0.29, sisir15): a stalled plank/carry/push-up/
  // sled was judged, then dead-ended — proposal null, experiment null,
  // while stalled bench got a block. Same one-variable logic in the
  // lift's own unit: submaximal sets ramp toward (never at) the best,
  // week-4 deload, week-5 retest above the old best. Carry holds load
  // and extends distance (heavier-but-shorter is not progress); reps
  // are prescribed as reps, never via an invented bodyweight fraction.
  function buildMetricNextBlock(ctx) {
    const { name, muscle, metric, pr, evidence, medianGapDays, stale,
      staleDays } = ctx;
    const kind = metric.kind, unit = metric.unit;
    const roundStep = kind === "duration" ? 5 : kind === "reps" ? 1
      : kind === "distance" ? 2 : 10;
    const rnd = (v) => Math.max(roundStep,
      Math.round(v / roundStep) * roundStep);
    const pcts = kind === "reps" ? [0.6, 0.65, 0.72, 0.5]
      : kind === "distance" || kind === "load-distance"
      ? [0.65, 0.75, 0.85, 0.5] : [0.7, 0.75, 0.82, 0.55];
    // Targets ramp from the CURRENT level, not the old PR: a regressing
    // hang at 30 s prescribed 82% of its 60 s PR is unreachable fiction.
    const baseValue = Math.min(pr, ctx.recentLevel || pr);
    const loadKg = kind === "load-distance"
      ? Math.round((ctx.recentLoadKg || 0) * 2) / 2 : null;
    const baseDist = kind === "load-distance"
      ? (ctx.recentDistanceM || (loadKg ? pr / loadKg : pr)) : null;
    const weeks = pcts.map((pct, i) => {
      const deload = i === 3;
      const effPct = stale && i < 2 ? pct - 0.15 : pct;
      let value, label;
      if (kind === "load-distance") {
        const distM = Math.max(2, Math.round(baseDist * effPct / 2) * 2);
        value = Math.round(loadKg * distM);
        label = `${deload ? 3 : 4} × ${distM} m @ ${loadKg} kg (${value} kg·m)`;
        return { week: i + 1,
          focus: deload ? "Deload — same load, short distance"
            : i === 0 && stale ? "Ramp back — leave distance in reserve"
            : i === 2 ? "Push week — longest submax carries" : "Build",
          target: { sets: deload ? 3 : 4, value, unit, loadKg,
            distanceM: distM, label },
          targetMuscleSets: deload ? 6 : 10 };
      }
      value = rnd(baseValue * effPct);
      if (!deload && value >= baseValue) value = Math.max(roundStep, baseValue - roundStep);
      label = `${deload ? 3 : 4} × ${value} ${unit}`;
      return { week: i + 1,
        focus: deload ? "Deload — keep the groove, drop the fatigue"
          : i === 0 && stale ? "Ramp back — well under the old best"
          : i === 2 ? "Push week — closest to the old best, still submax" : "Build",
        target: { sets: deload ? 3 : 4, value, unit, label },
        targetMuscleSets: deload ? 6 : 10 };
    });
    const attempts = [0.9, 0.97, 1.03].map((f) => {
      const v = rnd(pr * f);
      return f > 1 && v <= pr ? pr + roundStep : v;
    });
    const lead = (evidence || [])[0];
    const changes = [
      { id: "metric-submax",
        label: `Submaximal ${metric.label} sets for 4 weeks (${weeks[0].target.label} → ${weeks[2].target.label})`,
        detail: kind === "load-distance"
          ? `Load held at ${loadKg} kg, distance is the only variable — heavier-but-shorter at the same kg·m is the same work, not progress.`
          : `Stop testing the max every session: build total quality work under the current best (${baseValue} ${unit}), retest once in week 5 against the old best (${pr} ${unit}).` },
      { id: "metric-conditions",
        label: "Same test conditions every session",
        detail: kind === "reps"
          ? "Same variation and range of motion; log bodyweight weekly — reps stay reps, drift is named, never converted."
          : "Same variation, same logged load, same slot in the session — a changed test cannot judge the block." },
      { id: "metric-deload-retest",
        label: `Deload in week 4, retest ${metric.label} in week 5`,
        detail: `Attempts ${attempts.join(" / ")} ${unit}; above ${pr} ${unit} = block worked, at or below = diagnosis wrong.` },
    ];
    return {
      kind: "metric", metricKind: kind, unit, equipment: "metric",
      title: `Next block for ${name} (4 weeks, ${unit})`,
      rationale: stale
        ? `Dormant account: re-enter well under the old best — last session was ${Math.round((staleDays || 0) / 7)} weeks ago, so the first two weeks are a ramp, not a test.`
        : "One variable at a time, in this lift's own unit, with a retest date attached.",
      weeks, changes,
      retest: { week: 5, attempts, unit,
        success: `Top attempt above ${pr} ${unit} ${metric.label} = block worked; at or below = leading diagnosis was wrong, re-run the autopsy.` },
      nextSession: {
        typicalGapDays: medianGapDays ? Math.round(medianGapDays) : null,
        label: weeks[0].target.label,
        sets: weeks[0].target.sets, value: weeks[0].target.value, unit,
        ...(loadKg ? { loadKg } : {}),
        stopRule: kind === "duration"
          ? "Stop a set when position breaks, not when the clock says so — a sagging plank is a different exercise."
          : "Stop a set at form breakdown — grind reps teach nothing the log can use.",
        logRule: `Log every set in ${unit} exactly as performed; week 5 is judged on ${metric.label}, so the log is the measurement.`,
      },
      falsification: lead ? {
        leadingCause: lead.cause,
        prediction: `If "${lead.cause}" is the limiter, fixing it should move the week-5 retest above ${pr} ${unit} ${metric.label}.`,
        ifWrong: "Retest at or below the old best means the leading cause was wrong or insufficient — re-run the autopsy; do not repeat the same block louder.",
      } : { leadingCause: null,
        prediction: `No cause is visible in this data, so the block is an experiment: submaximal work, retest ${metric.label} in week 5.`,
        ifWrong: "A flat retest narrows the search to the blind spots (sleep, stress, technique, pain)." },
      decisionRules: [
        `All sets hit the target with form intact → move to the next week's target.`,
        `Target missed twice in a row → repeat the week, do not push closer to the max.`,
        `Week-5 retest at or below ${pr} ${unit} → the leading cause was wrong; re-run the autopsy.`,
      ],
    };
  }

  function analyseLift(workouts, bodyweight, name, muscle, key, opts = {}) {
    const { series: rawSeriesAll, totalLoad, effortLogging, supersetContext,
      metric, noteContext } = liftSeriesMeta(workouts, name, key, bodyweight);
    // Note-excluded points (deload/transient illness) still prove he
    // trained (gap maths below uses rawSeriesAll) but are not
    // verdict evidence.
    const rawSeries = rawSeriesAll.filter((x) => !x.noteExcluded);
    const unitSwitch = metric ? null : detectUnitSwitch(rawSeries);
    const metricUnit = metric ? metric.unit : "kg";
    const aliases = (opts.aliases && opts.aliases.length) ? opts.aliases : [name];
    const { clean: s, excluded } = excludeSuspects(rawSeries);
    const suspectNote = excluded.length
      ? `${excluded.length} suspect session(s) excluded as probable mislog (${excluded.map((p) => `${p.date}: ${metric ? metric.label : "e1RM"} ${p.best.toFixed(0)} ${metricUnit}`).join(", ")}) — check the log; verdict uses the rest.`
      : null;
    const base = { name, muscle, sessions: s.length, series: s, evidence: [], counterEvidence: [],
      excludedSessions: excluded.length,
      noteExcludedSessions: rawSeriesAll.length - rawSeries.length,
      noteContext: noteContext || null, withheld: null };
    if (s.length < 4) {
      // Bodyweight-only lift (pull-ups): volume counts, e1RM cannot judge.
      const want = key || nameKey(name);
      const bwOnly = s.length === 0 && (workouts || []).some((w) =>
        (w.exercises || []).some((ex) => liftKey(ex) === want &&
          (ex.sets || []).some((x) => hardSet(x) && !(x.weightKg > 0))));
      const tlNote = metric && metric.kind === "mixed"
        ? metric.withheldReason
        : totalLoad && totalLoad.mode === "withheld-stale-bodyweight"
        ? `Bodyweight coverage is stale for this total-load lift (${totalLoad.sessionsCovered}/${totalLoad.sessionsTotal} sessions have a bodyweight reading near them) — total load today is unknown, so no verdict is manufactured. Log bodyweight weekly (or import measurement_data.csv) and re-run.`
        : totalLoad && totalLoad.mode === "withheld-no-bodyweight"
        ? "Bodyweight-only/assisted work with no bodyweight log — total load cannot be computed, so no stall is judged. Log bodyweight weekly (or import measurement_data.csv) and this lift becomes judgeable on total load."
        : null;
      return { ...base, verdict: "insufficient-data", stalled: false, progressing: false,
        withheld: tlNote ? { kind: metric && metric.kind === "mixed" ? "mixed-metric" : "bodyweight-coverage",
          // tlNote already ends with the fix; reason keeps only the why
          // so headline/strip do not print the instruction twice.
          reason: tlNote.replace(/ Log one metric consistently and re-import\.$/, "")
            .replace(/ Log bodyweight weekly \(or import measurement_data\.csv\) and (re-run|this lift becomes judgeable on total load)\.$/, ""),
          fix: metric && metric.kind === "mixed"
            ? "Log one metric consistently and re-import."
            : "Log bodyweight weekly (or import measurement_data.csv) and re-run." } : null,
        evidence: [], counterEvidence: [], confounders: [], forecast: null, bestBlock: null,
        onset: null, robustness: null, relativeStrength: null, consistency: null, timeline: [],
        phaseComparison: null, spacing: null, sessionOrder: null, watchTrigger: null, rpeCoverage: null,
        stale: false, daysSinceLastSession: null,
        dataQuality: { score: Math.round((s.length / 4) * 40), label: "too sparse to judge",
          notes: [tlNote || (bwOnly
            ? "Bodyweight-only work with too few comparable sessions to judge yet — volume is counted."
            : `Only ${s.length} logged session(s) — Stallpoint needs 4+ before it will call a stall.`),
            ...(suspectNote ? [suspectNote] : [])] },
        totalLoad, effortLogging, supersetContext, metric: metric || null,
        noteContext: noteContext || null,
        blindSpots: blindSpots(noteContext), proposal: null };
    }
    const lastT = s[s.length - 1].t, firstT = s[0].t;
    const recent = s.filter((p) => p.t >= lastT - 42 * DAY);
    const prior = s.filter((p) => p.t < lastT - 42 * DAY && p.t >= lastT - 84 * DAY);
    const pr = Math.max(...s.map((p) => p.best));
    // First time within 0.5% of today's PR — repeating the same top weight
    // for weeks is a stall, not a fresh PR (v0 bug, caught by tests).
    // Corroborated PR level: one lucky day (+noise) must not reset the
    // stall clock. The clock starts when the lifter first reached a level
    // they have since repeated (2nd-best session), not the raw max.
    const sortedBest = s.map((p) => p.best).sort((a, b) => b - a);
    const prLevel = sortedBest.length > 1 ? sortedBest[1] : pr;
    const prPoint = s.find((p) => p.best >= prLevel * 0.995);
    const weeksSincePR = weeksBetween(prPoint.t, lastT);
    const slope = slopePerWeek(recent.map((p) => ({ t: p.t, y: p.best })));
    const robustSlope = robustSlopePerWeek(recent.map((p) => ({ t: p.t, y: p.best })));
    const trend = (slope + robustSlope) / 2;
    const recentBest = Math.max(...recent.map((p) => p.best));
    const volatility = recent.length > 2
      ? Math.sqrt(recent.reduce((a, p) => a + (p.best - recentBest) ** 2, 0) / recent.length) : 0;
    // Relative trend (% of PR/week, gap #3): absolute kg/wk thresholds
    // called a creeping 30 kg lift stalled and a flat 300 kg lift fine.
    const trendPct = pr > 0 ? (trend / pr) * 100 : 0;
    const recentSpanDays = recent.length > 1
      ? (recent[recent.length - 1].t - recent[0].t) / DAY : 0;
    const recentEnough = recent.length >= 3 && recentSpanDays >= 14;
    const rawPrPoint = s.find((p) => p.best >= pr * 0.995);
    const weeksSinceRawPR = weeksBetween(rawPrPoint.t, lastT);
    const regressingRecent = recentEnough && weeksSincePR >= 4 && trendPct <= -0.3 && recentBest <= pr * 1.005;
    // Level gain (v0.18): recent best vs the best level already reached
    // 5+ weeks ago. Monte Carlo failure analysis (8 seed bases) found
    // the biggest miss class was stall-truth called "progressing"
    // (115/1280): a noisy uptick inside a flat era gives a fresh raw PR
    // and a positive 6-week slope while the LEVEL has not moved beyond
    // day-form noise. Progress must beat the old level, not just slope
    // up inside it. Null when history is too short to have an old level.
    const priorBest35 = (() => { const p = s.filter((x) => x.t <= lastT - 35 * DAY);
      return p.length ? Math.max(...p.map((x) => x.best)) : null; })();
    const levelGain = priorBest35 ? recentBest / priorBest35 - 1 : null;
    const levelBeaten = levelGain == null || levelGain > 0.02;
    // A fresh raw PR with a rising trend is progress, whatever the
    // corroborated clock says; a fresh raw PR on a flat trend is one
    // lucky day inside a stall.
    const freshProgress = weeksSinceRawPR < 3 && trendPct > 0.15 && recentBest > prLevel * 1.01 && levelBeaten;
    // Era trend: slope since the corroborated-PR point, not the fixed
    // last-6-weeks window. A stall that began 4 weeks ago leaves the
    // pre-stall climb inside the 6-wk window, and the blended slope
    // reads "slowing/progressing" over a flat era. The question "has
    // this level moved since it was first reached?" is an era question.
    const eraPts = s.filter((p) => p.t >= prPoint.t);
    const eraTrendPct = eraPts.length >= 4 && weeksBetween(eraPts[0].t, lastT) >= 4
      ? ((slopePerWeek(eraPts.map((p)=>({t:p.t,y:p.best}))) + robustSlopePerWeek(eraPts.map((p)=>({t:p.t,y:p.best}))))/2) / pr * 100
      : trendPct;
    // Onset-anchored stall (v0.17): the corroborated-PR clock can be
    // reset by noise touches inside a flat era (the 2nd-best session may
    // sit weeks into the stall), so a lifter flat for 6+ weeks read
    // "unclear/slowing" because weeksSincePR was only 2-3. The segmented
    // onset fit is the other clock: a climb that broke flat 4+ weeks ago
    // (after-slope <=0.15%/wk by construction) with no level beaten
    // since is a stall, whichever clock noticed first. Progressing
    // lifters have no old onset, so this cannot buy false stalls there.
    const earlyOnset = recentEnough ? stallOnset(s) : null;
    // Onset clock at 3.5 weeks (v0.18, was 4): the fit lands on a
    // session, so 3.5wk = 4 flat sessions after the break; ablation
    // across 10 seed bases gained with progressing intact.
    const onsetStall = !!(earlyOnset && earlyOnset.weeksAgo >= 3.5 &&
      recentBest <= pr * 1.005);
    // Regressing must show in the era, not only the last 6 weeks
    // (v0.18): stall-truth was called regressing 103/1280 on a noisy
    // 6-week dip inside a flat era. A real regression declines since
    // the PR point too; a dip that the era does not confirm is a stall.
    // Level-drop requirement (v0.19): slope alone still called
    // stall-truth regressing 69/1600 — a downward slope INSIDE the
    // noise band around the same level is a stall with bad luck, not
    // a regression. Regressing now also requires the typical recent
    // level (last-3 median) materially below the corroborated level
    // (≤98.5%). Mirror route: the onset fit's after-slope can see a
    // regression the era slope dilutes (climb included in era) — onset
    // after-slope ≤−0.35%/wk + last-3 median ≤98% + recent trend down
    // is regressing even when era slope misses −0.3. Ablated together
    // on 10 seed bases; either half alone nets less.
    const last3Median = median(s.slice(-3).map((p) => p.best));
    const onsetAfterPct = earlyOnset && pr > 0
      ? earlyOnset.afterSlopeKgPerWeek / pr * 100 : null;
    const regressing = (regressingRecent && eraTrendPct <= -0.3 &&
        last3Median <= prLevel * 0.985) ||
      !!(recentEnough && trendPct < 0 && onsetAfterPct != null &&
        onsetAfterPct <= -0.35 && earlyOnset.weeksAgo >= 3.5 &&
        last3Median <= prLevel * 0.98);
    // Level clock (v0.18): the level reached 5+ weeks ago has not been
    // beaten by >2% and the era is not demonstrably climbing — that is
    // a stall whichever clock noticed first. A consistent creep (last
    // 5 sessions non-decreasing) is exempt: repeated small gains are
    // progress a level snapshot cannot see, noise touches are not
    // consistent. Ablated: gain 0.5–2.5% / trend caps / prior windows;
    // 2% + era cap + creep guard generalised, progressing unchanged
    // on all 10 seed bases.
    const tail = s.slice(-5);
    const consistentClimb = tail.length >= 4 &&
      tail.every((p, i) => i === 0 || p.best >= tail[i - 1].best) &&
      tail[tail.length - 1].best > tail[0].best;
    const levelStall = recentEnough && levelGain != null &&
      levelGain <= 0.02 && eraTrendPct <= 0.35 && !consistentClimb;
    // Level-age clock (v0.19): how long has the lifter been AT this
    // level? First session within 2% of the corroborated level, still
    // there now (last-3 median within 3%), 6.5+ weeks later — that is a
    // plateau by definition, whatever slope noise inside the era says.
    // Monte Carlo failure analysis (10 seed bases): stall-truth called
    // progressing/unclear/slowing 241/1600 had level age median 5–7wk
    // vs progressing-truth median 2.9wk (p90 4.3). Guards: consistent
    // creep exempt (designed truth), era trend >0.75%/wk exempt (a
    // demonstrably climbing era is not a plateau), and the lifter must
    // still be AT the level — climbing back from below is recovering,
    // not stalled. This clock overrides freshProgress: a fresh noise
    // PR inside a 6.5-week-old level is the stall, not progress.
    const levelAgePoint = s.find((p) => p.best >= prLevel * 0.98);
    const levelAgeWeeks = levelAgePoint ? weeksBetween(levelAgePoint.t, lastT) : 0;
    const levelAgeStall = recentEnough && levelAgeWeeks >= 6.5 &&
      last3Median >= prLevel * 0.97 && eraTrendPct <= 0.75 && !consistentClimb;
    const stalled = levelAgeStall || (!freshProgress && (regressing || onsetStall || levelStall || (recentEnough && weeksSincePR >= 4 && eraTrendPct <= 0.15 && recentBest <= pr * 1.005)));
    const progressing = !stalled && trendPct > 0.35 && weeksSinceRawPR < 3 && levelBeaten;
    // Recovering (gap #4): climbing back toward an old PR is its own
    // state — neither progressing (PR is old) nor unclear.
    const recovering = !stalled && recentEnough && trendPct > 0.35 &&
      weeksSincePR >= 3 && recentBest < pr * 0.97;
    // Slowing = early warning: still creeping up, but the near-PR is
    // already 2+ weeks old. (Was >=3; a +0.29 kg/wk creep with a 2-week-old
    // near-PR fell into "unclear" — exactly the case a watch trigger is for.)
    const slowing = !stalled && !progressing && !recovering && trendPct > 0.15 && trendPct <= 0.35 && weeksSincePR >= 2;
    // Severity 0–100: duration + flatness/decline + distance below PR.
    const severity = stalled ? Math.round(clamp(
      clamp(weeksSincePR, 0, 12) / 12 * 50 +
      clamp((0.15 - trendPct) / 1, 0, 1) * 40 +
      clamp((pr - recentBest) / pr, 0, 0.1) / 0.1 * 10, 0, 100)) : 0;

    // --- differential diagnosis (only when there is something to explain;
    // a progressing lift with monotonous reps is not a patient) ---
    const diagnose = stalled || slowing;
    const ev = [], counter = [];
    const volNow = muscleSetsPerWeek(workouts, muscle, lastT - 42 * DAY, lastT);
    const volBefore = muscleSetsPerWeek(workouts, muscle, lastT - 84 * DAY, lastT - 42 * DAY);
    // Partial before-window = artefact, not a cause (gap #7): history must
    // cover the before window and contain real sessions there.
    const windowCovered = firstT <= lastT - 77 * DAY && prior.length >= 2;
    // Anchored volume references (best-earlier / earliest block) are
    // observed blocks, not fixed-window averages: with 8+ weeks logged
    // they cannot be manufactured by a partial before-window (overlap
    // only dilutes the contrast), so they need less history than the
    // fixed-window frequency/churn comparisons, which keep the 77-day
    // gate. A 10.7-week history previously suppressed a real volume
    // drop entirely (v0.17).
    const anchoredCovered = firstT <= lastT - 56 * DAY && prior.length >= 2;
    // Volume reference anchored to the best earlier 6-wk block, not only
    // the fixed prior-6 window: a drop that began 8+ weeks ago leaves BOTH
    // fixed windows inside the dropped era and the old comparison saw no
    // drop at all (Monte Carlo lab, v0.14). The reference block must end
    // before the recent window so it cannot borrow recent sets.
    const earlierDays = muscleDailySets(workouts, muscle)
      .filter((x) => x.t <= lastT - 42 * DAY);
    let volRef = volBefore, volRefLabel = "6-wk windows";
    if (earlierDays.length >= 4) {
      let lo = 0, sum = 0, bestEarlier = 0;
      for (let hi = 0; hi < earlierDays.length; hi++) {
        sum += earlierDays[hi].sets;
        while (earlierDays[hi].t - earlierDays[lo].t >= 42 * DAY) { sum -= earlierDays[lo].sets; lo++; }
        bestEarlier = Math.max(bestEarlier, sum / 6);
      }
      if (bestEarlier > volRef) { volRef = bestEarlier; volRefLabel = "best earlier 6-wk block vs last 6 wks"; }
    }
    // Spike reference anchored to the earliest covered block, mirror
    // of the v0.14 drop fix: a spike begun 8+ weeks ago fills BOTH fixed
    // windows (no jump visible), and a return-from-gap deflates the fixed
    // prior window (fake jump). Earliest block = pre-change baseline.
    // v0.17: the block is 4 weeks, not 6 — a spike that began in week 5
    // contaminates a 6-week baseline with its own first spike weeks and
    // hides itself; the first 4 logged weeks are pre-change for any
    // change a stall diagnosis can see.
    let volSpikeRef = volBefore, volSpikeLabel = "6-wk windows";
    if (anchoredCovered) {
      const early = muscleSetsPerWeek(workouts, muscle, firstT - DAY, firstT + 27 * DAY); // (from,to] => exactly the first 4 weekly sessions
      if (early > 0) { volSpikeRef = early; volSpikeLabel = "earliest 4-wk block vs last 6 wks"; }
    }
    if (diagnose && anchoredCovered && volRef > 0 && volNow < volRef * 0.75)
      ev.push({ cause: "Volume dropped", strength: volNow < volRef * 0.6 ? "strong" : "moderate",
        sinceDate: volumeChangeDate(workouts, muscle, volRef, "down"),
        detail: `${muscle} hard sets fell ${volRef.toFixed(1)} → ${volNow.toFixed(1)}/week (${volRefLabel}).`,
        action: "Restore the earlier volume before changing anything else." });
    else if (diagnose && anchoredCovered && volSpikeRef > 0 && volNow > volSpikeRef * 1.3 && trend < 0)
      // Strength by decline materiality (v0.19): volume up + e1RM
      // barely drifting down is a weak fatigue claim; moderate needs
      // a material fall (≤−0.3%/wk). False solid spike leads on
      // unknown-cause stalls ran trend −0.05…−0.25%/wk (10/11).
      ev.push({ cause: "Volume spike / fatigue",
        volumeRatio: +(volNow / volSpikeRef).toFixed(2),
        volumeSetsNow: +volNow.toFixed(1), volumeSetsRef: +volSpikeRef.toFixed(1),
        volumeWindow: volSpikeLabel,
        strength: trendPct <= -0.3 ? "moderate" : "weak",
        sinceDate: volumeChangeDate(workouts, muscle, volSpikeRef, "up"),
        detail: `${muscle} hard sets jumped ${volSpikeRef.toFixed(1)} → ${volNow.toFixed(1)}/week (${volSpikeLabel}) while ${metric ? metric.label : "e1RM"} fell — classic under-recovery shape.`,
        // SISIR41 routing (panel DO-FIRST sisir40): shipped default
        // is HOLD, not always-act. The cut survives only as an
        // explicit opt-in experiment, because always-act outside
        // the flag loses 0.516 vs always-hold 0.250 at prior 0.50
        // and only wins above break-even prior ~0.82 (sisir40).
        routing: "hold-default-opt-in-experiment",
        defaultAction: "hold", optInExperiment: true,
        breakEvenPrior: 0.82, breakEvenPriorCorrupted: 0.86,
        action: "Hold volume by default — do not cut on this lead "
          + "alone. Opt-in experiment only: cut volume ~40% for "
          + "one block; keep intensity. "
          + "Treat the cut as the experiment, not a proven fix: "
          + "outside the drift flag, acting on a spike lead only "
          + "beats holding if roughly 82%+ of such stalls are "
          + "truly fatigue (synthetic scope benchmark, sisir40; "
          + "86%+ under corrupted logs, sisir43) — "
          + "the retest arbitrates, and only if you opt in." });
    else if (stalled && volNow >= 10)
      counter.push({ cause: "Volume looks adequate", detail: `${volNow.toFixed(1)} ${muscle} sets/week is not an obvious under-dose.` });

    const freqNow = recent.length / 6, freqBefore = prior.length / 6;
    if (diagnose && windowCovered && prior.length && freqNow < freqBefore * 0.7)
      ev.push({ cause: "Frequency dropped", strength: "moderate",
        detail: `${name} sessions ${freqBefore.toFixed(1)} → ${freqNow.toFixed(1)}/week.`,
        action: "Add a second, lighter exposure instead of more sets in one day." });
    else if (stalled && freqNow < 1)
      ev.push({ cause: "Frequency too low", strength: "weak",
        detail: `${name} trained ${freqNow.toFixed(1)}×/week recently — skill practice is thin.`,
        action: "Two shorter exposures beat one long one for a stalled lift." });

    let bw = [...(bodyweight || [])].filter((p) => p.kg > 0).sort((a, b) => d(a.date) - d(b.date));
    if (bw.length >= 4) { // lbs typed into a kg field (180 among 82s) is a mislog
      const medKg = median(bw.map((p) => p.kg));
      bw = bw.filter((p) => Math.abs(p.kg - medKg) <= medKg * 0.35);
    }
    const bwRecent = bw.filter((p) => d(p.date) >= lastT - 56 * DAY);
    const isTotal = totalLoad && totalLoad.mode === "total";
    if (bwRecent.length >= 2 && !isTotal && (!metric || metric.kind === "reps")) {
      const delta = bwRecent[bwRecent.length - 1].kg - bwRecent[0].kg;
      const span = Math.max(1, Math.round(weeksBetween(d(bwRecent[0].date), lastT)));
      if (metric && metric.kind === "reps" && stalled && delta >= 1.0)
        counter.push({ cause: "Bodyweight is rising",
          detail: `Bodyweight +${delta.toFixed(1)} kg in ${span} weeks at the same best reps — each rep moves more of you, so flat reps are relatively stronger. No bodyweight fraction is invented; the reps verdict stands, this is the context.` });
      else if (metric && metric.kind === "reps" && stalled && delta <= -1.0)
        counter.push({ cause: "Bodyweight is falling",
          detail: `Bodyweight ${delta.toFixed(1)} kg in ${span} weeks at the same best reps — each rep moves less of you, so flat reps may hide a relative regression the log cannot price.` });
      else if (diagnose && delta <= -1.0) {
        // SISIR32 rate grading: endpoint delta over 8 weeks is noise-
        // dominated (two weigh-ins) and size-blind (2 kg off 60 kg is
        // not 2 kg off 110 kg). Grade on the regression slope as
        // %bodyweight/week over the same window, as a pace guard on
        // the delta bands (moderate needs delta<=-1.75kg AND
        // rate<=-0.28%/wk), below that weak -
        // a mild drift is named, it does not bury a fatigue hypothesis.
        // Endpoint delta stays in the detail; slope needs >=4 points,
        // else fall back to the old delta bands.
        let ratePctPerWeek = null, slopeKgPerWeek = null;
        if (bwRecent.length >= 4) {
          const xs = bwRecent.map((p) => weeksBetween(d(bwRecent[0].date), d(p.date)));
          const ys = bwRecent.map((p) => p.kg);
          const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
          const my = ys.reduce((a, y) => a + y, 0) / ys.length;
          const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
          if (den > 0 && my > 0) {
            slopeKgPerWeek = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den;
            ratePctPerWeek = slopeKgPerWeek / my * 100;
          }
        }
        // SISIR33 drift boundary (panel DO-FIRST): cue-dose sweep showed
        // fatigue lead collapsing as incidental bw drift approached the
        // mechanism rate (0.26 kg/wk: 44/120, 0.35: 9/120). Past
        // ~0.30 kg/wk the log cannot separate deficit from fatigue, so
        // the verdict must SAY so in-product and confidence is
        // discounted - not silently pick a winner.
        const boundaryFlag = slopeKgPerWeek !== null && slopeKgPerWeek <= -0.30;
        // Standing needs BOTH total loss and pace: delta alone is
        // endpoint-noise, rate alone overlaps mild drift vs deficit.
        const rawStrength = ratePctPerWeek !== null
          ? delta <= -2 && ratePctPerWeek <= -0.35 ? "strong"
            : delta <= -1.75 && ratePctPerWeek <= -0.26 ? "moderate" : "weak"
          : delta <= -2 ? "strong" : delta <= -1.75 ? "moderate" : "weak";
        const bwGate = bwAttributionGate(bwRecent);
        const strength = bwGate.gated ? "weak" : rawStrength;
        ev.push({ cause: "Bodyweight falling", strength, boundaryFlag,
          bwMissingnessGate: bwGate,
          bwSlopeKgPerWeek: slopeKgPerWeek === null ? null
            : +slopeKgPerWeek.toFixed(2),
          bwRatePctPerWeek: ratePctPerWeek === null ? null
            : +ratePctPerWeek.toFixed(2),
          sinceDate: bodyweightFallStart(bw.filter((p) => d(p.date) >= lastT - 84 * DAY)),
          detail: `Bodyweight ${delta.toFixed(1)} kg over the last ${span} weeks` +
            (ratePctPerWeek !== null
              ? ` (regression slope ${ratePctPerWeek.toFixed(2)}% of bodyweight/week` +
                `${strength === "weak" ? " - a mild drift, named but not a deficit pace" : " - a deficit pace"})`
              : "") +
            ` — energy availability is a plausible limiter.` +
            (bwGate.gated
              ? ` BW ATTRIBUTION GATED (sisir44): only ${bwGate.readings} bodyweight reading(s) in 56 days, max gap ${bwGate.maxGapDays}d, coverage ${bwGate.coverage} — below the gate (${bwGate.rule}), so this cause is named but NOT actionable; corrupted-log validation showed BW-cause correctness collapsing to 0.5% at 70% missingness.`
              : "") +
            (boundaryFlag
              ? ` DRIFT BOUNDARY CROSSED: slope ${slopeKgPerWeek.toFixed(2)} kg/week is past the ~0.30 kg/week boundary where validation showed a fatigue lead collapsing (44/120 at 0.26, 9/120 at 0.35 kg/week incidental drift) - at this pace deficit and fatigue produce the same log shape, so whichever cause leads is contested, not settled.`
              : ""),
          action: bwGate.gated
            ? "Log bodyweight weekly for one block first — attribution is gated until coverage passes; do not change calories on this lead alone."
            : boundaryFlag
            ? "Hold bodyweight steady for one block first (one variable): if the lift recovers at stable weight it was energy; if it still stalls, fatigue is the remaining test."
            : "Maintenance calories for the next block, then judge the lift again." });
      }
      else if (stalled && delta >= 1.0)
        counter.push({ cause: "Bodyweight is rising", detail: `+${delta.toFixed(1)} kg in ${span} weeks — energy is probably not the limiter.` });
    }

    // Total-load decomposition (v0.24): when the total is flat, WHICH
    // part moved is the diagnosis — added load up offset by
    // bodyweight loss is a deficit story, not a programming stall;
    // bodyweight gain masking an added-load drop is the reverse.
    if (isTotal && diagnose && s.length >= 8) {
      const early = s.slice(0, Math.max(3, Math.floor(s.length / 3)));
      const late = s.slice(-Math.max(3, Math.floor(s.length / 3)));
      const dAdded = median(late.map((p) => p.addedKg)) -
        median(early.map((p) => p.addedKg));
      const dBw = median(late.map((p) => p.bodyweightKg)) -
        median(early.map((p) => p.bodyweightKg));
      if (dAdded >= 3 && dBw <= -3)
        ev.push({ cause: "Bodyweight loss offset added load",
          strength: dBw <= -6 ? "strong" : "moderate",
          detail: `Added load rose ${dAdded.toFixed(1)} kg but bodyweight fell ${Math.abs(dBw).toFixed(1)} kg — total load (what the lift actually moves) is flat. You are not weaker; you are lighter. Judged on added load alone this reads as progress, on total load it is a stall with a deficit driver.`,
          action: "Eat at maintenance or a slight surplus during the block, or judge this lift on total load while cutting." });
      else if (dBw >= 3 && dAdded <= -3)
        ev.push({ cause: "Bodyweight gain masked added-load drop",
          strength: "moderate",
          detail: `Bodyweight rose ${dBw.toFixed(1)} kg while added load fell ${Math.abs(dAdded).toFixed(1)} kg — total load is flat only because you are heavier. The added-load drop is the signal.`,
          action: "Hold bodyweight steady for one block and rebuild the added load." });
      else if (Math.abs(dBw) >= 3 && stalled)
        counter.push({ cause: "Bodyweight change already in the total",
          detail: `Bodyweight moved ${dBw >= 0 ? "+" : ""}${dBw.toFixed(1)} kg across this history and is already counted inside total load — it is not a separate explanation on top.` });
    }

    // Relative strength: absolute flat + bodyweight down = relatively
    // stronger. A cutter holding e1RM is winning, not stalling the same
    // way — named as counter-evidence so the verdict keeps its nuance.
    let relativeStrength = null;
    {
      const bwNear = (t) => {
        let bestP = null;
        for (const p of bw) if (!bestP || Math.abs(d(p.date) - t) < Math.abs(d(bestP.date) - t)) bestP = p;
        return bestP && Math.abs(d(bestP.date) - t) <= 21 * DAY ? bestP.kg : null;
      };
      const bwThen = bwNear(prPoint.t), bwNow = bwNear(lastT);
      if (bwThen && bwNow && !isTotal && !metric) {
        const then = pr / bwThen, now = recentBest / bwNow;
        relativeStrength = { prPerKgBw: then, nowPerKgBw: now,
          changePct: (now / then - 1) * 100, bodyweightThenKg: bwThen, bodyweightNowKg: bwNow };
        if (stalled && relativeStrength.changePct >= 3)
          counter.push({ cause: "Relative strength is rising",
            detail: `e1RM per kg bodyweight ${then.toFixed(2)} → ${now.toFixed(2)} (+${relativeStrength.changePct.toFixed(1)}%) — holding the bar weight while getting lighter is progress the absolute number hides.` });
      }
    }

    // Gap uses the RAW series: an excluded mislog session still proves he
    // trained that day — excluding it must not manufacture a training gap.
    let maxGap = 0, maxGapStart = null, relevantGap = 0, relevantGapStart = null;
    for (let i = 1; i < rawSeriesAll.length; i++) {
      const gapDays = (rawSeriesAll[i].t - rawSeriesAll[i - 1].t) / DAY;
      if (gapDays > maxGap) { maxGap = gapDays; maxGapStart = rawSeriesAll[i - 1].date; }
      // A gap only explains THIS stall if it sits inside the stall era
      // and ends within the last 12 weeks. A gap the lifter already
      // climbed back from is history (gap #7). v0.17: "climbed back"
      // is judged by level, not only by the PR clock — when the
      // corroborated-PR point itself sits after the gap (noise touch
      // on return), the old clock test excluded the very gap that
      // flattened the era. If no post-gap session beat the pre-gap
      // best by >2%, nothing was regained and the gap stays relevant;
      // a real climb past it (gap #7 case: +9%) still excludes it.
      const preGapBest = Math.max(...rawSeriesAll.slice(0, i).map((p) => p.best));
      const postGapBest = Math.max(...rawSeriesAll.slice(i).map((p) => p.best));
      if (rawSeriesAll[i].t >= lastT - 84 * DAY &&
          (rawSeriesAll[i - 1].t >= prPoint.t - 7 * DAY || postGapBest <= preGapBest * 1.02)
          && gapDays > relevantGap) {
        relevantGap = gapDays; relevantGapStart = rawSeriesAll[i - 1].date;
      }
    }
    const rawGaps = [];
    for (let i = 1; i < rawSeriesAll.length; i++) rawGaps.push((rawSeriesAll[i].t - rawSeriesAll[i-1].t)/DAY);
    const medianGapRaw = rawGaps.length ? median(rawGaps) : null;
    // Gap strength by length (v0.19): a 14–20 day gap is one missed
    // week plus calendar jitter — weak evidence, not a solid cause
    // (Monte Carlo: unknown-cause stalls carried a false solid
    // "Training gap" lead 15/400, all 16–21 days; true gap stalls
    // sit at 27+). Detraining needs ~3 weeks to be moderate, 4+ strong.
    if (diagnose && relevantGap >= 14 && relevantGap > 2.2 * (medianGapRaw || 0))
      ev.push({ cause: "Training gap",
        strength: relevantGap >= 28 ? "strong" : relevantGap >= 21 ? "moderate" : "weak",
        sinceDate: relevantGapStart,
        detail: `Gap of ${Math.round(relevantGap)} days between ${name} sessions inside the stall window (typical spacing ~${Math.round(medianGapRaw || 0)} days — this is not one missed session). Detraining, not programming, may explain the flat line.`,
        action: "Ramp from ~85% and expect 2–3 weeks to regain the old level." });

    const repSet = new Set(recent.map((p) => p.topReps));
    if (!metric && diagnose && recent.length >= 6 && repSet.size <= 2)
      ev.push({ cause: "Rep-range monotony", strength: "weak",
        detail: `Top-set reps stuck in {${[...repSet].join(", ")}} for ${recent.length} sessions — no new stimulus angle.`,
        action: "Pair a heavy day with a volume day at a different rep range." });
    const intensities = recent.map((p) => p.topWeight / p.best);
    if (!metric && diagnose && recent.length >= 6 && Math.max(...intensities) - Math.min(...intensities) < 0.03)
      ev.push({ cause: "Intensity monotony", strength: "weak",
        detail: "Top-set intensity barely moved across recent sessions — same stress, same adaptation.",
        action: "Vary intensity across the week (heavy / medium), not just load on one day." });

    // No-deload: 8+ weeks with no light week for this muscle.
    const heat = muscleHeatmap(workouts, 8).muscles.find((m) => m.muscle === muscle);
    if (diagnose && heat && weeksBetween(firstT, lastT) >= 8 && heat.avg >= 8 &&
        !(noteContext && noteContext.deloadRecent)) {
      const med = median(heat.cells.filter((c) => c > 0));
      if (med > 0 && heat.cells.every((c) => c >= med * 0.7))
        ev.push({ cause: "No deload in 8+ weeks", strength: "moderate",
          detail: `${muscle} volume never dipped below 70% of its median week in 8 weeks — fatigue may be masking fitness.`,
          action: "One light week, then retest before redesigning the program." });
    }
    // Rotation churn: new exercise names for the muscle in the recent window.
    const namesBefore = exerciseNamesForMuscle(workouts, muscle, lastT - 84 * DAY, lastT - 42 * DAY);
    const namesNow = exerciseNamesForMuscle(workouts, muscle, lastT - 42 * DAY, lastT);
    const churn = [...namesNow].filter((n) => !namesBefore.has(n));
    if (diagnose && windowCovered && namesBefore.size && churn.length >= 3)
      ev.push({ cause: "Exercise rotation churn", strength: "weak",
        detail: `${churn.length} new ${muscle} exercises appeared in 6 weeks (${churn.slice(0, 3).join(", ")}…) — progression is hard to measure on a moving target.`,
        action: "Freeze exercise selection for one block." });

    // No overload attempt: the bar weight itself never changed, so the
    // stimulus never asked for adaptation (distinct from rep monotony).
    const topWeights = recent.map((p) => p.topWeight);
    if (!metric && diagnose && recent.length >= 6 &&
        Math.max(...topWeights) - Math.min(...topWeights) <= Math.max(1.25, pr * 0.015))
      ev.push({ cause: "No overload attempt", strength: "weak",
        detail: `Top weight stayed within ${(Math.max(...topWeights) - Math.min(...topWeights)).toFixed(1)} kg across ${recent.length} recent sessions — the load never asked a new question.`,
        action: "Add the smallest plate when the top set hits the top of its rep range; log the attempt even if it fails." });

    // Metric stimulus evidence (v0.30, sisir16): metric kinds were
    // gated out of every monotony/no-overload cause, and set-count
    // volume cannot see backoff work collapse/spike at the same set
    // count — an identical plank for 16 weeks read evidence [].
    // Session work = sum of set values in the lift's own unit
    // (volumeLoad on metric points). Era blocks are the first vs
    // last 6 sessions; a gradual rise stays under both thresholds.
    if (metric && diagnose && s.length >= 10 &&
        weeksBetween(firstT, lastT) >= 8) {
      const fmtV = (v) => Number.isInteger(v) ? `${v}` : v.toFixed(1);
      const earlyBlk = s.slice(0, 6), lateBlk = s.slice(-6);
      const workEarly = median(earlyBlk.map((p) => p.volumeLoad));
      const workLate = median(lateBlk.map((p) => p.volumeLoad));
      const workRatio = workEarly > 0 ? workLate / workEarly : null;
      let stimulusChanged = false;
      if (workRatio != null && workRatio <= 0.72) {
        stimulusChanged = true;
        const since = s.slice(6).find((p) => p.volumeLoad < workEarly * 0.8);
        ev.push({ cause: "Metric work dropped",
          strength: workRatio <= 0.55 ? "strong" : "moderate",
          sinceDate: since ? since.date : lateBlk[0].date,
          detail: `Total ${metric.label} work per session fell ${fmtV(workEarly)} ${metricUnit} → ${fmtV(workLate)} ${metricUnit} (median of first vs last 6 sessions) while the best set stayed flat — set count alone cannot see backoff work collapsing, but the dose did.`,
          action: `Restore total session work toward ${fmtV(workEarly)} ${metricUnit} before changing the exercise or testing the max again.` });
      } else if (workRatio != null && workRatio >= 1.30) {
        stimulusChanged = true;
        const since = s.slice(6).find((p) => p.volumeLoad > workEarly * 1.2);
        ev.push({ cause: "Metric work spike / fatigue",
          strength: workRatio >= 1.7 ? "moderate" : "weak",
          sinceDate: since ? since.date : lateBlk[0].date,
          detail: `Total ${metric.label} work per session jumped ${fmtV(workEarly)} ${metricUnit} → ${fmtV(workLate)} ${metricUnit} (median of first vs last 6 sessions) while the best set did not move — more work, same test result, classic under-recovery shape.`,
          action: "Cut total session work ~30% for one block, keep the best-set test conditions identical, then retest." });
      }
      if (metric.kind === "load-distance") {
        const loadEarly = median(earlyBlk.map((p) => p.topWeight));
        const loadLate = median(lateBlk.map((p) => p.topWeight));
        const distEarly = median(earlyBlk.map((p) => p.bestDistanceM || 0));
        const distLate = median(lateBlk.map((p) => p.bestDistanceM || 0));
        if (loadEarly > 0 && distEarly > 0 &&
            loadLate >= loadEarly * 1.10 && distLate <= distEarly * 0.90) {
          stimulusChanged = true;
          ev.push({ cause: "Load–distance tradeoff drift", strength: "weak",
            detail: `Carry load drifted ${fmtV(loadEarly)} kg → ${fmtV(loadLate)} kg while best distance fell ${fmtV(distEarly)} m → ${fmtV(distLate)} m and kg·m stayed flat — heavier-but-shorter is a different test drifting, not progress on the old one.`,
            action: `Fix the load at ${fmtV(loadEarly)} kg for one block and judge distance, or fix the distance and judge load — not both moving at once.` });
        }
      }
      // Identical stimulus: best AND total work both frozen across
      // recent sessions. Varied attempts or rising total work rule
      // it out; a work drop/spike/tradeoff above already names the
      // stimulus change, so this never double-counts it.
      if (!stimulusChanged && recent.length >= 6) {
        const bests = recent.map((p) => p.best);
        const works = recent.map((p) => p.volumeLoad);
        const workMed = median(works);
        if (Math.max(...bests) - Math.min(...bests) <= Math.max(1, pr * 0.015) &&
            workMed > 0 &&
            Math.max(...works) - Math.min(...works) <= workMed * 0.05)
          ev.push({ cause: "No overload attempt", strength: "weak",
            detail: `${metric.label} stayed at ${fmtV(median(bests))} ${metricUnit} and total session work at ~${fmtV(workMed)} ${metricUnit} across ${recent.length} recent sessions — the stimulus never asked a new question, so the flat line is the expected answer.`,
            action: `Attempt above ${fmtV(pr)} ${metricUnit} on a fresh day and log the attempt even if it fails, or add total work under the current best — change one variable, then retest.` });
      }
    }
    // Volume concentration: plenty of sets, all crammed into one day.
    const muscleDays = muscleDailySets(workouts, muscle)
      .filter((x) => x.t > lastT - 42 * DAY && x.t <= lastT);
    const muscleDaysPerWeek = muscleDays.length / 6;
    if (diagnose && volNow >= 8 && muscleDaysPerWeek <= 1.2)
      ev.push({ cause: "Volume concentrated in one day", strength: "weak",
        detail: `${volNow.toFixed(1)} ${muscle} sets/week land on ~${muscleDaysPerWeek.toFixed(1)} day(s)/week — one marathon, six days of nothing.`,
        action: "Split the same sets across two days before adding any." });


    // Recovery spacing (see spacingSignal): the calendar as a cause.
    const spacing = diagnose ? spacingSignal(s) : null;
    if (spacing && spacing.gapPct != null && spacing.gapPct >= 1.5)
      ev.push({ cause: "Sessions too close together",
        strength: spacing.gapPct >= 3 ? "moderate" : "weak",
        detail: `Sessions ${"\u2264"}3 days after the previous ${name} run a median ${spacing.gapPct.toFixed(1)}% below sessions after ${"\u2265"}5 days' rest (${spacing.shortRest.n} vs ${spacing.longRest.n} sessions, each vs its own recent best) — the rested version of you is stronger than the schedule lets you show.`,
        action: "Move the second weekly session at least 3 days from the heavy day, or make the close session light technique work." });
    else if (spacing && spacing.gapPct != null && spacing.gapPct < 0.5)
      counter.push({ cause: "Spacing looks fine",
        detail: `Short-rest and long-rest sessions perform within ${Math.abs(spacing.gapPct).toFixed(1)}% of each other — the calendar is probably not the limiter.` });

    // Session-order pre-fatigue: structural move later + (ideally) a
    // measured performance gap. If late sessions perform BETTER, that is
    // counter-evidence, never a cause — the detector can rule itself out.
    const sessionOrder = diagnose
      ? sessionOrderSignal(workouts, name, muscle, key, s) : null;
    if (sessionOrder && sessionOrder.status === "moved-later") {
      const gap = sessionOrder.perfGapPct;
      if (gap != null && gap < 0)
        counter.push({ cause: "Session order moved, performance did not follow",
          detail: `${name} moved from slot ${sessionOrder.slotBefore + 1} to slot ${sessionOrder.slotNow + 1} (preceding weighted sets ${sessionOrder.preFatigueBefore} \u2192 ${sessionOrder.preFatigueNow}), yet pre-fatigued sessions perform no worse — order is probably not the limiter.` });
      else
        ev.push({ cause: "Session-order pre-fatigue",
          strength: gap != null && gap >= 2 ? "moderate" : "weak",
          sinceDate: sessionOrder.sinceDate,
          detail: `${name} used to be exercise #${sessionOrder.slotBefore + 1}; recently it is #${sessionOrder.slotNow + 1}, after ${sessionOrder.preFatigueNow} weighted ${muscle}/synergist sets (was ${sessionOrder.preFatigueBefore})${sessionOrder.precededByNow.length ? ` — behind ${sessionOrder.precededByNow.join(", ")}` : ""}.` +
            (gap != null
              ? ` Sessions tested fresh run a median ${gap.toFixed(1)}% above pre-fatigued ones (${sessionOrder.lowPre.n} vs ${sessionOrder.highPre.n} sessions, each vs its own recent best). You may not be weaker — you are measuring later.`
              : " Too few fresh-vs-pre-fatigued sessions to price the effect yet — the structural change is real, its cost is unmeasured."),
          action: `Train ${name} first again for 4 weeks, same loads and volume — if the retest moves, the plateau was measurement conditions, not programming.` });
    } else if (sessionOrder && sessionOrder.status === "stable" && stalled)
      counter.push({ cause: "Session order unchanged",
        detail: `${name} sits at slot ${sessionOrder.slotNow + 1} with ${sessionOrder.preFatigueNow} weighted sets before it, much as before — pre-fatigue from reordering is ruled out (coverage ${Math.round(sessionOrder.coverage * 100)}% of sessions).` });

    // Consistency: typical session vs best session. A tight plateau
    // (median ≈ best) is a stimulus problem; a volatile one (best far
    // above median) is a repeatability problem — different prescriptions.
    const recentMedian = median(recent.map((p) => p.best));
    const peakGapPct = recentMedian > 0 ? (recentBest / recentMedian - 1) * 100 : 0;
    // Only judged when there is a stall to explain: on a climbing lift
    // best-above-median is just progress, not volatility.
    const consistency = !diagnose ? null : {
      recentMedianKg: recentMedian, recentBestKg: recentBest, peakGapPct,
      nearMissSessions: recent.filter((p) => p.best >= pr * 0.975).length,
      label: peakGapPct >= 4 ? "volatile" : peakGapPct >= 2 ? "variable" : "consistent plateau",
    };
    if (consistency && consistency.label === "volatile")
      ev.push({ cause: "Inconsistent performance", strength: "weak",
        detail: `Best recent ${metric ? metric.label : "e1RM"} ${recentBest.toFixed(1)} ${metricUnit} sits ${peakGapPct.toFixed(1)}% above the typical session (${recentMedian.toFixed(1)} ${metricUnit}) — the performance shows up some weeks and not others.`,
        action: "Standardise warm-up/session slot and log RPE before adding load; chase repeatability first." });

    // Notes evidence (v0.28): pain noted across the stall era is a
    // ranked cause, not a blind spot; era-scale illness/life
    // disruption likewise. No medical diagnosis is made — the action
    // is assessment, not a load prescription through noted pain.
    // SISIR31 within-log contrast: a noted cue only earns competitor
    // standing if noted sessions actually perform worse than unnoted
    // sessions in the same era (each vs its prior-4 best, interleaved
    // so era decline cannot manufacture the gap). Pain/illness noted
    // on a subset with no performance gap is incidental - named weak,
    // it does not bury fatigue. Era-scale notes (every session) leave
    // no unnoted contrast and stand, as in SISIR30.
    const noteContrast = (dates) => {
      if (!dates || dates.length < 3) return null;
      const noted = new Set(dates), eraT = d(dates[0]);
      const era = s.filter((x) => x.t >= eraT);
      const notedN = era.filter((x) => noted.has(x.date)).length;
      const unnotedN = era.length - notedN;
      if (notedN < 3 || unnotedN < 3) return null;
      // SISIR32 local (detrended) contrast: each noted session vs its
      // neighbouring unnoted sessions in the same era. The SISIR31
      // era-median gap was trend-confounded - in a declining era noted
      // sessions spread across the era read ~2% below unnoted medians
      // even when the note had zero causal effect, burying fatigue
      // behind incidental illness in 23/120 factorial cases. Neighbours
      // share the trend, so only a real noted-session dip survives.
      const localGaps = [];
      for (let i = 0; i < era.length; i++) {
        if (!noted.has(era[i].date)) continue;
        const nb = [era[i - 1], era[i + 1]]
          .filter((x) => x && !noted.has(x.date) && x.best > 0);
        if (!nb.length || !(era[i].best > 0)) continue;
        const nbBest = nb.reduce((a, x) => a + x.best, 0) / nb.length;
        localGaps.push((nbBest - era[i].best) / nbBest * 100);
      }
      if (localGaps.length < 3) return null;
      return { noted: notedN, unnoted: unnotedN,
        coverage: notedN / era.length,
        gapPct: median(localGaps), localPairs: localGaps.length };
    };
    const painContrast = noteContext ? noteContrast(noteContext.painDates) : null;
    const illnessContrast = noteContext ? noteContrast(noteContext.illnessDates) : null;
    const incidental = (c) => c && c.coverage < 0.5 && c.gapPct < 3.5; // subset notes + no material contrast; era-scale notes stand
    const painEra = noteContext && noteContext.painSessions >= 3 &&
      noteContext.painRecent >= 2;
    if (diagnose && painEra)
      ev.push({ cause: "Pain/injury noted in log",
        strength: incidental(painContrast) && noteContext.painRecent < 4 ? "weak"
          : noteContext.painRecent >= 4 ? "strong" : "moderate",
        noteContrast: painContrast,
        sinceDate: noteContext.painDates[0],
        detail: `Pain/injury is noted on ${noteContext.painSessions} sessions (${noteContext.painRecent} of the last 6), starting ${noteContext.painDates[0]} — the limiter may be in the log, not the programming. Stallpoint does not diagnose it; it only refuses to call this a programming stall while pain is the loudest signal.` +
          (painContrast ? ` Within-log contrast: noted sessions run ${painContrast.gapPct.toFixed(1)}% ${painContrast.gapPct >= 0 ? "below" : "above"} unnoted sessions in the same era (${painContrast.noted} vs ${painContrast.unnoted})${incidental(painContrast) ? " - no material gap, so this reads incidental, not causal" : ""}.` : ""),
        action: "Get it assessed by a physio/professional if it persists, and train around it meanwhile — no load progression is prescribed through noted pain." });
    if (diagnose && noteContext && noteContext.illnessSessions >= 4)
      ev.push({ cause: "Illness/life disruption noted in log",
        strength: incidental(illnessContrast) ? "weak" : "moderate",
        noteContrast: illnessContrast,
        sinceDate: noteContext.illnessDates[0],
        detail: `Illness/life disruption (sick, sleep, travel) is noted on ${noteContext.illnessSessions} sessions starting ${noteContext.illnessDates[0]} — too sustained to exclude as transient, so it stands as evidence: recovery, not programming, may be the limiter.` +
          (illnessContrast ? ` Within-log contrast: noted sessions run ${illnessContrast.gapPct.toFixed(1)}% ${illnessContrast.gapPct >= 0 ? "below" : "above"} unnoted sessions in the same era (${illnessContrast.noted} vs ${illnessContrast.unnoted})${incidental(illnessContrast) ? " - no material gap, so this reads incidental, not causal" : ""}.` : ""),
        action: "Judge this lift again after 3-4 undisrupted weeks before redesigning the program." });

    // Timing grading: a cause must precede (or align with) the onset to
    // explain the stall's START. One that began >1 week after onset may
    // explain why it persisted, so it is demoted, not deleted. State-like
    // causes (monotony, concentration) have no start date — "unknown",
    // never a fabricated one.
    const onset = diagnose ? earlyOnset : null;
    for (const e of ev) {
      e.score = STRENGTH_SCORE[e.strength];
      e.sinceDate = e.sinceDate || null;
      if (!onset || !e.sinceDate) {
        e.timing = "unknown";
        e.timingNote = onset
          ? "No clear start date in the log — timing cannot be graded."
          : "No clean stall onset — timing cannot be graded.";
      } else if (d(e.sinceDate) <= onset.t + 7 * DAY) {
        e.timing = "aligned";
        e.timingNote = `Started ~${e.sinceDate}, ${e.sinceDate < onset.date ? "before" : "as"} the trend broke (${onset.date}) — timing fits.`;
      } else {
        e.timing = "after-onset";
        e.timingNote = `Started ~${e.sinceDate}, after the trend broke (${onset.date}) — it cannot explain why the stall started, only why it may have persisted. Demoted.`;
      }
      e.effectiveScore = Math.max(0.5, e.score - (e.timing === "after-onset" ? 1 : 0));
      // A training gap mechanically lowers weekly volume AND session
      // frequency: when a gap is present both are partly the gap
      // counted twice, so they rank below the gap itself (confounder
      // named below as well). v0.19: frequency demoted too — gap
      // stalls were led by their own side-effects 28/400 while the
      // gap sat in the list. Tie-break: timing-aligned evidence
      // outranks same-score unknown-timing evidence.
      if ((e.cause === "Volume dropped" || e.cause === "Frequency dropped") &&
          ev.some((x) => x.cause === "Training gap"))
        e.effectiveScore = Math.max(0.5, e.effectiveScore - 1);
    }
    ev.sort((a, b) => b.effectiveScore - a.effectiveScore || b.score - a.score ||
      ((b.timing === "aligned") - (a.timing === "aligned")));
    ev.forEach((e, i) => { e.rank = i + 1; });

    // Cause certainty (SISIR30): a volume spike + regression is a fatigue
    // HYPOTHESIS, never a definitive attribution from log data alone -
    // silent illness/stress produces the identical shape. When an
    // observable competitor (noted pain/illness, bodyweight falling,
    // session-order pre-fatigue) stands in the evidence, fatigue is
    // contested and demoted below it: fix the visible cause first, the
    // deload retest only arbitrates what remains. Uncontested, it may
    // lead - labelled cause-uncertain, with the retest as the test.
    const spikeCause = ev.find((e) => e.cause === "Volume spike / fatigue");
    if (spikeCause) {
      const competitors = ev.filter((e) => e !== spikeCause &&
        ["Pain/injury noted in log", "Illness/life disruption noted in log",
         "Bodyweight falling", "Session-order pre-fatigue"].includes(e.cause));
      // SISIR31: a competitor must EARN demotion - era-scale/moderate+
      // evidence (contrast-backed notes, material bw loss, measured
      // order cost). Weak/incidental competitors are named in
      // contestedBy but fatigue still leads as an uncertain hypothesis.
      // SISIR32 regression shape, named not used for demotion:
      // fatigue at constant dose decelerates toward an equilibrium
      // floor (recent-3wk slope minus prior-4wk slope, %/wk); an
      // ongoing external driver declines more linearly. Tested as a
      // demotion gate it broke mixed causes (fatigue physics present
      // there too, same shape) - so it is reported as evidence
      // context only, an honest negative result.
      const shapeSlope = (pts) => {
        if (pts.length < 3) return null;
        const xs = pts.map((p) => (p.t - pts[0].t) / (7 * DAY));
        const ys = pts.map((p) => p.best);
        const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
        const my = ys.reduce((a, y) => a + y, 0) / ys.length;
        const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
        return den > 0 && my > 0
          ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den / my * 100
          : null;
      };
      const lastT2 = s.length ? s[s.length - 1].t : 0;
      const recentSlope = shapeSlope(s.filter((p) => p.t >= lastT2 - 21 * DAY));
      const priorSlope = shapeSlope(s.filter((p) =>
        p.t >= lastT2 - 49 * DAY && p.t < lastT2 - 21 * DAY));
      const decelPctPerWeek = recentSlope !== null && priorSlope !== null
        ? recentSlope - priorSlope : null;
      spikeCause.regressionDecelPctPerWeek = decelPctPerWeek === null
        ? null : +decelPctPerWeek.toFixed(2);
      const standing = competitors.filter((e) => e.strength !== "weak");
      spikeCause.certainty = "uncertain";
      spikeCause.contestedBy = competitors.map((e) => e.cause);
      if (standing.length) {
        const competitors = standing;
        spikeCause.detail += ` Cause uncertain: ${competitors.map((e) => e.cause.toLowerCase()).join(" + ")} ` +
          `also fits this regression and is visible in the log, so fatigue is demoted below it - ` +
          `a spike coinciding with a visible cause is not proof the spike did it.`;
        spikeCause.action = `Address ${competitors[0].cause.toLowerCase()} first (one variable); ` +
          `only if the retest still fails does the volume cut become the test.`;
        spikeCause.effectiveScore = Math.min(spikeCause.effectiveScore,
          Math.min(...competitors.map((e) => e.effectiveScore)) - 0.5);
        ev.sort((a, b) => b.effectiveScore - a.effectiveScore || b.score - a.score ||
          ((b.timing === "aligned") - (a.timing === "aligned")));
        ev.forEach((e, i) => { e.rank = i + 1; });
      } else if (competitors.length) {
        spikeCause.detail += ` Cause uncertain: ${competitors.map((e) => e.cause.toLowerCase()).join(" + ")} ` +
          `is visible in the log but weak/incidental on this log's own evidence (within-log ` +
          `contrast, magnitude, or measured cost), so it is named as a contestant and does ` +
          `not bury the fatigue hypothesis - the deload + week-5 retest arbitrates both.`;
      } else {
        spikeCause.detail += " Cause uncertain: silent illness, stress or sleep loss " +
          "produces the identical log shape and cannot be separated from fatigue here - " +
          "the deload + week-5 retest is the test, not this label.";
      }
      // Recovery-family evidence (spacing, no-deload) corroborates the
      // fatigue hypothesis; it must never bury it below top-2 behind a
      // standing competitor (SISIR31 mixed cells: spike ranked 3rd+
      // behind its own corroborators in 262/480).
      for (const e of ev)
        if (["Sessions too close together", "No deload in 8+ weeks"].includes(e.cause))
          e.effectiveScore = Math.min(e.effectiveScore, spikeCause.effectiveScore - 0.25);
      ev.sort((a, b) => b.effectiveScore - a.effectiveScore || b.score - a.score ||
        ((b.timing === "aligned") - (a.timing === "aligned")));
      ev.forEach((e, i) => { e.rank = i + 1; });
    }

    // Timeline: the autopsy as dated events a judge can follow in seconds.
    const timeline = diagnose ? [
      { date: prPoint.date, label: `Near-PR ${metric ? metric.label : "e1RM"} ${pr.toFixed(1)} ${metricUnit} — the line to beat` },
      ...(onset ? [{ date: onset.date, label: "Trend broke flat" }] : []),
      ...ev.filter((e) => e.sinceDate)
        .map((e) => ({ date: e.sinceDate, label: `${e.cause} began` })),
    ].sort((a, b) => a.date.localeCompare(b.date)) : [];

    const boundaryFlags = ev.filter((e) => e.boundaryFlag).map((e) => ({
      kind: "bodyweight-drift", cause: e.cause,
      bwSlopeKgPerWeek: e.bwSlopeKgPerWeek, thresholdKgPerWeek: -0.30,
      detail: "Bodyweight drift past the ~0.30 kg/week boundary: deficit and fatigue are not separable from this log; the leading cause is contested." }));
    const dqNotes = [];
    if (unitSwitch) dqNotes.push(
      `Suspected kg/lb unit switch on ${unitSwitch.date}: typical e1RM ` +
      `steps ${unitSwitch.beforeKg} → ${unitSwitch.afterKg} kg ` +
      `(${unitSwitch.ratio}x, the lb/kg ratio) between two stable eras. ` +
      `Verdict withheld — a stall call across a unit change would be ` +
      `fiction. Fix the unit in the export and re-import.`);
    if (aliases.length > 1) dqNotes.push(
      `Name variants merged as one lift: ${aliases.map((a) => `"${a}"`).join(" + ")} ` +
      `(same exercise, renamed). If these are actually different lifts, ` +
      `split them in Hevy and re-import.`);
    if (suspectNote) dqNotes.push(suspectNote);
    if (isTotal) dqNotes.push(
      `Judged on total load (bodyweight ${totalLoad.bodyweightThenKg} → ` +
      `${totalLoad.bodyweightNowKg} kg + added load, minus assistance), ` +
      `bodyweight coverage ${totalLoad.sessionsCovered}/${totalLoad.sessionsTotal} sessions. ` +
      `Added load alone would misread any bodyweight change as strength change.`);
    if (isTotal && totalLoad.loggingSwitch) dqNotes.push(
      `Logging convention switch detected on ${totalLoad.loggingSwitch.date} ` +
      `(${totalLoad.loggingSwitch.direction === "added-to-total"
        ? "added-load logging became total-load logging"
        : "total-load logging became added-load logging"}) — normalised ` +
      `to one total-load history; the stall clock was not reset by the switch.`);
    if (isTotal && totalLoad.addedAmbiguity) dqNotes.push(
      "Logged added load is near/above bodyweight — assumed added load " +
      "(elite weighted work). If you log total load instead, the PR level " +
      "is overstated; the verdict direction stands either way.");
    if (totalLoad && totalLoad.mode === "added-only") dqNotes.push(
      "Bodyweight not logged — this verdict judges added load only and " +
      "assumes stable bodyweight. Log bodyweight weekly and it is " +
      "re-judged on total load.");
    if (effortLogging && effortLogging.mode === "mixed-stripped") dqNotes.push(
      `Mixed RPE logging (effort known on ${effortLogging.sessionsCovered}/${effortLogging.sessionsTotal} top sets` +
      (effortLogging.switch
        ? `; RPE logging ${effortLogging.switch.direction} ~${effortLogging.switch.date}` : "") +
      `) — judged on unadjusted e1RM so eras stay comparable; the RIR adjustment alone would manufacture a step. Log RPE every top set (or never) and the adjustment returns.`);
    if (supersetContext && supersetContext.mode === "adjusted") dqNotes.push(
      `Superset context normalised: ${supersetContext.sessionsSuperset}/${supersetContext.sessionsTotal} sessions were supersets` +
      (supersetContext.partners.length
        ? ` (with ${supersetContext.partners.join(", ")})` : "") +
      (supersetContext.switch
        ? `; superset ${supersetContext.switch.direction} ~${supersetContext.switch.date}` : "") +
      ` — superset top sets run ${Math.abs(supersetContext.offsetPct)}% ${supersetContext.offsetKg < 0 ? "below" : "above"} solo at the same strength, so the verdict judges solo-equivalent e1RM (raw best ${supersetContext.rawPr} kg). A context step is not a strength step.`);
    else if (supersetContext && supersetContext.mode === "all-superset") dqNotes.push(
      `Every logged session is a superset${supersetContext.partners.length ? ` (with ${supersetContext.partners.join(", ")})` : ""} — the PR level is a superset-context level; a solo retest would likely read higher. Trend within the context still judges.`);
    else if (supersetContext && supersetContext.mode === "implausible-offset") dqNotes.push(
      `Superset sessions differ from solo by ${Math.abs(supersetContext.offsetPct)}% — too large to price as fatigue context (mislog or unit territory), so no context adjustment was made; the verdict may be reading the context step.`);
    else if (supersetContext && supersetContext.mode === "insufficient" &&
        supersetContext.sessionsSuperset > 0) dqNotes.push(
      `Only ${supersetContext.sessionsSuperset} superset session(s) against ${supersetContext.sessionsSolo} solo — too few to price the context offset, so sessions are judged unadjusted.`);
    if (effortLogging && effortLogging.dropsetsExcluded > 0) dqNotes.push(
      `${effortLogging.dropsetsExcluded} dropset(s) excluded from e1RM and hard-set volume — a dropset extends the previous set, it is not a normal hard set; counting it would fake volume changes when dropsets are added or removed.`);
    if (metric) dqNotes.push(
      `Judged on ${metric.label} per session (${metric.unit}) over ${metric.sessionsJudged} sessions — this exercise type has no e1RM, and none is invented.` +
      (metric.kind === "load-distance"
        ? " Load×distance prices the tradeoff: heavier-but-shorter at the same kg·m is the same work, not progress; either heavier at the same distance or farther at the same load moves it."
        : metric.kind === "reps"
        ? " Bodyweight drift changes what a rep costs; it is named as context, never converted with an invented fraction."
        : ""));
    if (metric && metric.loadChange) dqNotes.push(metric.withheldReason);
    if (noteContext && noteContext.deloadExcluded > 0) dqNotes.push(
      `${noteContext.deloadExcluded} noted deload session(s) excluded from the verdict series (${noteContext.deloadDates.join(", ")}) — planned light work is not stall evidence; volume counting still includes it.`);
    if (noteContext && noteContext.illnessExcluded > 0) dqNotes.push(
      `${noteContext.illnessExcluded} transient illness/life-disruption session(s) excluded from the verdict series — a sick week is not a strength reading. Era-scale disruption would stand as evidence instead.`);
    if (noteContext && noteContext.painSessions > 0 && !painEra) dqNotes.push(
      `Pain/injury noted on ${noteContext.painSessions} session(s) — named context, below the era threshold for a ranked cause.`);
    if (noteContext && noteContext.switch) dqNotes.push(noteContext.switch.withheldReason);
    else if (noteContext && noteContext.notedLabels.length) dqNotes.push(
      `Note context: ${noteContext.notedLabels.join("; ")} — no comparability break priced; verdict judges within the noted context as logged.`);
    if (recent.length < 4) dqNotes.push(`Only ${recent.length} recent session(s) in the last 6 weeks — too sparse to call a stall.`);
    else if (!recentEnough) dqNotes.push("Recent sessions are clustered within 2 weeks — trend evidence is thin.");
    if (bwRecent.length < 2 && !isTotal && !metric) dqNotes.push("No recent bodyweight trend — energy cause cannot be judged.");
    if (!metric && recent.some((p) => p.highRepOnly)) dqNotes.push("Some sessions are high-rep only; e1RM there is an estimate, not a measurement.");
    const rpeCoverage = effortLogging ? effortLogging.coverage
      : recent.length
      ? recent.filter((p) => p.rpeLogged).length / recent.length : null;
    if (!metric && rpeCoverage != null && rpeCoverage > 0 && rpeCoverage < 0.6 && recent.length >= 4 &&
        !(effortLogging && effortLogging.mode === "mixed-stripped"))
      dqNotes.push(`RPE logged on only ${recent.filter((p) => p.rpeLogged).length}/${recent.length} recent top sets — e1RM comparisons mix RPE-adjusted and unadjusted estimates; log it every time or never.`);
    const dataQuality = {
      score: clamp(100 - dqNotes.length * 18 - (s.length < 8 ? 15 : 0), 10, 100),
      label: dqNotes.length === 0 ? "solid" : dqNotes.length === 1 ? "usable, one gap" : "thin — treat as a lead, not a verdict",
      notes: dqNotes,
    };
    // Confounders: two ranked causes that may be ONE underlying story must
    // not read as two independent proofs. Named, and confidence discounted.
    const causeSet = new Set(ev.map((e) => e.cause));
    const confounders = [];
    if (causeSet.has("Volume dropped") && causeSet.has("Bodyweight falling"))
      confounders.push("Volume dropped + bodyweight falling may share one driver (deficit, life stress, illness) — treat as one story with two symptoms, not two independent proofs.");
    if (causeSet.has("Volume spike / fatigue") && causeSet.has("No deload in 8+ weeks"))
      confounders.push("Volume spike + no deload are the same fatigue story counted twice — the prescription (cut + light week) is one intervention, not two.");
    if (causeSet.has("Sessions too close together") && causeSet.has("Volume spike / fatigue"))
      confounders.push("Sessions too close together + volume spike are one recovery story — spacing the same volume out may fix both; do not cut volume AND reschedule in the same block or the retest cannot tell which worked.");
    if (causeSet.has("Training gap") && causeSet.has("Frequency dropped"))
      confounders.push("Training gap + frequency dropped overlap mechanically — the gap alone may explain both.");
    if (supersetContext && supersetContext.mode === "adjusted" &&
        causeSet.has("Volume spike / fatigue") &&
        (supersetContext.partnerMuscles || []).includes(muscle))
      confounders.push(`Volume spike may be the superset partner's sets (${supersetContext.partners.join(", ")}) arriving with the context switch — the step down is already priced as superset context, so do not also cut volume on this evidence alone.`);
    if (causeSet.has("Session-order pre-fatigue") &&
        (causeSet.has("Volume spike / fatigue") || causeSet.has("Volume concentrated in one day")))
      confounders.push("Session-order pre-fatigue + volume change may be one story — more work was added AND it landed before this lift. Restore the old order first (cheapest, one variable); only cut volume if the retest still fails.");
    const evScore = ev.reduce((a, e) => a + e.effectiveScore, 0);
    // Confidence follows the LEADING cause, not the pile (Monte Carlo
    // calibration: evScore>=6 piles were right LESS often than a single
    // solid cause — overlapping causes are one story, and a pile usually
    // means the lead is contested). Lead effectiveScore already prices
    // strength and timing. A second aligned solid cause adds a little;
    // confounders subtract. No lead = stall real, cause invisible: low.
    // Progressing confidence needs a beaten level, not just a slope: a
    // rising trend that has not beaten the corroborated level in 4+
    // weeks is capped low — slope inside a flat era is noise.
    const leadEv = ev[0] || null;
    const secondSolid = ev.slice(1).some((e) => e.strength !== "weak" && e.timing === "aligned");
    const confidenceScore = !stalled
      ? (progressing || recovering
          ? (weeksSincePR >= 4 ? 42
            : clamp(52 + (trendPct - 0.35) * 40 + (weeksSincePR < 2 ? 8 : 0) + (s.length >= 8 ? 4 : 0), 52, 86))
          : 38)
      : clamp((!leadEv ? 40 : leadEv.effectiveScore >= 3 ? 68
          : leadEv.effectiveScore >= 2 ? 57 : leadEv.effectiveScore >= 1.5 ? 48 : 36)
          + (secondSolid ? 4 : 0) + (dataQuality.score - 50) / 10
          - confounders.length * 5 - (boundaryFlags.length ? BOUNDARY_DISCOUNT : 0), 5, 80);
    const hasSolid = ev.some((e) => e.strength !== "weak");
    const confidence = !stalled
      ? (progressing || recovering
          ? (weeksSincePR >= 4 ? "low — trend up, level not beaten yet" : "high")
          : "low — signal is mixed")
      : confidenceScore >= 60 ? "medium-high" : hasSolid && confidenceScore >= 45 ? "medium"
      : "low — stall is real, cause is not in this data (sleep, stress, technique are invisible here)";

    // SISIR27 fatigue-regression route: triage of the 38 MC misses
    // (242/280) found the largest class was volume-spike truth read as
    // "stalled" — volume >=1.5x the earliest block and e1RM falling
    // >=0.15%/wk, but the era slope (climb included) diluted past the
    // -0.3 regressing gate. A stall whose volume jumped half again
    // while performance falls materially is going backwards, not
    // flat. Ablated on 8 seed bases (2,240 athletes): spike both
    // 227->267, net +38, cost 1 bw-fall + 1 gap read regressing;
    // progressing/unknown unchanged. Thresholds are the conservative
    // pair (1.5x / -0.15), not the argmax (-0.10 netted +41).
    const spikeEv = ev.find((x) => x.cause === "Volume spike / fatigue");
    const fatigueRegression = !!(stalled && !regressing && spikeEv &&
      spikeEv.volumeRatio >= 1.5 && trendPct <= -0.15);
    const verdict = (regressing || fatigueRegression) ? "regressing" : stalled ? "stalled"
      : progressing ? "progressing" : recovering ? "recovering"
      : slowing ? "slowing" : "unclear";
    const gaps = [];
    for (let i = 1; i < rawSeriesAll.length; i++) gaps.push((rawSeriesAll[i].t - rawSeriesAll[i - 1].t) / DAY);
    const medianGapDays = gaps.length ? median(gaps) : null;
    const phase = diagnose && !metric ? (() => {
      let splitT = onset ? onset.t : prPoint.t;
      if (s.filter((p) => p.t < splitT).length < 3)
        splitT = s[Math.floor(s.length / 2)].t; // flat from day one: compare halves
      return phaseComparison(workouts, name, muscle, s, splitT, bw);
    })() : null;
    // Staleness: judged as-of a date, or not claimed at all. A dormant
    // account's stall is history, and its next block is a re-entry ramp.
    const asOfT = opts.asOf ? d(opts.asOf) : null;
    const daysSinceLastSession = asOfT != null
      ? Math.max(0, Math.round((asOfT - lastT) / DAY)) : null;
    const stale = daysSinceLastSession != null && daysSinceLastSession > 28;
    const watchTrigger = slowing
      ? `Beat ${recentBest.toFixed(1)} ${metricUnit}${metric ? ` ${metric.label}` : " e1RM"} in one of the next 2 sessions and this stays a watch item; miss both and it becomes a stall autopsy. Change nothing until then — one variable at a time starts with patience.`
      : null;
    const proposal = stalled && metric && metric.kind !== "mixed" && !painEra
      ? buildMetricNextBlock({ name, muscle, metric, pr, evidence: ev,
          recentLevel: median(recent.map((p) => p.best)), recentLoadKg: median(recent.map((p) => p.topWeight)),
          recentDistanceM: median(recent.map((p) => p.bestDistanceM).filter(Boolean)),
          medianGapDays, stale, staleDays: daysSinceLastSession })
      : stalled && !metric && !painEra ? buildNextBlock({
      name, muscle, evidence: ev, volume: { now: volNow, before: volBefore }, pr, medianGapDays,
      recentTopWeight: isTotal ? median(recent.map((p) => p.addedKg))
        : median(recent.map((p) => p.topWeight)),
      totalLoad: isTotal ? { bodyweightNowKg: totalLoad.bodyweightNowKg } : null,
      verdict, stale, staleDays: daysSinceLastSession }) : null;
    // Do-nothing forecast: trend extended, band from recent scatter.
    // Deliberately unglamorous — its job is to price inaction, not predict.
    // SISIR24 walk-forward backtest (bandBacktest) showed the original
    // full extrapolation (trend x4, band = 1x scatter) held only ~15%
    // of past 4-week windows on stalled lifts: progress-era trend
    // overshoots the plateau it runs into. Recalibrated: trend damped
    // to 3 of 4 weeks, band 1.5x scatter (actual is a max of future
    // sessions, not a mean) — pooled coverage 51% -> 81% on sample
    // logs, and every lift still shows its own backtest beside the band.
    const meanRecent = recent.reduce((a, p) => a + p.best, 0) / Math.max(1, recent.length);
    const scatter = recent.length > 2
      ? Math.sqrt(recent.reduce((a, p) => a + (p.best - meanRecent) ** 2, 0) / recent.length) : 1;
    // SISIR26: the badge acts, not just labels. Walk-forward validation
    // on synthetic holdout lifts (bandBadgeValidation) showed a
    // "disagrees" band held only ~55% of next windows; widening that
    // band 1.5x raised prospective coverage ~8pp and improved the
    // Winkler interval score on every seed base tried, while an
    // empirical 80%-coverage widening bought coverage with too much
    // width (worse Winkler). Only disagrees widens; thresholds frozen.
    const bt = bandBacktest(s), badge = bandEvidenceBadge({ bandBacktest: bt });
    const bandWidenFactor = badge.level === "disagrees" ? 1.5 : 1;
    const bandKg = clamp(scatter * 1.5, 1.5, Math.max(1.5, pr * 0.075)) * bandWidenFactor;
    const forecast = {
      horizonWeeks: 4,
      projectedBestKg: recentBest + trend * 3,
      lowKg: recentBest + trend * 3 - bandKg,
      highKg: recentBest + trend * 3 + bandKg,
      bandKg, bandWidened: bandWidenFactor > 1, bandWidenFactor,
      // Touching the old PR repeatedly is the stall itself, not "0 weeks
      // to PR" — only a real upward trend earns a finite ETA.
      weeksToPRatTrend: trend > 0.05 ? Math.max(0, (pr - recentBest) / trend) : null,
    };
    const bestBlock = bestMuscleBlock(workouts, muscle);

    return { ...base, pr, weeksSincePR, slopeKgPerWeek: slope, robustSlopeKgPerWeek: robustSlope,
      trendKgPerWeek: trend, trendPctPerWeek: trendPct, eraTrendPctPerWeek: eraTrendPct, volatilityKg: volatility, recentBest, levelAgeWeeks, stalled, progressing, regressing: regressing || fatigueRegression, fatigueRegression, recovering, equipment: equipmentFor(name),
      severity, verdict, evidence: ev, counterEvidence: counter, confounders, boundaryFlags,
      selectiveAct: selectiveActRoute({ stalled, verdict, evidence: ev }),
      priorDecision: priorDecisionSheet(Math.round(confidenceScore), boundaryFlags),
      forecast, bandBacktest: bt, bandBadge: badge, bestBlock, muscleDaysPerWeek, confidence, onset, consistency, timeline,
      robustness: robustness(s, stalled, metric), relativeStrength, medianGapDays,
      phaseComparison: phase, spacing, sessionOrder, watchTrigger, rpeCoverage,
      stale, daysSinceLastSession,
      confidenceScore: Math.round(confidenceScore),
      // Band is the public claim; the /100 number is internal only (gap #6).
      confidenceBand: confidenceScore >= 75 ? "high" : confidenceScore >= 60 ? "medium-high"
        : confidenceScore >= 45 ? "medium" : "low",
      severityBand: !stalled ? null : severity >= 65 ? "severe" : severity >= 40 ? "established" : "early",
      dataQuality, blindSpots: blindSpots(noteContext),
      proposal, volume: { now: volNow, before: volBefore },
      frequency: { now: freqNow, before: freqBefore }, maxGapDays: Math.round(maxGap),
      spanWeeks: weeksBetween(firstT, lastT),
      aliases, unitSwitch, totalLoad, effortLogging, supersetContext,
      metric: metric || null, noteContext: noteContext || null, withheld: null,
      // Calibrated abstention (v0.23): across a suspected unit switch
      // every judgement field is withheld, however clean the eras look.
      // Load-era withholding (v0.27): duration/reps at a changed load
      // is a different test. Conservative directions survive (load up
      // + progressing, load down + regressing); the rest is withheld.
      ...(metric && metric.loadChange &&
          !((metric.loadChange.deltaKg > 0 && progressing) ||
            (metric.loadChange.deltaKg < 0 && regressing))
        ? { verdict: "unclear", stalled: false, progressing: false,
            regressing: false, recovering: false, severity: 0,
            severityBand: null, evidence: [], counterEvidence: [],
            confounders: [], boundaryFlags: [], priorDecision: null, proposal: null, watchTrigger: null,
            phaseComparison: null, onset: null,
            withheld: { kind: "load-change",
              reason: `verdict withheld — logged load changed ${metric.loadChange.loadThenKg} → ${metric.loadChange.loadNowKg} kg; ${metric.label} at a different load is not the same test.`,
              fix: "Judge each load era separately — retest at one load before calling a stall." },
            confidence: "low — verdict withheld across a logged load change",
            confidenceBand: "low", confidenceScore: 20,
            dataQuality: { ...dataQuality,
              score: Math.min(dataQuality.score, 30),
              label: "thin — treat as a lead, not a verdict" } } : {}),
      ...(noteContext && noteContext.switch ? { verdict: "unclear",
        stalled: false, progressing: false, regressing: false,
        recovering: false, severity: 0, severityBand: null,
        evidence: [], counterEvidence: [], confounders: [],
        proposal: null, watchTrigger: null, phaseComparison: null,
        onset: null,
        withheld: { kind: `${noteContext.switch.kind}-switch`,
          reason: `verdict withheld — noted ${noteContext.switch.kind} context change (${noteContext.switch.label}); the eras are not the same test.`,
          fix: "Judge each context era separately, or note the context every session and re-import." },
        confidence: "low — verdict withheld across a noted variant/equipment context change",
        confidenceBand: "low", confidenceScore: 20,
        dataQuality: { ...dataQuality,
          score: Math.min(dataQuality.score, 30),
          label: "thin — treat as a lead, not a verdict" } } : {}),
      ...(unitSwitch ? { verdict: "unclear", stalled: false,
        progressing: false, regressing: false, recovering: false,
        severity: 0, severityBand: null, evidence: [],
        counterEvidence: [], confounders: [], proposal: null,
        watchTrigger: null, phaseComparison: null, onset: null,
        withheld: { kind: "unit-switch",
          reason: `verdict withheld — suspected kg/lb unit switch on ${unitSwitch.date} (${unitSwitch.beforeKg} → ${unitSwitch.afterKg} kg typical e1RM).`,
          fix: "Fix the unit in the export and re-import; no stall call across a unit change." },
        confidence: "low — verdict withheld across a suspected kg/lb unit switch",
        confidenceBand: "low", confidenceScore: 20,
        dataQuality: { ...dataQuality,
          score: Math.min(dataQuality.score, 30),
          label: "thin — treat as a lead, not a verdict" } } : {}) };
  }

  // --- Test this diagnosis: pre-registered N-of-1 experiment + sensitivity --
  // An autopsy that cannot be proven wrong is a horoscope. Before the block
  // starts, the card writes down ONE hypothesis, what to hold steady, how
  // adherence is counted, and the week-5 decision rule for all three
  // outcomes (supports / weakens / inconclusive) — decided in advance, not
  // rationalised after. Honest label: a practical single-person test with
  // confounders, never causal proof.
  function sensitivityTornado(lift) {
    if (!lift || lift.verdict === "insufficient-data") return [];
    const rows = [];
    const loo = lift.robustness && lift.robustness.leaveOneOut;
    if (loo && loo.total)
      rows.push({ assumption: "No single session is a mislog",
        flipRisk: loo.fraction >= 0.9 ? "low" : loo.fraction >= 0.7 ? "medium" : "high",
        detail: `Removing any one session, the stall verdict holds in ${loo.holds}/${loo.total} checks.` +
          (loo.fraction < 0.9 ? " One heroic or sick day could be carrying this verdict." : "") });
    if (lift.metric)
      rows.push({ assumption: `Metric choice (${lift.metric.label})`,
        flipRisk: lift.metric.loadChange ? "high" : "medium",
        detail: lift.metric.loadChange
          ? lift.metric.withheldReason
          : `Verdict judges ${lift.metric.label} (${lift.metric.unit}) per session; a different summary (total volume, last set) could read differently — the best set is the comparable test.` });
    if (!lift.metric && lift.robustness && lift.robustness.altFormula)
      rows.push({ assumption: "e1RM formula choice (Epley vs Brzycki)",
        flipRisk: lift.robustness.altFormula.agrees ? "low" : "high",
        detail: lift.robustness.altFormula.agrees
          ? "Brzycki reaches the same verdict — the stall is not a formula artefact."
          : "Brzycki disagrees — this verdict depends on the formula. Treat it as provisional." });
    const top = (lift.evidence || [])[0];
    if (top)
      rows.push({ assumption: `Leading cause timing (${top.cause})`,
        flipRisk: top.timing === "aligned" ? "low" : top.timing === "after-onset" ? "high" : "medium",
        detail: top.timingNote || (top.timing === "aligned"
          ? "The cause started as the trend broke — timing fits."
          : "Timing is not established — the cause may be a fellow traveller, not the driver.") });
    const notes = (lift.dataQuality && lift.dataQuality.notes) || [];
    rows.push({ assumption: "Logged data is complete enough",
      flipRisk: lift.dataQuality && lift.dataQuality.score >= 80 ? "low"
        : lift.dataQuality && lift.dataQuality.score >= 55 ? "medium" : "high",
      detail: notes.length ? notes.join(" ")
        : `Data quality ${lift.dataQuality ? lift.dataQuality.label : "unknown"} over ${lift.sessions} sessions.` });
    if (lift.sessionOrder && lift.sessionOrder.status === "moved-later")
      rows.push({ assumption: "Logged exercise order = performed order",
        flipRisk: "medium",
        detail: `Session-order cause rests on recorded order in ${lift.sessionOrder.coveredSessions}/${lift.sessionOrder.totalSessions} sessions. If exercises are logged in a different order than performed, this cause evaporates — the train-it-first experiment is exactly how to find out.` });
    if (lift.totalLoad && lift.totalLoad.mode === "total")
      rows.push({ assumption: "Bodyweight readings + added-load logging convention",
        flipRisk: lift.totalLoad.loggingSwitch ||
            lift.totalLoad.sessionsCovered < lift.totalLoad.sessionsTotal
          ? "medium" : "low",
        detail: `Verdict is on total load (bodyweight ${lift.totalLoad.bodyweightThenKg} → ${lift.totalLoad.bodyweightNowKg} kg + added load), coverage ${lift.totalLoad.sessionsCovered}/${lift.totalLoad.sessionsTotal} sessions` +
          (lift.totalLoad.loggingSwitch
            ? `; a logging-convention switch on ${lift.totalLoad.loggingSwitch.date} was normalised — if that reading is wrong, the era levels shift.` : ".") });
    if (lift.effortLogging && lift.effortLogging.mode === "mixed-stripped")
      rows.push({ assumption: "RPE/effort logging comparability",
        flipRisk: "medium",
        detail: `Effort known on ${lift.effortLogging.sessionsCovered}/${lift.effortLogging.sessionsTotal} top sets` +
          (lift.effortLogging.switch
            ? `, RPE logging ${lift.effortLogging.switch.direction} ~${lift.effortLogging.switch.date}` : "") +
          ` — verdict judged on unadjusted e1RM; if effort itself changed with the logging, the eras differ in a way the log cannot price.` });
    if (lift.supersetContext && lift.supersetContext.mode === "adjusted")
      rows.push({ assumption: "Superset context offset is fatigue, not strength",
        flipRisk: "medium",
        detail: `${lift.supersetContext.sessionsSuperset}/${lift.supersetContext.sessionsTotal} sessions were supersets${lift.supersetContext.partners.length ? ` (with ${lift.supersetContext.partners.join(", ")})` : ""}; offset priced at ${lift.supersetContext.offsetKg} kg (${lift.supersetContext.offsetPct}%) with trend held separate, verdict on solo-equivalent e1RM (raw best ${lift.supersetContext.rawPr} kg). If strength itself stepped at the switch, eras differ by more than context.` });
    if (lift.noteContext && (lift.noteContext.switch ||
        lift.noteContext.painSessions >= 3 ||
        lift.noteContext.deloadExcluded > 0 ||
        lift.noteContext.illnessExcluded > 0))
      rows.push({ assumption: "Notes categorisation (pain/deload/variant/equipment words)",
        flipRisk: lift.noteContext.switch ? "high" : "medium",
        detail: lift.noteContext.switch
          ? lift.noteContext.switch.withheldReason
          : `Verdict uses categorised notes (${lift.noteContext.notedLabels.join("; ") || "pain/illness/deload counts"}; ${lift.noteContext.deloadExcluded} deload + ${lift.noteContext.illnessExcluded} illness session(s) excluded). If the words meant something else, the era reading changes — raw notes are never exported, only categories.` });
    if ((lift.confounders || []).length)
      rows.push({ assumption: "Causes are independent",
        flipRisk: "medium",
        detail: "Overlapping causes are one story, not separate proofs — confidence is already discounted for this." });
    const order = { high: 0, medium: 1, low: 2 };
    return rows.sort((a, b) => order[a.flipRisk] - order[b.flipRisk]);
  }

  function experimentCard(lift, opts = {}) {
    if (!lift || !lift.stalled || !lift.proposal) return null;
    const top = (lift.evidence || [])[0] || null;
    const cause = top ? top.cause : "no visible cause in this data";
    const intervention = lift.proposal.changes[0] || null;
    const pr = +lift.pr.toFixed(1);
    const targetSets = lift.proposal.weeks.map((w) => w.targetMuscleSets);
    const isMetric = lift.proposal.kind === "metric";
    const unitLabel = isMetric ? `${pr} ${lift.proposal.unit} ${lift.metric.label}` : `${pr} kg e1RM`;
    const adherenceBar = Math.max(1, Math.round((lift.frequency ? lift.frequency.now : 1) * 4));
    return {
      lift: lift.name, muscle: lift.muscle,
      hypothesis: top
        ? `If "${cause}" is the limiter, fixing it for 4 weeks should move the week-5 retest above ${unitLabel}.`
        : `No cause is visible in this data. The block is a probe: if the week-5 retest moves above ${unitLabel}, the stimulus was the limiter; if not, the limiter is outside the log (sleep, stress, technique, pain).`,
      leadingCause: cause,
      // SISIR41: a spike-led card is opt-in by construction; the
      // shipped default outside this card is hold (break-even 0.82).
      // SISIR47: the selective-act route (sisir46) now drives the
      // card too - a moderate/confounded lead that selective-act
      // holds no longer reads "standard"; it is a second-look
      // opt-in naming the competing causes and the hold reasons.
      selectiveAct: (() => { const sa = lift.selectiveAct ||
          selectiveActRoute(lift);
        return { ...sa,
          competingCauses: (lift.evidence || []).slice(0, 2)
            .map((e) => e.cause) }; })(),
      routing: top && top.cause === "Volume spike / fatigue"
        ? "hold-default-opt-in-experiment"
        : ((lift.selectiveAct || selectiveActRoute(lift)).act
          ? "selective-act" : "hold-second-look"),
      optIn: !!(top && top.cause === "Volume spike / fatigue") ||
        !(lift.selectiveAct || selectiveActRoute(lift)).act,
      breakEvenPrior: top && top.cause === "Volume spike / fatigue"
        ? 0.82 : null,
      confidenceBand: lift.confidenceBand || "low",
      intervention: intervention ? intervention.label : lift.proposal.title,
      interventionDetail: intervention ? intervention.detail : "",
      holdSteady: isMetric ? [
        "Same exercise variation and test conditions all 4 weeks",
        ...(lift.metric.kind === "load-distance"
          ? ["Same carry load all 4 weeks — distance is the variable, heavier-but-shorter is not progress"]
          : lift.metric.kind === "reps"
          ? ["Log bodyweight weekly — reps are judged as reps, drift is named not converted"]
          : ["Same logged load all 4 weeks — a load change is a different test"]),
        "No new exercises for this muscle mid-block",
        "Log every session, including bad ones — missing logs void the test",
      ] : [
        "Same exercise variation for the top set all 4 weeks",
        "Bodyweight within ~1 kg of today (log it weekly)",
        "No new exercises for this muscle mid-block",
        "Log every session, including bad ones — missing logs void the test",
      ],
      adherence: {
        sessionsTarget: adherenceBar,
        rule: `At least ${adherenceBar} logged ${lift.name} sessions in 4 weeks and ~${targetSets[0]} ${lift.muscle} sets/week (week 4 deload ~${targetSets[3]}). Below that, the result is inconclusive — not a failed diagnosis.`,
        checklist: ["Week 1 sessions logged", "Week 2 sessions logged",
          "Week 3 sessions logged", "Week 4 deload logged",
          "Bodyweight logged weekly", "Week 5 retest attempted"],
      },
      decisionRule: {
        ...(isMetric
          ? { attempts: lift.proposal.retest.attempts, unit: lift.proposal.unit }
          : { retestAttemptsKg: lift.proposal.retest.attemptsKg,
              attemptsKg: lift.proposal.retest.attemptsKg }),
        supports: `Retest ${isMetric ? lift.metric.label : "e1RM"} above ${unitLabel} with adherence met → diagnosis supported; keep the change, re-run the autopsy next block.`,
        weakens: `Retest at or below ${unitLabel} with adherence met → leading diagnosis was wrong or insufficient; do not repeat the same block louder — re-run the autopsy and test the next suspect.`,
        inconclusive: "Adherence missed, illness/injury, or bodyweight swung >2 kg → no verdict. Extend 2 weeks or restart; do not count it either way.",
      },
      sensitivity: sensitivityTornado(lift),
      honesty: "A practical N-of-1 test with confounders — it can weaken a diagnosis, it cannot prove causality.",
      startDate: opts.startDate || null,
    };
  }


  // Pre-commitment checksum (panel: an editable pre-registration is just
  // journaling). FNV-1a over the card's decision-relevant fields + start
  // date; printed on the card/.ics so a quietly revised rule no longer
  // matches the checksum the lifter committed to. Tamper-evident, not
  // tamper-proof — stated as such.
  function experimentChecksum(card, startDate) {
    if (!card) return null;
    const canon = [card.lift, card.leadingCause, card.hypothesis,
      card.intervention, card.adherence.rule,
      card.decisionRule.supports, card.decisionRule.weakens,
      card.decisionRule.inconclusive, startDate || card.startDate || ""].join("\u0000");
    let h = 0x811c9dc5;
    for (let i = 0; i < canon.length; i++)
      h = Math.imul(h ^ canon.charCodeAt(i), 0x01000193) >>> 0;
    return `sp-${h.toString(16).padStart(8, "0")}`;
  }

  const icsEscape = (t) => String(t ?? "").replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  // Calendar check-ins for the experiment: 4 weekly adherence checks + the
  // week-5 retest. Deterministic from startDate (YYYY-MM-DD) so tests pin it.
  function experimentIcs(card, startDate) {
    if (!card) return "";
    const start = d(startDate || card.startDate || "2027-01-04");
    if (!Number.isFinite(start)) throw new Error("startDate must be YYYY-MM-DD");
    const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const events = [];
    for (let wk = 1; wk <= 5; wk++) {
      const t = start + (wk - 1) * 7 * DAY;
      const title = wk < 5
        ? `Stallpoint check-in wk ${wk}: ${card.lift} adherence`
        : `Stallpoint week-5 retest: ${card.lift}`;
      const desc = wk < 5
        ? `${card.adherence.rule} Hypothesis: ${card.hypothesis}`
        : `Attempts: ${card.decisionRule.attempts ? `${card.decisionRule.attempts.join(" / ")} ${card.decisionRule.unit}` : `${card.decisionRule.retestAttemptsKg.join(" / ")} kg`}. ${card.decisionRule.supports} ${card.decisionRule.weakens} Checksum ${experimentChecksum(card, startDate || card.startDate)}.`;
      events.push(["BEGIN:VEVENT",
        `UID:stallpoint-${card.lift.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-wk${wk}@stallpoint`,
        `DTSTAMP:${stamp(start)}`, `DTSTART:${stamp(t)}`, `DTEND:${stamp(t + 3600000)}`,
        `SUMMARY:${icsEscape(title)}`, `DESCRIPTION:${icsEscape(desc)}`,
        "END:VEVENT"].join("\r\n"));
    }
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Stallpoint//Experiment//EN",
      ...events, "END:VCALENDAR"].join("\r\n") + "\r\n";
  }

  function experimentCardText(card) {
    if (!card) return "";
    return [`TEST THIS DIAGNOSIS — ${card.lift} (${card.muscle})`,
      `Hypothesis: ${card.hypothesis}`,
      `Confidence: ${card.confidenceBand} (band, not a calibrated probability)`,
      ...(card.selectiveAct ? [`Selective-act route: ` +
        `${card.selectiveAct.act ? "ACT" : "HOLD (second-look opt-in)"}` +
        ` - lead ${card.selectiveAct.leadCause || "none"} ` +
        `(${card.selectiveAct.leadStrength || "none"}, margin ` +
        `${card.selectiveAct.margin})` +
        (card.selectiveAct.reasons.length
          ? `; hold reasons: ${card.selectiveAct.reasons.join("; ")}`
          : "") +
        (card.selectiveAct.act && card.selectiveAct.confounderCheck
          ? `; BEFORE acting, confounder check - did any of ` +
            `${card.selectiveAct.confounderCheck.join(", ")} change ` +
            `when the stall started? If yes OR unsure, hold ` +
            `(second-look): a clear lead can be a symptom, not ` +
            `the cause; unknown/missing answers demote too - ` +
            `the gate is fail-closed (sisir48/49)`
          : "")] : []),
      `Intervention: ${card.intervention}${card.interventionDetail ? ` — ${card.interventionDetail}` : ""}`,
      "Hold steady:", ...card.holdSteady.map((x) => `  - ${x}`),
      `Adherence: ${card.adherence.rule}`,
      "Decision rule (written before the block starts):",
      `  Supports: ${card.decisionRule.supports}`,
      `  Weakens: ${card.decisionRule.weakens}`,
      `  Inconclusive: ${card.decisionRule.inconclusive}`,
      "What could flip this diagnosis:",
      ...card.sensitivity.map((r) => `  [${r.flipRisk}] ${r.assumption} — ${r.detail}`),
      `Pre-commitment checksum: ${experimentChecksum(card)} (tamper-evident: a revised rule will not match)`,
      card.honesty].join("\n");
  }

  function blindSpots(noteContext) {
    const spots = ["sleep", "stress", "technique", "pain / injury",
      "food quality", "life schedule"];
    // Pain noted in the log is not a blind spot for this lift.
    return noteContext && noteContext.painSessions > 0
      ? spots.filter((x) => x !== "pain / injury") : spots;
  }

  function analyseAthlete(athlete, opts = {}) {
    athlete = athlete || {};
    const groups = new Map(); // key → {names: Map, muscles: Map} for mode pick
    for (const w of athlete.workouts || [])
      for (const ex of w.exercises || []) {
        const k = liftKey(ex);
        if (!groups.has(k)) groups.set(k, { names: new Map(), muscles: new Map() });
        const g = groups.get(k);
        g.names.set(ex.name, (g.names.get(ex.name) || 0) + 1);
        g.muscles.set(ex.muscle, (g.muscles.get(ex.muscle) || 0) + 1);
      }
    const mode = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
    return [...groups.entries()]
      .map(([k, g]) => analyseLift(athlete.workouts, athlete.bodyweight,
        mode(g.names), mode(g.muscles), k,
        { asOf: opts.asOf || athlete.asOf || null,
          aliases: [...g.names.entries()].sort((a, b) => b[1] - a[1])
            .map(([n]) => n) }))
      .sort((a, b) => (b.stalled - a.stalled) || (b.severity || 0) - (a.severity || 0)
        || (b.weeksSincePR || 0) - (a.weeksSincePR || 0));
  }

  // Cross-lift pattern: WHERE the stalls sit is itself a diagnosis.
  // Everything flat = systemic (energy/fatigue/life); one muscle flat
  // while others climb = local programming; one lift = lift-specific.
  // With a single judged lift we say we cannot tell, rather than guess.
  function crossLiftPattern(lifts) {
    const judged = lifts.filter((l) => l.verdict !== "insufficient-data");
    const stalled = judged.filter((l) => l.stalled);
    const progressing = judged.filter((l) => l.progressing);
    const sMuscles = [...new Set(stalled.map((l) => l.muscle))];
    const pMuscles = [...new Set(progressing.map((l) => l.muscle))];
    let type, label, detail;
    if (!stalled.length) { type = "none"; label = "No stall pattern";
      detail = "No judged lift is stalled, so there is no pattern to read."; }
    else if (judged.length === 1) { type = "single-lift"; label = "Single judged lift — pattern unknowable";
      detail = "Only one lift has enough data; systemic vs local cannot be told apart yet. Log a second lift and this resolves."; }
    else if (sMuscles.length >= 2 && !progressing.length) { type = "systemic"; label = "Systemic stall";
      detail = `Stalls span ${sMuscles.join(", ")} with nothing progressing — that shape points at the system (energy, fatigue, life load), not at one exercise's programming.`; }
    else if (sMuscles.length >= 2) { type = "mixed"; label = "Mixed pattern";
      detail = `Stalls span ${sMuscles.join(", ")} while ${progressing.map((l) => l.name).join(", ")} still climbs — partly systemic, partly local; treat the shared causes first.`; }
    else if (stalled.length >= 2) { type = "muscle-local"; label = `${sMuscles[0]}-local stall`;
      detail = progressing.length
        ? `All ${stalled.length} stalled lifts are ${sMuscles[0]} while ${progressing.map((l) => l.name).join(", ")} progresses — a local programming problem, not a whole-body one.`
        : `All judged lifts are ${sMuscles[0]} and all are stalled — local and systemic cannot be told apart until another muscle is logged.`; }
    else { type = "lift-specific"; label = "Lift-specific stall";
      detail = `Only ${stalled[0].name} is stalled${progressing.length ? ` while ${progressing.map((l) => l.name).join(", ")} climbs` : ""} — look at this lift's own stimulus before touching the whole program.`; }
    // Shared causes counted once (gap #5): the same bodyweight fall on
    // three lifts is one story, not three independent proofs. Per-lift
    // evidence stays visible; the pattern names the sharing.
    const causeCounts = new Map();
    for (const l of stalled) for (const e of l.evidence || [])
      causeCounts.set(e.cause, (causeCounts.get(e.cause) || 0) + 1);
    const sharedCauses = [...causeCounts.entries()].filter(([, n]) => n >= 2)
      .map(([cause, lifts]) => ({ cause, lifts }))
      .sort((a, b) => b.lifts - a.lifts);
    return { type, label, detail, stalledMuscles: sMuscles, progressingMuscles: pMuscles,
      judgedLifts: judged.length, sharedCauses };
  }


  // Data readiness: every account state is useful, none is a dead end.
  // Judges test their own (possibly sparse/progressing) accounts — the
  // autopsy must say exactly what it can/cannot judge and what logging
  // would unlock a sharper verdict, instead of a bare "no stall".
  function dataReadiness(athlete, lifts) {
    const workouts = athlete.workouts || [];
    const dates = workouts.map((w) => w.date).filter(Boolean).sort();
    const spanWeeks = dates.length > 1 ? +weeksBetween(d(dates[0]), d(dates[dates.length-1])).toFixed(1) : 0;
    const judged = lifts.filter((l) => l.verdict !== "insufficient-data" && !l.withheld).length;
    const withheldCount = lifts.filter((l) => l.withheld).length;
    const bwPoints = (athlete.bodyweight || []).length;
    let sets = 0, rpeSets = 0;
    for (const w of workouts) for (const ex of w.exercises || [])
      for (const x of ex.sets || []) { if (isDropset(x)) continue;
        sets++; if (effortRpe(x) != null) rpeSets++; }
    const rpeCoveragePct = sets ? Math.round(100 * rpeSets / sets) : 0;
    const missing = [];
    if (!workouts.length) missing.push("no workouts logged yet — log 4+ sessions of one lift over 4+ weeks");
    else if (judged === 0 && withheldCount) missing.push(`verdict withheld on ${withheldCount} lift(s) — fix the named era issue above to unlock judging; more logging across the same break will not`);
    else if (judged === 0) missing.push("no lift has 4+ comparable sessions yet — keep logging the same lifts; a stall needs a history to stall against");
    if (spanWeeks < 6 && workouts.length) missing.push(`only ${spanWeeks} weeks of history — 6+ weeks separates a stall from a bad fortnight`);
    if (bwPoints < 2) missing.push("bodyweight rarely logged — the energy/relative-strength cause stays invisible without it");
    if (rpeCoveragePct < 20 && sets) missing.push(`RPE on ${rpeCoveragePct}% of sets — effort is guessed, not measured`);
    const grade = judged >= 2 && spanWeeks >= 8 ? "A" : judged >= 1 && spanWeeks >= 6 ? "B"
      : judged >= 1 ? "C" : "D";
    const label = { A: "full autopsy", B: "autopsy with blind spots named",
      C: "early read — verdict provisional", D: "not enough history to judge yet" }[grade];
    return { grade, label, workouts: workouts.length, spanWeeks, judgedLifts: judged,
      totalLifts: lifts.length, bodyweightPoints: bwPoints, rpeCoveragePct, missing,
      nextAction: missing[0] || "History is deep enough — re-run after the next block to test the diagnosis." };
  }

  function summarise(athlete, opts = {}) {
    athlete = athlete || {};
    const lifts = analyseAthlete(athlete, opts);
    const stalled = lifts.filter((l) => l.stalled);
    const progressing = lifts.filter((l) => l.progressing);
    const pattern = crossLiftPattern(lifts);
    const withheld = lifts.filter((l) => l.withheld);
    const headline = stalled.length
      ? `${stalled[0].name} is the priority: ${stalled[0].verdict} for ${stalled[0].weeksSincePR.toFixed(0)} weeks` +
        (stalled[0].evidence[0] ? `, leading suspect — ${stalled[0].evidence[0].cause.toLowerCase()}.` : ", cause not visible in this data.")
      : withheld.length
        ? `${withheld[0].name}: ${withheld[0].withheld.reason} ${withheld[0].withheld.fix}`
      : progressing.length
        ? `Nothing is stalled. ${progressing.map((l) => l.name).join(", ")} still climbing — leave the program alone.`
        : "No clear stall and no clear progress yet — more logged weeks will sharpen this.";
    const fullHeadline = stalled.length && (pattern.type === "systemic" || pattern.type === "muscle-local")
      ? `${headline} Pattern: ${pattern.label.toLowerCase()}.` : headline;
    const asOf = opts.asOf || athlete.asOf || null;
    const lastWorkoutDate = (athlete.workouts || []).map((w) => w.date).sort().pop() || null;
    const daysSinceLastWorkout = asOf && lastWorkoutDate
      ? Math.max(0, Math.round((d(asOf) - d(lastWorkoutDate)) / DAY)) : null;
    const staleness = { asOf, lastWorkoutDate, daysSinceLastWorkout,
      stale: daysSinceLastWorkout != null && daysSinceLastWorkout > 28 };
    const datedHeadline = staleness.stale
      ? `Last workout was ${Math.round(daysSinceLastWorkout / 7)} weeks ago (${lastWorkoutDate}) — this autopsy describes that block, not today. ${fullHeadline}`
      : fullHeadline;
    const readiness = dataReadiness(athlete, lifts);
    // A withheld verdict outranks the generic readiness-D headline: the
    // history may be deep (16 sessions) yet incomparable, and "keep
    // logging" would bury the exact fix (sisir19 mixed/bodyweight).
    const finalHeadline = readiness.grade === "D" && !withheld.length
      ? `Not enough history to judge a stall yet — and Stallpoint will not fake one. ${readiness.nextAction}.`
      : datedHeadline;
    return { lifts, stalled: stalled.length, progressing: progressing.length,
      headline: finalHeadline, pattern, staleness, readiness,
      experiments: stalled.map((l) => experimentCard(l)).filter(Boolean),
      heatmap: muscleHeatmap(athlete.workouts, 8) };
  }

  // Shareable autopsy card: plain text a user can paste anywhere. Synthetic
  // labelling is carried in the card itself so a screenshot cannot launder
  // demo data into a real claim.
  function autopsyCard(summary, opts = {}) {
    const lines = [`STALLPOINT — plateau autopsy${opts.label ? ` (${opts.label})` : ""}`,
      summary.headline, ""];
    if (summary.readiness) lines.push(`Data readiness ${summary.readiness.grade} (${summary.readiness.label}): ${summary.readiness.workouts} workouts over ${summary.readiness.spanWeeks} wks, ${summary.readiness.judgedLifts}/${summary.readiness.totalLifts} lifts judgeable.` + (summary.readiness.missing.length ? ` Missing: ${summary.readiness.missing.join("; ")}.` : ""), "");
    if (summary.pattern && summary.pattern.type !== "none") {
      lines.push(`Pattern: ${summary.pattern.label} — ${summary.pattern.detail}`);
      for (const c of summary.pattern.sharedCauses || [])
        lines.push(`Shared cause (counted once, not per lift): ${c.cause} — appears on ${c.lifts} stalled lifts.`);
      lines.push("");
    }
    for (const l of summary.lifts) {
      if (l.verdict === "insufficient-data") {
        lines.push(l.withheld
          ? `${l.name}: ${l.withheld.reason} ${l.withheld.fix}`
          : `${l.name}: too little data to judge (${l.sessions} sessions) — no diagnosis made.`);
        continue;
      }
      lines.push(`${l.name}: ${l.verdict}` +
        (l.stalled ? ` · severity ${l.severityBand || "early"} · ${l.weeksSincePR.toFixed(0)} wks since near-PR` : "") +
        (l.metric
          ? ` · ${l.metric.label} ${l.pr.toFixed(1)} ${l.metric.unit} · trend ${l.trendKgPerWeek >= 0 ? "+" : ""}${l.trendKgPerWeek.toFixed(2)} ${l.metric.unit}/wk`
          : ` · best e1RM ${l.pr.toFixed(1)} kg · trend ${l.trendKgPerWeek >= 0 ? "+" : ""}${l.trendKgPerWeek.toFixed(2)} kg/wk`));
      if (l.metric)
        lines.push(`  Metric: judged on ${l.metric.label} (${l.metric.unit}), ${l.metric.sessionsJudged} sessions — no e1RM invented for this exercise type.` +
          (l.metric.loadChange
            ? ` Logged load changed ${l.metric.loadChange.loadThenKg} → ${l.metric.loadChange.loadNowKg} kg; verdict withheld across the load change unless its direction is conservative.` : ""));
      if (l.unitSwitch)
        lines.push(`  Verdict withheld: suspected kg/lb unit switch on ${l.unitSwitch.date} (${l.unitSwitch.beforeKg} → ${l.unitSwitch.afterKg} kg typical e1RM, ${l.unitSwitch.ratio}x). Fix the unit in the export and re-import.`);
      if (l.withheld && !l.unitSwitch)
        lines.push(`  Withheld: ${l.withheld.reason} ${l.withheld.fix}`);
      if (l.totalLoad && l.totalLoad.mode === "total")
        lines.push(`  Total load: judged on bodyweight (${l.totalLoad.bodyweightThenKg} → ${l.totalLoad.bodyweightNowKg} kg) + added load, coverage ${l.totalLoad.sessionsCovered}/${l.totalLoad.sessionsTotal} sessions` +
          (l.totalLoad.loggingSwitch
            ? `; logging-convention switch ${l.totalLoad.loggingSwitch.date} normalised.` : "."));
      if (l.effortLogging && l.effortLogging.mode === "mixed-stripped")
        lines.push(`  Mixed RPE logging (${l.effortLogging.sessionsCovered}/${l.effortLogging.sessionsTotal} top sets` +
          (l.effortLogging.switch
            ? `; RPE logging ${l.effortLogging.switch.direction} ~${l.effortLogging.switch.date}` : "") +
          `) — judged on unadjusted e1RM so eras stay comparable.`);
      if (l.effortLogging && l.effortLogging.dropsetsExcluded > 0)
        lines.push(`  Dropsets excluded from e1RM/hard-set volume: ${l.effortLogging.dropsetsExcluded} set(s).`);
      if (l.supersetContext && l.supersetContext.mode === "adjusted")
        lines.push(`  Superset context: ${l.supersetContext.sessionsSuperset}/${l.supersetContext.sessionsTotal} sessions supersets${l.supersetContext.partners.length ? ` with ${l.supersetContext.partners.join(", ")}` : ""}${l.supersetContext.switch ? `, superset ${l.supersetContext.switch.direction} ~${l.supersetContext.switch.date}` : ""} — judged on solo-equivalent e1RM (offset ${l.supersetContext.offsetKg} kg, raw best ${l.supersetContext.rawPr} kg).`);
      else if (l.supersetContext && l.supersetContext.mode === "all-superset")
        lines.push(`  Superset context: every session is a superset — PR is a superset-context level.`);
      if (l.noteContext && (l.noteContext.painSessions ||
          l.noteContext.illnessSessions || l.noteContext.deloadSessions ||
          l.noteContext.notedLabels.length))
        lines.push(`  Notes context (categories only, raw notes never exported): pain ${l.noteContext.painSessions} session(s), illness/life ${l.noteContext.illnessSessions}, deload ${l.noteContext.deloadSessions}` +
          (l.noteContext.deloadExcluded || l.noteContext.illnessExcluded
            ? `; ${l.noteContext.deloadExcluded} deload + ${l.noteContext.illnessExcluded} illness session(s) excluded from verdict` : "") +
          (l.noteContext.notedLabels.length
            ? `; ${l.noteContext.notedLabels.join("; ")}` : "") +
          (l.noteContext.switch
            ? `; verdict withheld across noted ${l.noteContext.switch.kind} context change (${l.noteContext.switch.label}).` : "."));
      if (l.aliases && l.aliases.length > 1)
        lines.push(`  Name variants merged as one lift: ${l.aliases.map((a) => `"${a}"`).join(" + ")}.`);
      for (const e of (l.evidence || []).slice(0, 2))
        lines.push(`  #${e.rank} ${e.cause}${e.certainty === "uncertain" ? " (cause uncertain" + (e.contestedBy && e.contestedBy.length ? `, contested by ${e.contestedBy.join(" + ")}` : ", indistinguishable from silent illness/stress in log data") + ")" : ""} (${e.strength}` +
          `${e.timing === "aligned" ? ", aligned with onset" : e.timing === "after-onset" ? ", started after onset — demoted" : ""}) — ${e.action}` +
          (e.volumeRatio ? ` [auditable: volume ${e.volumeSetsRef} → ${e.volumeSetsNow} hard sets/wk = ${e.volumeRatio}x, ${e.volumeWindow}; fatigue route needs >=1.5x]` : ""));
      if (l.consistency)
        lines.push(`  Consistency: ${l.consistency.label} — typical session ${l.consistency.recentMedianKg.toFixed(1)} ${l.metric ? l.metric.unit : "kg e1RM"}, best ${l.consistency.recentBestKg.toFixed(1)} ${l.metric ? l.metric.unit : "kg"}, ${l.consistency.nearMissSessions} near-miss session(s) within 2.5% of PR.`);
      if (l.stalled && l.forecast)
        lines.push(`  If nothing changes: ~${l.forecast.projectedBestKg.toFixed(1)} ${l.metric ? l.metric.unit : "kg"} in 4 wks ` +
          `(band ${l.forecast.lowKg.toFixed(1)}–${l.forecast.highKg.toFixed(1)}). ` +
          `Diagnosis confidence: ${l.confidenceBand || "low"} (band, not a calibrated probability).`);
      if (l.sessionOrder && l.sessionOrder.status === "moved-later")
        lines.push(`  Session order: exercise #${l.sessionOrder.slotBefore + 1} \u2192 #${l.sessionOrder.slotNow + 1}, weighted sets before it ${l.sessionOrder.preFatigueBefore} \u2192 ${l.sessionOrder.preFatigueNow}` +
          (l.sessionOrder.perfGapPct != null ? `; fresh sessions run ${l.sessionOrder.perfGapPct.toFixed(1)}% above pre-fatigued ones.` : "; effect unpriced — too few comparable sessions."));
      else if (l.sessionOrder && l.sessionOrder.status === "insufficient-ordering-data" && l.stalled)
        lines.push(`  Session order: not judged — ${l.sessionOrder.detail}`);
      if (l.phaseComparison)
        lines.push(`  Last time it worked (split ${l.phaseComparison.splitDate}): ${l.phaseComparison.summary}`);
      if (l.priorDecision) lines.push(`  Prior decision sheet: ${l.priorDecision.label}; confidence band ${l.priorDecision.shippedBand} at shipped discount 0, ${l.priorDecision.worstPriorBand} if fatigue-true share reaches 0.90 (break-even prior 0.60). Locked action: ${l.priorDecision.lockedAction}.`);
      if (l.watchTrigger) lines.push(`  Watch trigger: ${l.watchTrigger}`);
      if (l.onset)
        lines.push(`  Trend broke ~${l.onset.date} (+${l.onset.beforeSlopeKgPerWeek.toFixed(2)} → ${l.onset.afterSlopeKgPerWeek.toFixed(2)} ${l.metric ? l.metric.unit : "kg"}/wk).`);
      if (l.robustness)
        lines.push(`  Verdict robustness: ${l.robustness.label} (holds in ${l.robustness.leaveOneOut.holds}/${l.robustness.leaveOneOut.total} leave-one-out checks${l.metric ? "" : `; Brzycki formula ${l.robustness.altFormula.agrees ? "agrees" : "DISAGREES"}`}).`);
      if (l.relativeStrength && Math.abs(l.relativeStrength.changePct) >= 3)
        lines.push(`  Relative strength: ${l.relativeStrength.prPerKgBw.toFixed(2)} → ${l.relativeStrength.nowPerKgBw.toFixed(2)} e1RM/kg bodyweight (${l.relativeStrength.changePct >= 0 ? "+" : ""}${l.relativeStrength.changePct.toFixed(1)}%).`);
      if (l.proposal && l.proposal.kind === "metric") {
        lines.push(`  Next session: ${l.proposal.nextSession.label}.`);
        lines.push(`  Next block: ${l.proposal.changes.length} proposed change(s), ` +
          `week-5 retest attempts ${l.proposal.retest.attempts.join(" / ")} ${l.proposal.unit}.`);
      } else if (l.proposal) {
        lines.push(`  Next session: top set ${l.proposal.nextSession.topSet.sets} × ${l.proposal.nextSession.topSet.reps} @ ${l.proposal.nextSession.topSet.loadKg} kg` +
          (l.proposal.nextSession.topSet.totalLoadKg != null
            ? ` added (total ~${l.proposal.nextSession.topSet.totalLoadKg} kg).` : "."));
        lines.push(`  Next block: ${l.proposal.changes.length} proposed change(s), ` +
          `week-5 retest attempts ${l.proposal.retest.attemptsKg.join(" / ")} kg.`);
      }
    }
    for (const ex of summary.experiments || [])
      lines.push("", experimentCardText(ex));
    lines.push("", "Blind spots (not in Hevy, not in this diagnosis): sleep, stress, technique, pain, food quality, life schedule — except where your own notes name them, in which case they are evidence above, categorised only.");
    if (opts.synthetic) lines.push("DEMO: synthetic athlete, real engine. No real user data.");
    return lines.join("\n");
  }

  // Portable autopsy JSON: the analysis, not the raw history. A user can
  // hand this to a coach or keep it when leaving any platform.
  function autopsyJson(summary, opts = {}) {
    return JSON.stringify({ tool: "Stallpoint", version: "0.76.0",
      label: opts.label || null, synthetic: !!opts.synthetic,
      headline: summary.headline, pattern: summary.pattern || null,
      staleness: summary.staleness || null, readiness: summary.readiness || null,
      lifts: summary.lifts.map((l) => ({ name: l.name, muscle: l.muscle,
        verdict: l.verdict, sessions: l.sessions, withheld: l.withheld || null,
        ...(l.verdict === "insufficient-data" ? {} : {
          prKg: +l.pr.toFixed(1), weeksSincePR: +l.weeksSincePR.toFixed(1),
          trendKgPerWeek: +l.trendKgPerWeek.toFixed(2), severity: l.severity,
          confidenceBand: l.confidenceBand || null, equipment: l.equipment || null,
          onset: l.onset ? { date: l.onset.date } : null,
          robustness: l.robustness ? l.robustness.label : null,
          evidence: (l.evidence || []).map((e) => ({ rank: e.rank, cause: e.cause,
            strength: e.strength, sinceDate: e.sinceDate, timing: e.timing,
            volumeRatio: e.volumeRatio ?? null,
            volumeSetsNow: e.volumeSetsNow ?? null,
            volumeSetsRef: e.volumeSetsRef ?? null,
            volumeWindow: e.volumeWindow ?? null,
            certainty: e.certainty ?? null,
            contestedBy: e.contestedBy ?? null,
            boundaryFlag: !!e.boundaryFlag,
            bwSlopeKgPerWeek: e.bwSlopeKgPerWeek ?? null })),
          fatigueRegression: !!l.fatigueRegression,
          boundaryFlags: l.boundaryFlags || [],
          priorDecision: l.priorDecision || null,
          consistency: l.consistency ? { label: l.consistency.label,
            peakGapPct: +l.consistency.peakGapPct.toFixed(1),
            nearMissSessions: l.consistency.nearMissSessions } : null,
          timeline: l.timeline || [],
          phaseComparison: l.phaseComparison ? { splitDate: l.phaseComparison.splitDate,
            summary: l.phaseComparison.summary,
            rows: l.phaseComparison.rows } : null,
          sessionOrder: l.sessionOrder ? { status: l.sessionOrder.status,
            coverage: l.sessionOrder.coverage,
            slotBefore: l.sessionOrder.slotBefore ?? null,
            slotNow: l.sessionOrder.slotNow ?? null,
            preFatigueBefore: l.sessionOrder.preFatigueBefore ?? null,
            preFatigueNow: l.sessionOrder.preFatigueNow ?? null,
            perfGapPct: l.sessionOrder.perfGapPct != null
              ? +l.sessionOrder.perfGapPct.toFixed(1) : null } : null,
          totalLoad: l.totalLoad && l.totalLoad.mode === "total" ? {
            mode: "total", bodyweightThenKg: l.totalLoad.bodyweightThenKg,
            bodyweightNowKg: l.totalLoad.bodyweightNowKg,
            sessionsCovered: l.totalLoad.sessionsCovered,
            sessionsTotal: l.totalLoad.sessionsTotal,
            loggingSwitch: l.totalLoad.loggingSwitch } : null,
          effortLogging: l.effortLogging || null,
          supersetContext: l.supersetContext || null,
          metric: l.metric || null,
          proposal: l.proposal ? { kind: l.proposal.kind || "weighted",
            ...(l.proposal.kind === "metric"
              ? { unit: l.proposal.unit, weeks: l.proposal.weeks,
                  retest: l.proposal.retest,
                  nextSession: l.proposal.nextSession }
              : { retestAttemptsKg: l.proposal.retest.attemptsKg }) } : null,
          noteContext: l.noteContext || null,
          blindSpots: l.blindSpots || null,
          spacingGapPct: l.spacing && l.spacing.gapPct != null
            ? +l.spacing.gapPct.toFixed(1) : null,
          watchTrigger: l.watchTrigger || null,
          forecast4wkKg: l.forecast ? +l.forecast.projectedBestKg.toFixed(1) : null }) })),
      experiments: summary.experiments || [], blindSpots: blindSpots() }, null, 2);
  }


  // ---- Baseline benchmark: Stallpoint vs the simple rule a dashboard
  // ships ("best e1RM flat for 4 weeks = plateau; add volume"). Scored
  // against DESIGNED truth on labelled synthetic cases only — this proves
  // the engine beats a naive rule on cases built to have known answers; it
  // is NOT real-world accuracy and the UI says so wherever it is shown.
  function naiveBaseline(athlete, liftName) {
    const series = liftSeries(athlete.workouts, liftName);
    if (series.length < 2)
      return { verdict: "insufficient-data", cause: null };
    const last = series[series.length - 1];
    const windowStart = last.t - 28 * 86400000;
    const recent = series.filter((x) => x.t >= windowStart);
    const recentBest = Math.max(...recent.map((x) => x.best));
    const priorBest = Math.max(...series.filter((x) => x.t < windowStart)
      .map((x) => x.best), 0);
    // The dashboard rule never refuses and always prescribes more volume.
    const flat = priorBest > 0 && recentBest <= priorBest * 1.01;
    return flat
      ? { verdict: "stalled", cause: "Add volume (generic)" }
      : { verdict: "progressing", cause: null };
  }

  // cases: [{id, label, athlete, lift, truthVerdict, truthCause}] where
  // truthCause is a substring of the designed leading cause, or null when
  // the designed answer is "no cause / refuse / change nothing".
  function baselineBenchmark(cases) {
    const rows = (cases || []).map((c) => {
      const summary = summarise(c.athlete);
      const lift = summary.lifts.find((l) => l.name === c.lift) || {};
      const mine = { verdict: lift.verdict || "insufficient-data",
        cause: (lift.evidence && lift.evidence[0] && lift.evidence[0].cause) || null };
      const naive = naiveBaseline(c.athlete, c.lift);
      const causeOk = (got) => c.truthCause === null
        ? got === null
        : !!got && got.toLowerCase().includes(c.truthCause.toLowerCase());
      // Generic "add volume" only counts when volume really is the cause.
      const naiveCauseOk = c.truthCause === null ? naive.cause === null
        : naive.cause !== null && /volume dropped/i.test(c.truthCause);
      return { id: c.id, label: c.label, lift: c.lift,
        truthVerdict: c.truthVerdict, truthCause: c.truthCause,
        stallpoint: { ...mine, verdictOk: mine.verdict === c.truthVerdict,
          causeOk: causeOk(mine.cause) },
        naive: { ...naive, verdictOk: naive.verdict === c.truthVerdict,
          causeOk: naiveCauseOk } };
    });
    const score = (k) => ({
      verdict: rows.filter((r) => r[k].verdictOk).length,
      cause: rows.filter((r) => r[k].causeOk).length,
      both: rows.filter((r) => r[k].verdictOk && r[k].causeOk).length,
      total: rows.length });
    return { rows, stallpoint: score("stallpoint"), naive: score("naive"),
      syntheticOnly: true,
      note: "Designed-truth scoreboard on labelled synthetic cases. " +
        "Beating a naive rule here is not real-world accuracy." };
  }


  // --- Monte Carlo validation lab (v0.14) ---
  // The 12 designed cases can be aced by construction; this lab cannot.
  // A seeded generator builds randomised athletes whose ground truth it
  // knows and the engine does not: randomised start load, gain rate, stall
  // onset, history length, day-form noise, missed weeks, rep-cycle
  // variation and deloads. The published number includes every miss, and
  // the confidence bands are calibrated against outcomes. Still synthetic:
  // it measures reasoning under randomised conditions, not real-world
  // accuracy on Hevy accounts.
  function mcRng(seed) {
    let a = seed >>> 0;
    return () => { a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function mcAthlete(kind, r) {
    const iso = (d) => new Date(Date.UTC(2026, 7, 3 + d)).toISOString().slice(0, 10);
    const round125 = (x) => Math.round(x / 1.25) * 1.25;
    const weeks = 12 + Math.floor(r() * 5);
    const onset = 5 + Math.floor(r() * 4);
    const start = 50 + r() * 90, gainPct = 0.006 + r() * 0.01;
    const reps = [3, 5, 5, 6, 8][Math.floor(r() * 5)];
    const bw0 = 60 + r() * 40;
    let bwSlope = 0.02 + r() * 0.08;
    const volBefore = 5 + Math.floor(r() * 3);
    let volAfter = volBefore;
    if (kind === "volume-drop") volAfter = Math.max(2, Math.round(volBefore * (0.3 + r() * 0.25)));
    if (kind === "volume-spike") volAfter = volBefore * 2;
    if (kind === "bw-fall") bwSlope = -(0.25 + r() * 0.3);
    const workouts = [], bodyweight = [];
    for (let wk = 0; wk < weeks; wk++) {
      bodyweight.push({ date: iso(wk * 7), kg: +(bw0 + bwSlope * wk + (r() - 0.5) * 0.6).toFixed(1) });
      if (kind === "gap" && wk >= onset && wk < onset + 3) continue;
      if (kind !== "sparse" && r() < 0.08) continue;
      if (kind === "sparse" && wk > 2) break;
      let effWk = wk;
      if (["volume-drop", "bw-fall", "unknown"].includes(kind)) effWk = Math.min(wk, onset);
      if (kind === "volume-spike") effWk = Math.min(wk, onset) - Math.max(0, wk - onset - 1) * 0.8;
      if (kind === "gap") effWk = wk < onset ? wk * 0.3 : onset * 0.3;
      const top = round125(start * (1 + gainPct * effWk) * (1 + (r() - 0.5) * 0.03));
      const wkReps = [reps, reps + 1, Math.max(2, reps - 2), reps + 2][wk % 4];
      const adjTop = round125(top * (1 + reps / 30) / (1 + wkReps / 30));
      const deload = (kind === "unknown" || kind === "progressing") && wk === onset + 2;
      const nSets = wk < onset ? volBefore : volAfter;
      const sets = Array.from({ length: deload ? Math.max(2, nSets - 2) : nSets },
        (_, i) => ({ weightKg: Math.max(20, (deload ? round125(adjTop * 0.85) : adjTop) - i * 5), reps: wkReps }));
      workouts.push({ date: iso(wk * 7 + Math.floor(r() * 3)),
        exercises: [{ name: "Bench Press", muscle: "Chest", sets }] });
      const sqEff = kind === "bw-fall" ? Math.min(wk, onset) : wk;
      const sqTop = round125(start * 1.4 * (1 + gainPct * sqEff) * (1 + (r() - 0.5) * 0.03));
      workouts.push({ date: iso(wk * 7 + 3), exercises: [{ name: "Squat", muscle: "Legs",
        sets: Array.from({ length: 4 }, (_, i) => ({ weightKg: sqTop - i * 7.5, reps: 5 })) }] });
    }
    return { workouts, bodyweight };
  }
  const MC_TRUTH = {
    "progressing": ["Progressing (change nothing)", "progressing", null],
    "volume-drop": ["Stall — volume dropped", "stalled", "Volume dropped"],
    "bw-fall": ["Stall — bodyweight falling", "stalled", "Bodyweight falling"],
    "volume-spike": ["Regression — volume spike", "regressing", "Volume spike"],
    "gap": ["Stall — training gap", "stalled", "Training gap"],
    "unknown": ["Stall — no visible cause", "stalled", null],
    "sparse": ["Too sparse — must refuse", "insufficient-data", null],
  };
  function monteCarloValidation(opts = {}) {
    const per = opts.seedsPerArchetype || 40;
    const totals = { verdict: 0, cause: 0, both: 0, n: 0 };
    const naive = { verdict: 0, cause: 0, both: 0, n: 0 };
    const bands = new Map();
    const archetypes = Object.entries(MC_TRUTH).map(([kind, [label, tv, tc]]) => {
      const row = { kind, label, verdict: 0, cause: 0, both: 0, n: 0, naiveBoth: 0 };
      for (let sIdx = 0; sIdx < per; sIdx++) {
        const ath = mcAthlete(kind, mcRng((opts.seedBase || 1000) + sIdx * 97 + kind.length * 131));
        const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
        const lead = (lift.evidence && lift.evidence[0]) || null;
        const cause = lead ? lead.cause : null;
        const vOk = lift.verdict === tv;
        // "No visible cause" is honoured by naming no solid (moderate+)
        // cause; a weak lead labelled weak is honesty, not invention.
        const cOk = tc === null
          ? (cause === null || lead.strength === "weak")
          : !!cause && cause.includes(tc);
        row.n++; row.verdict += vOk; row.cause += cOk; row.both += (vOk && cOk);
        const nv = naiveBaseline(ath, "Bench Press");
        const nvOk = nv.verdict === tv;
        const ncOk = tc === null ? nv.cause === null
          : nv.cause !== null && /volume dropped/i.test(tc);
        naive.n++; naive.verdict += nvOk; naive.cause += ncOk; naive.both += (nvOk && ncOk);
        row.naiveBoth += (nvOk && ncOk);
        const band = lift.confidenceBand || "refused";
        if (!bands.has(band)) bands.set(band, { band, n: 0, ok: 0 });
        const b = bands.get(band); b.n++; b.ok += (vOk && cOk);
      }
      totals.n += row.n; totals.verdict += row.verdict;
      totals.cause += row.cause; totals.both += row.both;
      return row;
    });
    const order = ["low", "medium", "medium-high", "high", "refused"];
    return { totals, naive, archetypes, seedsPerArchetype: per,
      calibration: order.filter((k) => bands.has(k)).map((k) => bands.get(k)),
      syntheticOnly: true,
      note: "Seeded Monte Carlo on randomised synthetic athletes (truth " +
        "known to the generator, not the engine). It stress-tests the " +
        "reasoning; it is not real-world accuracy on Hevy accounts." };
  }


  // --- Independent simulator check (SISIR28) ---
  // The MC lab above and the engine grew up together: archetype curves
  // (effWk), weekly grid, fixed volBefore/volAfter. A route tuned there
  // may only fit its own simulator. This second generator shares NO
  // mechanics with mcAthlete: daily fitness-fatigue state space (latent
  // capacity + exponentially decaying fatigue), irregular session days,
  // load chosen from latent capacity, lognormal day noise, bodyweight
  // random walk. Regimes are dose interventions; truth for dose-up is
  // audited against the LATENT performance slope (last 6 wks), not the
  // intervention wish. Scoring is pre-registered per regime:
  // dose-up = sensitivity (regressing + volume-spike lead);
  // steady/plateau/dose-down = false-alarm controls (must NOT read
  // fatigue-regressing; dose-down taper can legitimately progress, so
  // its verdict distribution is reported, not scored as stall truth).
  function indAthlete(kind, r, fatigueOff = false, mechanism = null, cue = null, cueDose = null) {
    const iso = (d) => new Date(Date.UTC(2026, 0, 5 + d)).toISOString().slice(0, 10);
    const round25 = (x) => Math.round(x / 2.5) * 2.5;
    let cap = 60 + r() * 70, fatigue = 0;
    const gainBase = 0.0016 + r() * 0.0016;
    const tau = 12 + r() * 9, fatK = 0.16 + r() * 0.14;
    const switchDay = 52 + Math.floor(r() * 14);
    const endDay = switchDay + 49 + Math.floor(r() * 14);
    let bw = 65 + r() * 35; const bwDrift = (r() - 0.5) * 0.01;
    const workouts = [], bodyweight = [], latent = [];
    let day = Math.floor(r() * 3), lastDay = day, postIdx = -1;
    while (day <= endDay) {
      const post = day >= switchDay;
      let gapDays, sets;
      if (!post) {
        if (kind === "dose-down") { gapDays = 3 + Math.floor(r() * 2); sets = 6; }
        else if (kind === "dose-up") { gapDays = 6 + Math.floor(r() * 2); sets = 6; }
        else { gapDays = 3 + Math.floor(r() * 2); sets = 5; }
      } else if (kind === "dose-up") { gapDays = 2 + Math.floor(r() * 2); sets = 8; }
      else if (kind === "dose-down") { gapDays = 6 + Math.floor(r() * 2); sets = 3; }
      else { gapDays = 3 + Math.floor(r() * 2); sets = 5; }
      const dt = day - lastDay; lastDay = day;
      fatigue *= Math.exp(-dt / tau);
      if (dt > 10) cap *= Math.exp(-(dt - 10) * 0.0012);
      const perf = cap - fatigue;
      latent.push({ day, perf });
      // SISIR30 non-fatigue mechanisms: same dose-up schedule/RNG stream,
      // regression driven by something else (see causeSpecificityValidation).
      const mechPost = mechanism && post;
      if (post) postIdx++;
      // SISIR31 incidental cue: visible in the log, NO causal effect on
      // performance/capacity (fatigue physics drives the regression).
      const cuePost = cue && post;
      // SISIR32 cue dose: illness note step (default 3 = SISIR31
      // [2,5,8,11,14] exactly); bw drift rate below (default 0.025).
      const illStep = cueDose && cueDose.step ? cueDose.step : 3;
      const cueNote = cuePost && cue === "pain" && [3, 6, 9, 12, 15].includes(postIdx)
        ? "shoulder pain again"
        : cuePost && cue === "illness-noted" && postIdx >= 2 && postIdx <= 14
          && (postIdx - 2) % illStep === 0
        ? "sick, poor sleep" : undefined;
      const cueOrder = cuePost && cue === "order" && postIdx % 3 === 2;
      const orderScale = mechPost && mechanism === "order"
        ? 1 - 0.17 * Math.min(1, (day - switchDay) / 42) : 1;
      const e1 = perf * orderScale * Math.exp((r() + r() + r() - 1.5) * 0.022);
      const reps = [4, 5, 5, 6][Math.floor(r() * 4)];
      const top = round25(e1 / (1 + reps / 30));
      const benchNotes = mechPost && mechanism === "pain" ? "shoulder pain again"
        : mechPost && mechanism === "illness-noted" ? "sick, poor sleep" : cueNote;
      workouts.push({ date: iso(day), exercises: [
        ...((mechPost && mechanism === "order") || cueOrder ? [{ name: "Incline Dumbbell Press", muscle: "Chest",
          sets: Array.from({ length: 6 }, () => ({ weightKg: 30, reps: 8 })) }] : []),
        { name: "Bench Press", muscle: "Chest", ...(benchNotes ? { notes: benchNotes } : {}),
          sets: Array.from({ length: sets }, (_, i) => ({
            weightKg: Math.max(20, round25(top - i * 2.5)),
            reps: Math.max(2, reps - (i > 2 ? 1 : 0)) })) },
        { name: "Squat", muscle: "Legs",
          sets: Array.from({ length: 4 }, () => ({ weightKg: round25(top * 1.3), reps: 5 })) }] });
      bw += bwDrift * dt + (r() - 0.5) * 0.3
        - (mechPost && mechanism === "bw-loss"
          ? ((cueDose && cueDose.mechBwRate) || 0.05) * dt : 0)
        - (cuePost && cue === "bw-loss"
          ? (cueDose && cueDose.bwRate ? cueDose.bwRate : 0.025) * dt : 0);
      if (workouts.length % 2 === 0) bodyweight.push({ date: iso(day), kg: +bw.toFixed(1) });
      let g = gainBase * (kind === "plateau" && post ? 0.02 : 1);
      if (kind === "dose-down" && post) g *= 0.25;
      // SISIR29 matched arm: fatigueOff keeps the identical dose-up
      // schedule and RNG stream; only the body's response changes
      // (adaptation not suppressed, no extra fatigue multiplier).
      cap *= 1 + g * sets * (kind === "dose-up" && post && (!fatigueOff || mechanism) ? 0.12 : 1);
      if (mechPost && mechanism !== "order")
        cap *= (cueDose && cueDose.mechDecay) || 0.996;
      fatigue += fatK * Math.pow(sets, 1.25) *
        (kind === "dose-up" && post && !fatigueOff ? 1.9 : 1);
      day += gapDays;
    }
    // Latent truth audit: performance slope over the last 6 weeks.
    const tail = latent.filter((x) => x.day >= endDay - 42);
    const slope = tail.length > 2
      ? slopePerWeek(tail.map((x) => ({ t: x.day * DAY, y: x.perf }))) : 0;
    const meanPerf = tail.length ? tail.reduce((a, x) => a + x.perf, 0) / tail.length : 1;
    return { workouts, bodyweight, latentSlopePct: slope / meanPerf * 100 };
  }
  function independentValidation(opts = {}) {
    const per = opts.seedsPerRegime || 40;
    const regimes = ["dose-up", "steady", "plateau", "dose-down"].map((kind) => {
      const row = { kind, n: 0, regressing: 0, fatigueLead: 0, both: 0,
        progressing: 0, stalled: 0, latentRegressing: 0, verdicts: {} };
      for (let i = 0; i < per; i++) {
        const ath = indAthlete(kind,
          mcRng((opts.seedBase || 20261228) + i * 131 + kind.length * 17));
        const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
        const lead = (lift.evidence && lift.evidence[0]) || null;
        row.n++;
        row.verdicts[lift.verdict] = (row.verdicts[lift.verdict] || 0) + 1;
        if (lift.verdict === "regressing") row.regressing++;
        if (lift.verdict === "progressing") row.progressing++;
        if (lift.verdict === "stalled") row.stalled++;
        if (lead && lead.cause.includes("Volume spike")) row.fatigueLead++;
        if (lift.verdict === "regressing" && lead && lead.cause.includes("Volume spike")) row.both++;
        if (ath.latentSlopePct <= -0.15) row.latentRegressing++;
      }
      return row;
    });
    const up = regimes[0];
    const controls = regimes.slice(1);
    return { regimes, seedsPerRegime: per, syntheticOnly: true,
      sensitivity: { both: up.both, n: up.n, latentRegressing: up.latentRegressing },
      falseFatigue: { both: controls.reduce((a, r) => a + r.both, 0),
        n: controls.reduce((a, r) => a + r.n, 0) },
      note: "Second simulator, different mechanics (fitness-fatigue state " +
        "space, irregular days, latent-capacity load choice) — the fatigue " +
        "route was tuned on the first simulator, never on this one. Still " +
        "synthetic: it tests generalisation across simulators, not real " +
        "Hevy accuracy; the human blind audit remains the gated proof." };
  }

  // --- Matched fatigue on/off (SISIR29) ---
  // SISIR28 showed the fatigue route fires on dose-up athletes in a
  // second simulator and stays silent on other regimes. That cannot
  // separate "reads the fatigue" from "reads the volume spike alone":
  // dose-up is the only regime with a spike. This is the counterfactual:
  // 120 athletes, each generated TWICE from the same seed — identical
  // schedule, set counts and noise stream; in the OFF arm the same dose
  // spike happens but the body copes (adaptation intact, no extra
  // fatigue). If the route keys on the spike, it fires in both arms;
  // if it keys on fatigue-driven regression, it fires only ON.
  // Fresh seed base, never used by either simulator check.
  function matchedFatigueValidation(opts = {}) {
    const pairs = opts.pairs || 120;
    const seedBase = opts.seedBase || 20261229;
    const arm = (ath) => {
      const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence && lift.evidence[0]) || null;
      return { verdict: lift.verdict,
        fatigueCall: lift.verdict === "regressing" && !!lead &&
          lead.cause.includes("Volume spike"),
        latentRegressing: ath.latentSlopePct <= -0.15 };
    };
    let onCalls = 0, offCalls = 0, onOnly = 0, offOnly = 0, bothCall = 0,
      neitherCall = 0, onLatent = 0, offLatent = 0, scheduleIdentical = 0;
    const onVerdicts = {}, offVerdicts = {};
    for (let i = 0; i < pairs; i++) {
      const seed = seedBase + i * 131 + "dose-up".length * 17;
      const athOn = indAthlete("dose-up", mcRng(seed), false);
      const athOff = indAthlete("dose-up", mcRng(seed), true);
      const sched = (a) => a.workouts.map((w) =>
        w.date + ":" + w.exercises[0].sets.length).join(",");
      if (sched(athOn) === sched(athOff)) scheduleIdentical++;
      const on = arm(athOn), off = arm(athOff);
      onCalls += on.fatigueCall; offCalls += off.fatigueCall;
      onLatent += on.latentRegressing; offLatent += off.latentRegressing;
      onVerdicts[on.verdict] = (onVerdicts[on.verdict] || 0) + 1;
      offVerdicts[off.verdict] = (offVerdicts[off.verdict] || 0) + 1;
      if (on.fatigueCall && off.fatigueCall) bothCall++;
      else if (on.fatigueCall) onOnly++;
      else if (off.fatigueCall) offOnly++;
      else neitherCall++;
    }
    const diff = (onCalls - offCalls) / pairs;
    // Paired Wald CI for the difference in proportions (McNemar pairs).
    const se = Math.sqrt(Math.max(0,
      (onOnly + offOnly) - Math.pow(onOnly - offOnly, 2) / pairs)) / pairs;
    // Exact two-sided McNemar p on discordant pairs (binomial, p=0.5).
    const disc = onOnly + offOnly, k = Math.min(onOnly, offOnly);
    let tail = 0, comb = 1;
    for (let j = 0; j <= k; j++) {
      if (j > 0) comb = comb * (disc - j + 1) / j;
      tail += comb * Math.pow(0.5, disc);
    }
    return { pairs, seedBase, scheduleIdentical,
      on: { fatigueCalls: onCalls, latentRegressing: onLatent, verdicts: onVerdicts },
      off: { fatigueCalls: offCalls, latentRegressing: offLatent, verdicts: offVerdicts },
      discordant: { onOnly, offOnly, bothCall, neitherCall },
      pairedDiffPct: +(diff * 100).toFixed(1),
      pairedDiffCi95Pct: [+(100 * (diff - 1.96 * se)).toFixed(1),
        +(100 * (diff + 1.96 * se)).toFixed(1)],
      mcnemarExactP: disc ? Math.min(1, 2 * tail) : 1,
      syntheticOnly: true,
      note: "Matched counterfactual in simulator 2: same athlete, same " +
        "dose spike, fatigue physics on vs off. Still synthetic — it " +
        "separates reading fatigue from reading the spike; it is not " +
        "real Hevy accuracy." };
  }

  // --- Cause specificity (SISIR30) ---
  // SISIR29 separated reading-fatigue from reading-the-spike. It did not
  // separate fatigue from OTHER regression mechanisms that coincide with
  // a spike. Here every control gets the identical dose-up schedule and
  // a real regression, driven by: noted pain, noted illness, bodyweight
  // loss, session-order pre-fatigue (all observable in the log), or
  // silent illness (nothing observable - indistinguishable from fatigue
  // in log data alone). Fresh fatigue cases measure retained sensitivity.
  // A "definitive" fatigue attribution = fatigue leads AND certainty is
  // not "uncertain"; contested/indistinguishable cases must not read that way.
  function causeSpecificityValidation(opts = {}) {
    const per = opts.perMechanism || 24;
    const seedBase = opts.seedBase || 20261230;
    const mechs = ["pain", "illness-noted", "bw-loss", "order", "silent-illness"];
    const read = (ath) => {
      const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence && lift.evidence[0]) || null;
      const spike = (lift.evidence || []).find((e) => e.cause.includes("Volume spike")) || null;
      return { verdict: lift.verdict, lead: lead ? lead.cause : null,
        fatigueLead: !!(lead && lead.cause.includes("Volume spike")),
        certainty: spike ? (spike.certainty || null) : null,
        contestedBy: spike ? (spike.contestedBy || []) : [],
        latentRegressing: ath.latentSlopePct <= -0.15 };
    };
    const controls = mechs.map((mech, mi) => {
      const row = { mechanism: mech, n: 0, regressing: 0, fatigueLead: 0,
        definitiveFatigue: 0, uncertain: 0, contested: 0, competitorLead: 0, latentRegressing: 0, leads: {} };
      for (let i = 0; i < per; i++) {
        const ath = indAthlete("dose-up",
          mcRng(seedBase + mi * 100003 + i * 131), true, mech);
        const r = read(ath);
        row.n++; row.regressing += r.verdict === "regressing";
        row.fatigueLead += r.fatigueLead;
        row.definitiveFatigue += r.fatigueLead && r.certainty !== "uncertain";
        row.uncertain += r.certainty === "uncertain";
        row.contested += r.contestedBy.length > 0;
        row.competitorLead += !r.fatigueLead && !!r.lead;
        row.latentRegressing += r.latentRegressing;
        row.leads[r.lead || "none"] = (row.leads[r.lead || "none"] || 0) + 1;
      }
      return row;
    });
    const fresh = { n: 0, fatigueLead: 0, definitiveFatigue: 0, uncertain: 0, latentRegressing: 0 };
    const freshN = opts.freshFatigue || 120;
    for (let i = 0; i < freshN; i++) {
      const ath = indAthlete("dose-up", mcRng(seedBase + 900001 + i * 131), false);
      const r = read(ath);
      fresh.n++; fresh.fatigueLead += r.fatigueLead;
      fresh.definitiveFatigue += r.fatigueLead && r.certainty !== "uncertain";
      fresh.uncertain += r.certainty === "uncertain";
      fresh.latentRegressing += r.latentRegressing;
    }
    const observable = controls.filter((c) => c.mechanism !== "silent-illness");
    const silent = controls.find((c) => c.mechanism === "silent-illness");
    return { perMechanism: per, seedBase, controls, freshFatigue: fresh,
      observableControls: { n: observable.reduce((a, c) => a + c.n, 0),
        definitiveFatigue: observable.reduce((a, c) => a + c.definitiveFatigue, 0),
        fatigueLead: observable.reduce((a, c) => a + c.fatigueLead, 0) },
      silentControls: { n: silent.n, definitiveFatigue: silent.definitiveFatigue,
        uncertain: silent.uncertain, fatigueLead: silent.fatigueLead },
      syntheticOnly: true,
      note: "Spike+regression controls driven by non-fatigue mechanisms in " +
        "simulator 2. Observable mechanisms must not draw a definitive " +
        "fatigue attribution; silent illness is indistinguishable from " +
        "fatigue in log data and must read cause-uncertain. Still synthetic." };
  }

  // --- Factorial incidental-cue + mixed causes (SISIR31) ---
  // SISIR30 demoted fatigue below ANY observable competitor. That can
  // bury real fatigue behind an incidental cue (pain noted a few
  // sessions, a mild bodyweight drift, an occasional reorder) and it
  // never tested mixed causes (fatigue AND a competitor both driving).
  // Factorial, paired seeds per cue (pain/illness/bw/order), 120 each:
  //   fatigue+cue   fatigue physics ON, cue visible, cue has NO effect
  //   competitor    fatigue OFF, mechanism drives (SISIR30 control)
  //   mixed         fatigue ON and mechanism drives, cue era-scale
  //   fatigue-only  shared baseline, no cue/mechanism
  // Bars (panel SISIR30): fatigue+cue sensitivity >=80% lead (uncertain,
  // contested named), competitor-only fatigue lead <=5%, mixed =
  // competitor leads with fatigue contested in top-2, definitive 0.
  function factorialCauseValidation(opts = {}) {
    const per = opts.perCue || 120;
    const seedBase = opts.seedBase || 20261231;
    const cues = ["pain", "illness-noted", "bw-loss", "order"];
    const read = (ath) => {
      const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
      const ev = lift.evidence || [];
      const lead = ev[0] || null;
      const spike = ev.find((e) => e.cause.includes("Volume spike")) || null;
      return { verdict: lift.verdict, lead: lead ? lead.cause : null,
        fatigueLead: !!(lead && lead.cause.includes("Volume spike")),
        fatigueRank: spike ? spike.rank : null,
        certainty: spike ? (spike.certainty || null) : null,
        contestedBy: spike ? (spike.contestedBy || []) : [],
        competitorLead: !!(lead && !lead.cause.includes("Volume spike")) };
    };
    const blank = () => ({ n: 0, fatigueLead: 0, definitiveFatigue: 0,
      contested: 0, competitorLead: 0, fatigueTop2: 0, leads: {} });
    const add = (row, r) => { row.n++; row.fatigueLead += r.fatigueLead;
      row.definitiveFatigue += r.fatigueLead && r.certainty !== "uncertain";
      row.contested += r.contestedBy.length > 0;
      row.competitorLead += r.competitorLead;
      row.fatigueTop2 += r.fatigueRank != null && r.fatigueRank <= 2;
      row.leads[r.lead || "none"] = (row.leads[r.lead || "none"] || 0) + 1; };
    const rows = cues.map((cue, ci) => {
      const row = { cue, fatigueCue: blank(), competitorOnly: blank(), mixed: blank() };
      for (let i = 0; i < per; i++) {
        const seed = seedBase + ci * 100003 + i * 131;
        add(row.fatigueCue, read(indAthlete("dose-up", mcRng(seed), false, null, cue)));
        add(row.competitorOnly, read(indAthlete("dose-up", mcRng(seed), true, cue)));
        add(row.mixed, read(indAthlete("dose-up", mcRng(seed), false, cue)));
      }
      return row;
    });
    const fatigueOnly = blank();
    for (let i = 0; i < per; i++)
      add(fatigueOnly, read(indAthlete("dose-up",
        mcRng(seedBase + 900001 + i * 131), false)));
    const sum = (k) => rows.reduce((a, r) => a + r[k].fatigueLead, 0);
    return { perCue: per, seedBase, rows, fatigueOnly,
      pooled: { n: per * cues.length, fatigueCueLead: sum("fatigueCue"),
        competitorOnlyLead: sum("competitorOnly"), mixedLead: sum("mixed"),
        mixedCompetitorLead: rows.reduce((a, r) => a + r.mixed.competitorLead, 0),
        mixedFatigueTop2: rows.reduce((a, r) => a + r.mixed.fatigueTop2, 0),
        definitiveFatigue: rows.reduce((a, r) => a + r.fatigueCue.definitiveFatigue
          + r.competitorOnly.definitiveFatigue + r.mixed.definitiveFatigue, 0) },
      syntheticOnly: true,
      note: "Factorial in simulator 2: incidental cues have no causal " +
        "effect; mixed cells have fatigue and the competitor both driving. " +
        "Still synthetic - it tests ranking logic, not real Hevy accuracy." };
  }

  // --- Cue-dose sweep (SISIR32) ---
  // SISIR31 factorial pooled passed but illness/bodyweight per-cue sat
  // below 80%: era-median contrast was trend-confounded and bw grading
  // used noisy endpoint delta. Fixes: local neighbour contrast +
  // bw regression slope %/wk. This sweep locks the boundary on an
  // unseen seed base: incidental doses (illness notes sparse->dense,
  // bw drift mild->mechanism-rate, cue NEVER causal, fatigue ON) must
  // keep fatigue leading at the SISIR31 dose and show where denser /
  // faster cues legitimately take over. Dose is visibility, not cause.
  function cueDoseValidation(opts = {}) {
    const per = opts.perDose || 120;
    const seedBase = opts.seedBase || 20261232;
    const read = (ath) => {
      const lift = summarise(ath).lifts.find((l) => l.name === "Bench Press") || {};
      const ev = lift.evidence || [];
      const lead = ev[0] || null;
      const spike = ev.find((e) => e.cause.includes("Volume spike")) || null;
      const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
      return { boundaryFlagged: flagged,
        fatigueLeadFlagged: flagged && !!(lead && lead.cause.includes("Volume spike")),
        fatigueLead: !!(lead && lead.cause.includes("Volume spike")),
        competitorLead: !!(lead && !lead.cause.includes("Volume spike")),
        definitive: !!(lead && lead.cause.includes("Volume spike")
          && spike && spike.certainty !== "uncertain"),
        contested: !!(spike && spike.contestedBy && spike.contestedBy.length) };
    };
    const sweep = (cue, ci, doses) => doses.map((dose) => {
      const row = { cue, dose: dose.label, n: 0, fatigueLead: 0,
        competitorLead: 0, definitiveFatigue: 0, contested: 0,
        boundaryFlagged: 0, fatigueLeadFlagged: 0 };
      for (let i = 0; i < per; i++) {
        const seed = seedBase + ci * 100003 + i * 131;
        const r = read(indAthlete("dose-up", mcRng(seed), false, null, cue, dose));
        row.n++; row.fatigueLead += r.fatigueLead;
        row.competitorLead += r.competitorLead;
        row.definitiveFatigue += r.definitive; row.contested += r.contested;
        row.boundaryFlagged += r.boundaryFlagged;
        row.fatigueLeadFlagged += r.fatigueLeadFlagged;
      }
      return row;
    });
    const illness = sweep("illness-noted", 1, [
      { label: "notes every 6th session", step: 6 },
      { label: "notes every 3rd (SISIR31 dose)", step: 3 },
      { label: "notes every 2nd", step: 2 },
      { label: "notes every session (era-scale)", step: 1 }]);
    const bodyweight = sweep("bw-loss", 2, [
      { label: "drift 0.09 kg/wk", bwRate: 0.0125 },
      { label: "drift 0.18 kg/wk (SISIR31 dose)", bwRate: 0.025 },
      { label: "drift 0.26 kg/wk", bwRate: 0.0375 },
      { label: "drift 0.35 kg/wk (mechanism rate)", bwRate: 0.05 }]);
    return { perDose: per, seedBase, illness, bodyweight,
      syntheticOnly: true,
      note: "Cue-dose sweep on unseen seeds: cue visible, never causal, " +
        "fatigue physics on. Shows the visibility boundary where a cue " +
        "stops reading incidental. Still synthetic." };
  }

  // --- Drift-boundary discount calibration (SISIR34) ---
  // SISIR33 shipped a -12 confidence discount when the drift boundary
  // fires; the panel correctly called it uncalibrated (a chosen
  // number). This calibrates it by Brier score (implied p =
  // confidenceScore/100, lead-correctness as outcome) over a discount
  // grid, chosen on TUNING seeds, reported on disjoint HELD-OUT
  // seeds. Population is a named 50/50 regime mixture, because the
  // flag fires in both worlds: (A) fatigue-true + incidental bw
  // drift doses (fatigue lead = correct; flagged leads there were
  // 0% correct - the cue stole the lead), (B) bw-causal competitor
  // (fatigue off, bw-loss mechanism; bw lead = correct). Calibrating
  // on A alone would collapse confidence to the floor and punish
  // true deficits; the mixture prior is an assumption, named, and
  // per-regime reliability is reported beside it. Mild-drift rows
  // must not worsen. Pre-discount score reconstructed score+12
  // (clamp cases counted).
  function boundaryCalibrationValidation(opts = {}) {
    const per = opts.perDose || 120;
    const collect = (seedBase) => {
      const rows = [];
      const push = (ath, regime, doseLabel) => {
        const lift = summarise(ath).lifts
          .find((l) => l.name === "Bench Press") || {};
        const lead = (lift.evidence || [])[0] || null;
        const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
        const score = lift.confidenceScore ?? 0;
        const correct = regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : !!(lead && lead.cause.includes("Bodyweight"));
        rows.push({ regime, dose: doseLabel, flagged,
          correct: correct ? 1 : 0,
          preScore: flagged ? clamp(score + BOUNDARY_DISCOUNT, 5, 80) : score,
          clampApprox: flagged && score + BOUNDARY_DISCOUNT > 80 });
      };
      const doses = [{ label: "drift 0.09 kg/wk", bwRate: 0.0125 },
        { label: "drift 0.18 kg/wk", bwRate: 0.025 },
        { label: "drift 0.26 kg/wk", bwRate: 0.0375 },
        { label: "drift 0.35 kg/wk", bwRate: 0.05 }];
      doses.forEach((dose, di) => {
        for (let i = 0; i < per; i++)
          push(indAthlete("dose-up",
            mcRng(seedBase + di * 100003 + i * 131),
            false, null, "bw-loss", dose), "fatigue-true", dose.label);
      });
      for (let i = 0; i < per * 4; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + 500009 + i * 131), true, "bw-loss"),
          "bw-causal", "mechanism rate");
      return rows;
    };
    const brier = (rows, discount) => rows.length
      ? rows.reduce((a, r) => {
          const p = clamp(r.preScore - (r.flagged ? discount : 0), 5, 80) / 100;
          return a + (p - r.correct) ** 2; }, 0) / rows.length : null;
    const grid = [0, 4, 8, 12, 16, 20, 24, 28];
    const tuning = collect(opts.tuningSeedBase || 20261234);
    const heldOut = collect(opts.heldOutSeedBase || 20261334);
    const tuningBrier = grid.map((d) => ({ discount: d, brier: brier(tuning, d) }));
    const chosen = tuningBrier.reduce((a, b) => (b.brier < a.brier ? b : a)).discount;
    const mild = heldOut.filter((r) => r.dose.includes("0.09") || r.dose.includes("0.18"));
    const rel = (rows) => rows.length ? {
      n: rows.length,
      meanImpliedP: rows.reduce((a, r) => a + r.preScore, 0) / rows.length / 100,
      correctRate: rows.reduce((a, r) => a + r.correct, 0) / rows.length } : null;
    const flaggedBy = (regime) =>
      rel(heldOut.filter((r) => r.flagged && r.regime === regime));
    // SISIR35 prior sensitivity: the 50/50 mixture prior is an
    // assumption, so sweep it. Rows were collected 50/50, so a prior
    // pi (fatigue-true share) reweights A rows by 2*pi and B rows by
    // 2*(1-pi). Discount re-chosen on tuning at each prior, reported
    // on held-out - if shipped 0 only survives near pi=0.5, that
    // fragility is the finding, stated not hidden.
    const wBrier = (rows, discount, pi) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        const p = clamp(r.preScore - (r.flagged ? discount : 0), 5, 80) / 100;
        num += w * (p - r.correct) ** 2; den += w;
      }
      return den ? num / den : null;
    };
    const priorSensitivity = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => {
      const chosenAtPi = grid.reduce((a, d) =>
        (wBrier(tuning, d, pi) < wBrier(tuning, a, pi) ? d : a), grid[0]);
      return { fatigueTruePrior: pi, chosenDiscount: chosenAtPi,
        heldOutBrierShipped0: wBrier(heldOut, 0, pi),
        heldOutBrier12: wBrier(heldOut, 12, pi),
        heldOutBrierChosen: wBrier(heldOut, chosenAtPi, pi) };
    });
    // Break-even prior: first pi (0.05 steps) where tuning stops
    // choosing the shipped 0. Above it, a discount would calibrate
    // better - the shipped choice is only as good as pi staying
    // below this line, which real exports must eventually measure.
    let breakEvenPrior = null;
    for (let pi = 0.05; pi <= 0.951; pi += 0.05) {
      const c = grid.reduce((a, d) =>
        (wBrier(tuning, d, pi) < wBrier(tuning, a, pi) ? d : a), grid[0]);
      if (c !== 0) { breakEvenPrior = +pi.toFixed(2); break; }
    }
    // SISIR36: does the decision sheet warn where it should? On
    // held-out flagged rows, prior-sensitive = band moves under the
    // pi=0.90 discount (28). Report capture on wrong leads vs flag
    // rate on correct leads, raw (50/50) and reweighted to pi=0.90 -
    // honest either way; the sheet's job is gating action, and a
    // high flag rate on correct leads is its named cost.
    const sheetStats = (pi) => {
      let wrong = 0, wrongWarned = 0, right = 0, rightWarned = 0;
      for (const r of heldOut) {
        if (!r.flagged) continue;
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        const warned = confidenceBandFor(clamp(r.preScore - 28, 5, 80))
          !== confidenceBandFor(r.preScore);
        if (r.correct) { right += w; if (warned) rightWarned += w; }
        else { wrong += w; if (warned) wrongWarned += w; }
      }
      return { prior: pi,
        wrongLeadWarnedPct: wrong ? +(100 * wrongWarned / wrong).toFixed(1) : null,
        correctLeadWarnedPct: right ? +(100 * rightWarned / right).toFixed(1) : null };
    };
    return { perDose: per, grid, chosenDiscount: chosen, tuningBrier,
      priorSensitivity, breakEvenPrior,
      decisionSheet: [sheetStats(0.5), sheetStats(0.9)],
      // Worst-case Brier across the prior sweep: shipped point (0)
      // vs acting on the midpoint of the displayed range (discount
      // 14 = half the pi=0.90 chosen 28) vs per-prior oracle. The
      // range policy buys worst-case insurance at a named cost at
      // pi=0.50 - measured, not asserted.
      robustPolicy: (() => {
        const pis = [0.1, 0.25, 0.5, 0.75, 0.9];
        const worst = (d) => Math.max(...pis.map((pi) => wBrier(heldOut, d, pi)));
        return { worstBrierShipped0: worst(0),
          worstBrierRangeMidpoint14: worst(14),
          brierAt50Shipped0: wBrier(heldOut, 0, 0.5),
          brierAt50RangeMidpoint14: wBrier(heldOut, 14, 0.5) };
      })(),
      heldOut: { n: heldOut.length,
        brier0: brier(heldOut, 0), brier12: brier(heldOut, 12),
        brierChosen: brier(heldOut, chosen),
        mildBrier0: brier(mild, 0), mildBrierChosen: brier(mild, chosen),
        flaggedFatigueTrue: flaggedBy("fatigue-true"),
        flaggedBwCausal: flaggedBy("bw-causal"),
        unflagged: rel(heldOut.filter((r) => !r.flagged)),
        clampApprox: heldOut.filter((r) => r.clampApprox).length },
      syntheticOnly: true,
      note: "Grid = additional discount beyond shipped " +
        BOUNDARY_DISCOUNT + ". 50/50 regime-mixture prior is an assumption; discount " +
        "chosen by Brier on tuning seeds, reported on disjoint " +
        "held-out seeds. Implied p = confidenceScore/100 is a " +
        "modelling choice (UI shows bands, not probabilities); " +
        "still synthetic, not real Hevy accuracy." };
  }

  // --- Decision loss: sheet-driven vs always-hold (SISIR37) ---
  // Panel DO-FIRST sisir36: warning coverage (99.3%/98.9%) is not a
  // decision result. This measures DECISION LOSS of three policies
  // on flagged lifts in a FRESH synthetic holdout (seed base disjoint
  // from sisir34 tuning 20261234 / held-out 20261334):
  //   always-hold   = locked hold-bodyweight action for every flag
  //   sheet-driven  = hold when prior-sensitive, act on lead when
  //                   the sheet says prior-robust
  //   always-act    = act on the lead cause, sheet ignored
  // Named cost model (assumption, sensitivity reported): acting on a
  // WRONG lead costs 1.0 (a wasted intervention block); holding
  // costs c either way (one block of delay, no wrong intervention);
  // acting on a correct lead costs 0. c swept 0.10/0.25/0.50, prior
  // pi (fatigue-true share) reweighted 0.10-0.90 as in sisir35.
  // Whatever wins is reported; if sheet-driven never beats
  // always-hold, the sheet is a warning label, not a decision tool,
  // and the product copy must say so.
  function decisionLossValidation(opts = {}) {
    const per = opts.perDose || 120;
    const seedBase = opts.seedBase || 20261437;
    const rows = [];
    const push = (ath, regime) => {
      const lift = summarise(ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence || [])[0] || null;
      const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
      if (!flagged) return;
      const correct = regime === "fatigue-true"
        ? !!(lead && lead.cause.includes("Volume spike"))
        : !!(lead && lead.cause.includes("Bodyweight"));
      const sheet = lift.priorDecision || null;
      rows.push({ regime, correct: correct ? 1 : 0,
        priorSensitive: sheet ? sheet.priorSensitive : true });
    };
    const doses = [{ label: "drift 0.09 kg/wk", bwRate: 0.0125 },
      { label: "drift 0.18 kg/wk", bwRate: 0.025 },
      { label: "drift 0.26 kg/wk", bwRate: 0.0375 },
      { label: "drift 0.35 kg/wk", bwRate: 0.05 }];
    doses.forEach((dose, di) => {
      for (let i = 0; i < per; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + di * 100003 + i * 131),
          false, null, "bw-loss", dose), "fatigue-true");
    });
    for (let i = 0; i < per * 4; i++)
      push(indAthlete("dose-up",
        mcRng(seedBase + 500009 + i * 131), true, "bw-loss"),
        "bw-causal");
    const loss = (policy, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        const act = policy === "always-act" ? true
          : policy === "always-hold" ? false
          : !r.priorSensitive;
        num += w * (act ? (r.correct ? 0 : 1) : c);
        den += w;
      }
      return den ? num / den : null;
    };
    const grid = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => ({
      fatigueTruePrior: pi,
      byDelayCost: [0.1, 0.25, 0.5].map((c) => ({
        delayCost: c,
        alwaysHold: loss("always-hold", pi, c),
        sheetDriven: loss("sheet-driven", pi, c),
        alwaysAct: loss("always-act", pi, c) })) }));
    const share = (pred) => rows.length
      ? rows.filter(pred).length / rows.length : null;
    const correctRate = (pred) => {
      const s = rows.filter(pred);
      return s.length ? s.reduce((a, r) => a + r.correct, 0) / s.length : null;
    };
    return { perDose: per, seedBase, flaggedN: rows.length,
      priorSensitiveShare: share((r) => r.priorSensitive),
      correctRateSensitive: correctRate((r) => r.priorSensitive),
      correctRateRobust: correctRate((r) => !r.priorSensitive),
      grid, syntheticOnly: true,
      note: "Fresh holdout seeds, flagged lifts only. Cost model is " +
        "an assumption: wrong-lead action = 1.0 wasted block, hold " +
        "= delay cost c (swept), correct action = 0. Sheet-driven " +
        "acts only when the sheet says prior-robust. Still " +
        "synthetic; real exports decide the true prior and costs." };
  }

  // --- Prespecified observable signal vs always-hold (SISIR38) --
  // Panel DO-FIRST sisir37: the prior sheet gates but does not
  // discriminate (99% prior-sensitive), so sheet-driven decision
  // loss tracks always-hold. Question: is there an OBSERVABLE
  // signal, named in advance, on which acting on the lead beats
  // always holding? Six candidate rules were prespecified from the
  // product's own evidence fields (lead margin, lead type, volume
  // ratio, bodyweight slope vs the -0.30 boundary, confidence)
  // BEFORE any evaluation seeds were run. Selection happens ONLY
  // on tuning seeds (base 20261538, disjoint from sisir37's
  // 20261437 and earlier bases): lowest decision loss at pi=0.50,
  // c=0.25 among rules that act on >=5% of flagged lifts (a rule
  // that never acts is always-hold in disguise). The locked rule
  // is then scored once on a fresh disjoint holdout (base
  // 20261638). Success was prespecified too: beat always-hold by
  // >0.01 at pi=0.50/c=0.25 and not lose to it by >0.01 at
  // pi=0.10/0.90. If it fails, abstention (locked hold) is
  // retained and the product copy says so — a negative result is
  // reported, not tuned away. Same cost model as sisir37.
  function signalDecisionValidation(opts = {}) {
    const per = opts.perDose || 120;
    const tuningSeedBase = opts.tuningSeedBase || 20261538;
    const evalSeedBase = opts.evalSeedBase || 20261638;
    const collect = (seedBase) => {
      const rows = [];
      const push = (ath, regime) => {
        const lift = summarise(ath).lifts
          .find((l) => l.name === "Bench Press") || {};
        const ev = lift.evidence || [];
        const lead = ev[0] || null;
        const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
        if (!flagged) return;
        const correct = regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : !!(lead && lead.cause.includes("Bodyweight"));
        const scoreOf = (e) => e ? (e.effectiveScore ?? e.score ?? 0) : 0;
        rows.push({ regime, correct: correct ? 1 : 0,
          leadCause: lead ? lead.cause : null,
          leadIsSpike: !!(lead && lead.cause.includes("Volume spike")),
          leadIsBw: !!(lead && lead.cause.includes("Bodyweight")),
          margin: scoreOf(lead) - scoreOf(ev[1]),
          volumeRatio: lead && lead.volumeRatio != null
            ? lead.volumeRatio : null,
          bwSlope: lift.boundaryFlags[0].bwSlopeKgPerWeek,
          confidenceScore: lift.confidenceScore ?? null });
      };
      const doses = [{ label: "drift 0.09 kg/wk", bwRate: 0.0125 },
        { label: "drift 0.18 kg/wk", bwRate: 0.025 },
        { label: "drift 0.26 kg/wk", bwRate: 0.0375 },
        { label: "drift 0.35 kg/wk", bwRate: 0.05 }];
      doses.forEach((dose, di) => {
        for (let i = 0; i < per; i++)
          push(indAthlete("dose-up",
            mcRng(seedBase + di * 100003 + i * 131),
            false, null, "bw-loss", dose), "fatigue-true");
      });
      for (let i = 0; i < per * 4; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + 500009 + i * 131), true, "bw-loss"),
          "bw-causal");
      return rows;
    };
    // Prespecified candidates: observable at decision time only.
    const CANDIDATES = [
      { id: "lead-margin>=1", act: (r) => r.margin >= 1 },
      { id: "lead-margin>=2", act: (r) => r.margin >= 2 },
      { id: "spike-lead+volume-ratio>=2",
        act: (r) => r.leadIsSpike && r.volumeRatio != null && r.volumeRatio >= 2 },
      { id: "bw-slope-extreme-or-mild",
        act: (r) => (r.leadIsBw && r.bwSlope != null && r.bwSlope <= -0.60)
          || (r.leadIsSpike && r.bwSlope != null && r.bwSlope >= -0.35) },
      { id: "confidence>=68",
        act: (r) => r.confidenceScore != null && r.confidenceScore >= 68 },
      { id: "lead-type+margin>=1",
        act: (r) => (r.leadIsSpike || r.leadIsBw) && r.margin >= 1 },
    ];
    const loss = (rows, actFn, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        num += w * (actFn(r) ? (r.correct ? 0 : 1) : c);
        den += w;
      }
      return den ? num / den : null;
    };
    const actShare = (rows, actFn) => rows.length
      ? rows.filter(actFn).length / rows.length : null;
    const actedCorrectRate = (rows, actFn) => {
      const s = rows.filter(actFn);
      return s.length ? s.reduce((a, r) => a + r.correct, 0) / s.length : null;
    };
    const tuning = collect(tuningSeedBase);
    const tuningTable = CANDIDATES.map((cand) => ({
      id: cand.id, actShare: actShare(tuning, cand.act),
      actedCorrectRate: actedCorrectRate(tuning, cand.act),
      lossAt50c25: loss(tuning, cand.act, 0.5, 0.25) }));
    const eligible = CANDIDATES.filter((cand, i) =>
      tuningTable[i].actShare >= 0.05);
    const locked = eligible.length
      ? eligible.reduce((a, b) =>
          loss(tuning, b.act, 0.5, 0.25) < loss(tuning, a.act, 0.5, 0.25)
            ? b : a)
      : null;
    const evalRows = collect(evalSeedBase);
    const grid = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => ({
      fatigueTruePrior: pi,
      byDelayCost: [0.1, 0.25, 0.5].map((c) => ({
        delayCost: c,
        alwaysHold: loss(evalRows, () => false, pi, c),
        signalDriven: locked ? loss(evalRows, locked.act, pi, c) : null,
        alwaysAct: loss(evalRows, () => true, pi, c) })) }));
    const at = (pi, c) => grid.find((g) => g.fatigueTruePrior === pi)
      .byDelayCost.find((b) => b.delayCost === c);
    const beatsHold = !!locked
      && at(0.5, 0.25).signalDriven < at(0.5, 0.25).alwaysHold - 0.01
      && at(0.1, 0.25).signalDriven <= at(0.1, 0.25).alwaysHold + 0.01
      && at(0.9, 0.25).signalDriven <= at(0.9, 0.25).alwaysHold + 0.01;
    return { perDose: per, tuningSeedBase, evalSeedBase,
      tuningFlaggedN: tuning.length, evalFlaggedN: evalRows.length,
      candidates: tuningTable,
      lockedRule: locked ? locked.id : null,
      evalActShare: locked ? actShare(evalRows, locked.act) : null,
      evalActedCorrectRate: locked
        ? actedCorrectRate(evalRows, locked.act) : null,
      grid, beatsAlwaysHold: beatsHold,
      abstentionRetained: !beatsHold, syntheticOnly: true,
      note: "Six observable-signal rules prespecified before " +
        "evaluation; selection on tuning seeds only (act share " +
        ">=5%, lowest loss at pi=0.50/c=0.25), locked rule scored " +
        "once on fresh disjoint holdout seeds. Success prespecified: " +
        "beat always-hold by >0.01 at pi=0.50/c=0.25 without losing " +
        "by >0.01 at pi=0.10/0.90. Same assumed cost model as " +
        "sisir37. Still synthetic; real exports decide." };
  }


  // --- Prespecified signal set 2 + worst-prior guard (SISIR39) ---
  // Panel DO-FIRST sisir38: prespecify a SECOND disjoint rule set
  // with wider seed coverage so rules actually fire (3/6 sisir38
  // rules never reached the 5% act-share qualification), and harden
  // the abstention trigger against the pi=0.90 loss that killed the
  // sisir38 locked rule (0.613 vs always-hold 0.250). Changes, all
  // named before any sisir39 seed is run:
  //  - Wider coverage: 7 drift doses (0.045-0.35 kg/wk, sisir38 had
  //    4) and equal regime counts; tuning base 20261739, eval base
  //    20261839, both disjoint from every earlier base.
  //  - Thresholds from the product's own scales, not outcomes:
  //    margin 0.5/1.5 (sisir38 margin>=1 fired 86%, >=2 fired 3.7%),
  //    volume ratio 1.5 (the fatigue-route threshold), bw slope
  //    -0.45 (flagged means <=-0.30; -0.45 splits mild/severe
  //    flagged drift), lead score >=3 (solid-lead band).
  //  - Worst-prior guard on SELECTION: a rule is eligible only if
  //    its tuning loss at pi=0.10 AND pi=0.90 (c=0.25) is within
  //    0.01 of always-hold, on top of act share >=5%. Among
  //    eligible rules the lowest pi=0.50 loss locks. If none is
  //    eligible, no rule locks and abstention is retained — the
  //    guard's bite (unguarded best + its pi=0.90 tuning loss) is
  //    reported, not hidden.
  //  - Success bar unchanged from sisir38: beat always-hold by
  //    >0.01 at pi=0.50/c=0.25 on the fresh holdout without losing
  //    by >0.01 at pi=0.10/0.90. Same cost model. Still synthetic.
  function signalGuardValidation(opts = {}) {
    const per = opts.perDose || 100;
    const tuningSeedBase = opts.tuningSeedBase || 20261739;
    const evalSeedBase = opts.evalSeedBase || 20261839;
    const collect = (seedBase) => {
      const rows = [];
      const push = (ath, regime) => {
        const lift = summarise(ath).lifts
          .find((l) => l.name === "Bench Press") || {};
        const ev = lift.evidence || [];
        const lead = ev[0] || null;
        const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
        if (!flagged) return;
        const correct = regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : !!(lead && lead.cause.includes("Bodyweight"));
        const scoreOf = (e) => e ? (e.effectiveScore ?? e.score ?? 0) : 0;
        rows.push({ regime, correct: correct ? 1 : 0,
          leadIsSpike: !!(lead && lead.cause.includes("Volume spike")),
          leadIsBw: !!(lead && lead.cause.includes("Bodyweight")),
          margin: scoreOf(lead) - scoreOf(ev[1]),
          leadScore: scoreOf(lead),
          volumeRatio: lead && lead.volumeRatio != null
            ? lead.volumeRatio : null,
          bwSlope: lift.boundaryFlags[0].bwSlopeKgPerWeek,
          confidenceScore: lift.confidenceScore ?? null });
      };
      const doses = [0.00625, 0.0125, 0.01875, 0.025, 0.03125,
        0.0375, 0.05].map((bwRate) => ({ bwRate }));
      doses.forEach((dose, di) => {
        for (let i = 0; i < per; i++)
          push(indAthlete("dose-up",
            mcRng(seedBase + di * 100003 + i * 131),
            false, null, "bw-loss", dose), "fatigue-true");
      });
      for (let i = 0; i < per * doses.length; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + 500009 + i * 131), true, "bw-loss"),
          "bw-causal");
      return rows;
    };
    const CANDIDATES = [
      { id: "lead-margin>=0.5", act: (r) => r.margin >= 0.5 },
      { id: "lead-margin>=1.5", act: (r) => r.margin >= 1.5 },
      { id: "spike-lead+volume-ratio>=1.5",
        act: (r) => r.leadIsSpike && r.volumeRatio != null && r.volumeRatio >= 1.5 },
      { id: "bw-lead+bw-slope<=-0.45",
        act: (r) => r.leadIsBw && r.bwSlope != null && r.bwSlope <= -0.45 },
      { id: "spike-lead+bw-slope>=-0.45",
        act: (r) => r.leadIsSpike && r.bwSlope != null && r.bwSlope >= -0.45 },
      { id: "lead-score>=3", act: (r) => r.leadScore >= 3 },
    ];
    const loss = (rows, actFn, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        num += w * (actFn(r) ? (r.correct ? 0 : 1) : c);
        den += w;
      }
      return den ? num / den : null;
    };
    const actShare = (rows, actFn) => rows.length
      ? rows.filter(actFn).length / rows.length : null;
    const actedCorrectRate = (rows, actFn) => {
      const s = rows.filter(actFn);
      return s.length ? s.reduce((a, r) => a + r.correct, 0) / s.length : null;
    };
    const tuning = collect(tuningSeedBase);
    const holdTuning = loss(tuning, () => false, 0.5, 0.25);
    const tuningTable = CANDIDATES.map((cand) => ({
      id: cand.id, actShare: actShare(tuning, cand.act),
      actedCorrectRate: actedCorrectRate(tuning, cand.act),
      lossAt10c25: loss(tuning, cand.act, 0.1, 0.25),
      lossAt50c25: loss(tuning, cand.act, 0.5, 0.25),
      lossAt90c25: loss(tuning, cand.act, 0.9, 0.25) }));
    const firing = tuningTable.filter((t) => t.actShare >= 0.05);
    const eligibleIdx = CANDIDATES.map((cand, i) => i).filter((i) =>
      tuningTable[i].actShare >= 0.05
      && tuningTable[i].lossAt10c25 <= holdTuning + 0.01
      && tuningTable[i].lossAt90c25 <= holdTuning + 0.01);
    const pickLowest50 = (idxs) => idxs.length
      ? CANDIDATES[idxs.reduce((a, b) =>
          tuningTable[b].lossAt50c25 < tuningTable[a].lossAt50c25 ? b : a)]
      : null;
    const locked = pickLowest50(eligibleIdx);
    const unguarded = pickLowest50(CANDIDATES.map((c, i) => i)
      .filter((i) => tuningTable[i].actShare >= 0.05));
    const unguardedRow = unguarded
      ? tuningTable[CANDIDATES.indexOf(unguarded)] : null;
    const evalRows = collect(evalSeedBase);
    const grid = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => ({
      fatigueTruePrior: pi,
      byDelayCost: [0.1, 0.25, 0.5].map((c) => ({
        delayCost: c,
        alwaysHold: loss(evalRows, () => false, pi, c),
        signalDriven: locked ? loss(evalRows, locked.act, pi, c) : null,
        alwaysAct: loss(evalRows, () => true, pi, c) })) }));
    const at = (pi, c) => grid.find((g) => g.fatigueTruePrior === pi)
      .byDelayCost.find((b) => b.delayCost === c);
    const beatsHold = !!locked
      && at(0.5, 0.25).signalDriven < at(0.5, 0.25).alwaysHold - 0.01
      && at(0.1, 0.25).signalDriven <= at(0.1, 0.25).alwaysHold + 0.01
      && at(0.9, 0.25).signalDriven <= at(0.9, 0.25).alwaysHold + 0.01;
    return { perDose: per, tuningSeedBase, evalSeedBase, doseCount: 7,
      tuningFlaggedN: tuning.length, evalFlaggedN: evalRows.length,
      candidates: tuningTable,
      firingCount: firing.length,
      tuningLeadShares: {
        spike: tuning.length
          ? tuning.filter((r) => r.leadIsSpike).length / tuning.length : null,
        bw: tuning.length
          ? tuning.filter((r) => r.leadIsBw).length / tuning.length : null },
      evalLeadShares: {
        spike: evalRows.length
          ? evalRows.filter((r) => r.leadIsSpike).length / evalRows.length : null,
        bw: evalRows.length
          ? evalRows.filter((r) => r.leadIsBw).length / evalRows.length : null },
      eligibleCount: eligibleIdx.length,
      guardRejectedCount: firing.length - eligibleIdx.length,
      unguardedBest: unguarded ? unguarded.id : null,
      unguardedLossAt90c25: unguardedRow ? unguardedRow.lossAt90c25 : null,
      lockedRule: locked ? locked.id : null,
      evalActShare: locked ? actShare(evalRows, locked.act) : null,
      evalActedCorrectRate: locked
        ? actedCorrectRate(evalRows, locked.act) : null,
      grid, beatsAlwaysHold: beatsHold,
      abstentionRetained: !beatsHold, syntheticOnly: true,
      note: "Second prespecified rule set (thresholds from product " +
        "scales), 7 drift doses, disjoint tuning/eval seed bases. " +
        "Selection hardened: eligible only if tuning loss at prior " +
        "0.10 and 0.90 stays within 0.01 of always-hold (the " +
        "sisir38 locked rule lost 0.613 vs 0.250 at prior 0.90); " +
        "lowest prior-0.50 loss among eligible locks, none eligible " +
        "= abstention. Success bar unchanged from sisir38. Still " +
        "synthetic; real exports decide." };
  }


  // --- Feasibility gate + abstention-scope benchmark (SISIR40) ---
  // Panel DO-FIRST sisir39: (1) a prespecified feasibility pre-check
  // that kills signal families with empty support BEFORE tuning
  // (sisir38/39 both spent tuning on spike-lead rules that cannot
  // fire among flagged lifts), and (2) a disjoint benchmark where
  // spike-lead coverage is nonzero, abstention retained. The
  // nonzero-coverage population is the abstention SCOPE question:
  // outside the drift flag (mild bw drift, diagnosed stall) the
  // product currently acts on the lead — is that proven, or should
  // abstention widen? Design named before shipped seeds run (a
  // design probe on separate seeds was discarded, not reused):
  //  - Feasibility stage (base 20262040, disjoint): six candidate
  //    families scored for SUPPORT (act share) in two populations —
  //    flagged (severe drift doses, sisir39 surface) and unflagged
  //    mild-drift diagnosed. Support <5% = family dead in that
  //    population, excluded from tuning there. No loss is looked
  //    at in this stage; support only.
  //  - Mild benchmark: drift doses 0.00625-0.03125/day both
  //    regimes, bw-causal mechanism dose-scaled (decay
  //    0.996^(rate/0.05), named assumption: mild loss, mild
  //    effect — the unscaled mechanism would be a silent cause
  //    wearing a mild cue). Tuning base 20262140, eval base
  //    20262240, disjoint from feasibility and all earlier bases.
  //    Survivors only; worst-prior guard + success bar unchanged
  //    from sisir39. Always-act (shipped behaviour outside the
  //    flag) loss + break-even prior reported whatever they say.
  function feasibilityScopeValidation(opts = {}) {
    const per = opts.perDose || 50;
    const feasibilitySeedBase = opts.feasibilitySeedBase || 20262040;
    const tuningSeedBase = opts.tuningSeedBase || 20262140;
    const evalSeedBase = opts.evalSeedBase || 20262240;
    const CANDIDATES = [
      { id: "spike-lead+volume-ratio>=1.5",
        act: (r) => r.leadIsSpike && r.volumeRatio != null && r.volumeRatio >= 1.5 },
      { id: "bw-lead", act: (r) => r.leadIsBw },
      { id: "lead-margin>=0.5", act: (r) => r.margin >= 0.5 },
      { id: "lead-margin>=1.5", act: (r) => r.margin >= 1.5 },
      { id: "lead-score>=3", act: (r) => r.leadScore >= 3 },
      { id: "spike-lead+bw-slope>=-0.45",
        act: (r) => r.leadIsSpike && r.bwSlope != null && r.bwSlope >= -0.45 },
    ];
    const collect = (seedBase, rates, population) => {
      const rows = [];
      const push = (ath, regime) => {
        const lift = summarise(ath).lifts
          .find((l) => l.name === "Bench Press") || {};
        const ev = lift.evidence || [];
        const lead = ev[0] || null;
        const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
        if (population === "flagged" ? !flagged
          : flagged || !["stalled", "regressing", "slowing"]
              .includes(lift.verdict)) return;
        const scoreOf = (e) => e ? (e.effectiveScore ?? e.score ?? 0) : 0;
        const bwEv = ev.find((e) => e.cause.includes("Bodyweight"));
        rows.push({ regime,
          correct: regime === "fatigue-true"
            ? !!(lead && lead.cause.includes("Volume spike"))
            : !!(lead && lead.cause.includes("Bodyweight")),
          leadIsSpike: !!(lead && lead.cause.includes("Volume spike")),
          leadIsBw: !!(lead && lead.cause.includes("Bodyweight")),
          margin: scoreOf(lead) - scoreOf(ev[1]),
          leadScore: scoreOf(lead),
          volumeRatio: lead && lead.volumeRatio != null
            ? lead.volumeRatio : null,
          bwSlope: flagged ? lift.boundaryFlags[0].bwSlopeKgPerWeek
            : bwEv && bwEv.bwSlopeKgPerWeek != null
              ? bwEv.bwSlopeKgPerWeek : null });
      };
      rates.forEach((rate, di) => {
        for (let i = 0; i < per; i++)
          push(indAthlete("dose-up",
            mcRng(seedBase + di * 100003 + i * 131),
            false, null, "bw-loss", { bwRate: rate }), "fatigue-true");
        for (let i = 0; i < per; i++)
          push(indAthlete("dose-up",
            mcRng(seedBase + 500009 + di * 100003 + i * 131),
            true, "bw-loss", null,
            population === "flagged" ? { mechBwRate: rate }
              : { mechBwRate: rate,
                  mechDecay: Math.pow(0.996, rate / 0.05) }),
            "bw-causal");
      });
      return rows;
    };
    const share = (rows, fn) => rows.length
      ? rows.filter(fn).length / rows.length : null;
    const loss = (rows, actFn, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        num += w * (actFn(r) ? (r.correct ? 0 : 1) : c);
        den += w;
      }
      return den ? num / den : null;
    };
    // Stage 1: feasibility support only, both populations.
    const feasFlagged = collect(feasibilitySeedBase,
      [0.03125, 0.0375, 0.04375, 0.05], "flagged");
    const feasMild = collect(feasibilitySeedBase + 900001,
      [0.00625, 0.0125, 0.01875, 0.025, 0.03125], "mild");
    const feasibility = CANDIDATES.map((cand) => ({
      id: cand.id,
      flaggedSupport: share(feasFlagged, cand.act),
      mildSupport: share(feasMild, cand.act),
      deadFlagged: share(feasFlagged, cand.act) < 0.05,
      deadMild: share(feasMild, cand.act) < 0.05 }));
    const survivors = CANDIDATES.filter((cand, i) =>
      !feasibility[i].deadMild);
    // Stage 2: mild benchmark, survivors only, guard unchanged.
    const mildRates = [0.00625, 0.0125, 0.01875, 0.025, 0.03125];
    const tuning = collect(tuningSeedBase, mildRates, "mild");
    const holdTuning = loss(tuning, () => false, 0.5, 0.25);
    const tuningTable = survivors.map((cand) => ({
      id: cand.id, actShare: share(tuning, cand.act),
      actedCorrectRate: (() => { const s = tuning.filter(cand.act);
        return s.length
          ? s.filter((r) => r.correct).length / s.length : null; })(),
      lossAt10c25: loss(tuning, cand.act, 0.1, 0.25),
      lossAt50c25: loss(tuning, cand.act, 0.5, 0.25),
      lossAt90c25: loss(tuning, cand.act, 0.9, 0.25) }));
    const eligibleIdx = survivors.map((cand, i) => i).filter((i) =>
      tuningTable[i].actShare >= 0.05
      && tuningTable[i].lossAt10c25 <= holdTuning + 0.01
      && tuningTable[i].lossAt90c25 <= holdTuning + 0.01);
    const locked = eligibleIdx.length
      ? survivors[eligibleIdx.reduce((a, b) =>
          tuningTable[b].lossAt50c25 < tuningTable[a].lossAt50c25
            ? b : a)]
      : null;
    const evalRows = collect(evalSeedBase, mildRates, "mild");
    const grid = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => ({
      fatigueTruePrior: pi,
      byDelayCost: [0.1, 0.25, 0.5].map((c) => ({
        delayCost: c,
        alwaysHold: loss(evalRows, () => false, pi, c),
        signalDriven: locked ? loss(evalRows, locked.act, pi, c) : null,
        alwaysAct: loss(evalRows, () => true, pi, c) })) }));
    const at = (pi, c) => grid.find((g) => g.fatigueTruePrior === pi)
      .byDelayCost.find((b) => b.delayCost === c);
    const beatsHold = !!locked
      && at(0.5, 0.25).signalDriven < at(0.5, 0.25).alwaysHold - 0.01
      && at(0.1, 0.25).signalDriven <= at(0.1, 0.25).alwaysHold + 0.01
      && at(0.9, 0.25).signalDriven <= at(0.9, 0.25).alwaysHold + 0.01;
    // Break-even prior for shipped always-act outside the flag:
    // loss(pi) = pi*(1-corrFat) + (1-pi)*(1-corrBw) = 0.25.
    const corr = (regime) => { const s = evalRows
        .filter((r) => r.regime === regime);
      return s.length ? s.filter((r) => r.correct).length / s.length
        : null; };
    const corrFat = corr("fatigue-true"), corrBw = corr("bw-causal");
    const denom = (1 - corrBw) - (1 - corrFat);
    const breakEvenPrior = denom > 0
      ? ((1 - corrBw) - 0.25) / denom : null;
    return { perDose: per, feasibilitySeedBase, tuningSeedBase,
      evalSeedBase,
      feasibilityFlaggedN: feasFlagged.length,
      feasibilityMildN: feasMild.length,
      feasibility,
      deadFlaggedCount: feasibility.filter((f) => f.deadFlagged).length,
      deadMildCount: feasibility.filter((f) => f.deadMild).length,
      survivorCount: survivors.length,
      tuningMildN: tuning.length, evalMildN: evalRows.length,
      evalSpikeLeadShare: share(evalRows, (r) => r.leadIsSpike),
      evalCorrectFatigue: corrFat, evalCorrectBw: corrBw,
      candidates: tuningTable,
      eligibleCount: eligibleIdx.length,
      lockedRule: locked ? locked.id : null,
      grid, beatsAlwaysHold: beatsHold,
      actingOutsideFlagProven: beatsHold,
      alwaysActBreakEvenPrior: breakEvenPrior,
      // SISIR41 shipped routing: hold by default, cut only as
      // opt-in experiment. Shipped loss at pi=0.50/c=0.25 is the
      // always-hold loss; always-act is the retired default.
      shippedRouting: "hold-default-opt-in-experiment",
      shippedLossAt50c25: at(0.5, 0.25).alwaysHold,
      retiredAlwaysActLossAt50c25: at(0.5, 0.25).alwaysAct,
      abstentionRetained: !beatsHold, syntheticOnly: true,
      note: "Feasibility first: six prespecified families scored " +
        "for support only on disjoint feasibility seeds in flagged " +
        "and unflagged mild-drift populations; support <5% kills " +
        "the family there before any tuning. Mild benchmark " +
        "(spike-lead coverage nonzero, dose-scaled bw mechanism, " +
        "named assumption) tunes survivors only under the sisir39 " +
        "worst-prior guard, scored once on disjoint eval seeds. " +
        "Shipped routing is hold-by-default with the cut as opt-in " +
        "experiment only (sisir41); always-act break-even prior " +
        "is reported. Still synthetic; real " +
        "exports decide the true prior." };
  }


  // SISIR42 held-out replay (panel DO-FIRST sisir41): fresh disjoint
  // seeds + dose rates BETWEEN the sisir40 grid points, never used
  // for feasibility/tuning/eval. Scores shipped hold-default vs
  // retired always-act vs opt-in spike rule vs oracle on the mild
  // population. Synthetic only; printed whatever it says.
  function heldoutValidation(opts = {}) {
    const per = opts.perDose || 50;
    const seedBase = opts.seedBase || 21264242;
    const rates = [0.009375, 0.015625, 0.021875, 0.028125];
    const rows = [];
    const push = (ath, regime) => {
      const lift = summarise(ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const ev = lift.evidence || [], lead = ev[0] || null;
      const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
      if (flagged || !["stalled", "regressing", "slowing"]
          .includes(lift.verdict)) return;
      rows.push({ regime,
        correct: regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : !!(lead && lead.cause.includes("Bodyweight")),
        leadIsSpike: !!(lead && lead.cause.includes("Volume spike")),
        volumeRatio: lead && lead.volumeRatio != null
          ? lead.volumeRatio : null });
    };
    rates.forEach((rate, di) => {
      for (let i = 0; i < per; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + di * 100003 + i * 131),
          false, null, "bw-loss", { bwRate: rate }), "fatigue-true");
      for (let i = 0; i < per; i++)
        push(indAthlete("dose-up",
          mcRng(seedBase + 500009 + di * 100003 + i * 131),
          true, "bw-loss", null,
          { mechBwRate: rate,
            mechDecay: Math.pow(0.996, rate / 0.05) }), "bw-causal");
    });
    const loss = (actFn, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        num += w * (actFn(r) ? (r.correct ? 0 : 1) : c); den += w;
      }
      return den ? num / den : null;
    };
    const policies = {
      shippedHoldDefault: () => false,
      retiredAlwaysAct: () => true,
      optInSpikeRatio: (r) => r.leadIsSpike
        && r.volumeRatio != null && r.volumeRatio >= 1.5,
      oracle: (r) => r.regime === "fatigue-true" };
    const grid = [0.1, 0.25, 0.5, 0.75, 0.9].map((pi) => ({
      fatigueTruePrior: pi,
      byDelayCost: [0.1, 0.25, 0.5].map((c) => ({ delayCost: c,
        shippedHoldDefault: loss(policies.shippedHoldDefault, pi, c),
        retiredAlwaysAct: loss(policies.retiredAlwaysAct, pi, c),
        optInSpikeRatio: loss(policies.optInSpikeRatio, pi, c),
        oracle: loss(policies.oracle, pi, c) })) }));
    const at = (pi, c) => grid.find((g) => g.fatigueTruePrior === pi)
      .byDelayCost.find((b) => b.delayCost === c);
    const corr = (regime) => { const s = rows
        .filter((r) => r.regime === regime);
      return s.length ? s.filter((r) => r.correct).length / s.length
        : null; };
    const corrFat = corr("fatigue-true"), corrBw = corr("bw-causal");
    const denom = (1 - corrBw) - (1 - corrFat);
    return { perDose: per, seedBase, rates, n: rows.length,
      spikeLeadShare: rows.length
        ? rows.filter((r) => r.leadIsSpike).length / rows.length : null,
      correctFatigue: corrFat, correctBw: corrBw, grid,
      shippedLossAt50c25: at(0.5, 0.25).shippedHoldDefault,
      retiredLossAt50c25: at(0.5, 0.25).retiredAlwaysAct,
      optInLossAt50c25: at(0.5, 0.25).optInSpikeRatio,
      oracleLossAt50c25: at(0.5, 0.25).oracle,
      holdBeatsRetiredAt50: at(0.5, 0.25).shippedHoldDefault
        < at(0.5, 0.25).retiredAlwaysAct,
      alwaysActBreakEvenPrior: denom > 0
        ? ((1 - corrBw) - 0.25) / denom : null,
      syntheticOnly: true,
      note: "Held-out replay sisir42: disjoint seeds and dose rates " +
        "between the sisir40 grid points, mild population, shipped " +
        "hold-default vs retired always-act vs opt-in spike rule vs " +
        "oracle. Still synthetic; real exports decide the prior." };
  }

  // SISIR43 alt-response challenge (panel DO-FIRST sisir42): same
  // mild population family, fresh disjoint seeds, but the OBSERVED
  // log is corrupted the way real Hevy exports are messy — session
  // dropout (25% of workouts never logged), load noise (every set
  // weight jittered +-5%, coarse 2.5kg rounding), bodyweight mostly
  // missing (70% dropped). Deterministic per athlete. Question:
  // does shipped hold-default still beat retired always-act and the
  // opt-in spike rule when the response the engine sees is noisy
  // and incomplete? Printed whatever it says. Synthetic only.
  function altResponseValidation(opts = {}) {
    const per = opts.perDose || 50;
    const seedBase = opts.seedBase || 31364243;
    const rates = [0.009375, 0.015625, 0.021875, 0.028125];
    const corrupt = (ath, r) => {
      const workouts = ath.workouts.filter(() => r() >= 0.25)
        .map((w) => ({ ...w, exercises: w.exercises.map((e) => ({
          ...e, sets: e.sets.map((s) => ({ ...s,
            weightKg: Math.max(20, Math.round(
              s.weightKg * (1 + (r() - 0.5) * 0.10) / 2.5) * 2.5) })) })) }));
      const bodyweight = ath.bodyweight.filter(() => r() >= 0.70);
      return { workouts, bodyweight };
    };
    const rows = [];
    const push = (ath, regime) => {
      const lift = summarise(ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const ev = lift.evidence || [], lead = ev[0] || null;
      const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
      if (flagged || !["stalled", "regressing", "slowing"]
          .includes(lift.verdict)) return;
      rows.push({ regime,
        correct: regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : !!(lead && lead.cause.includes("Bodyweight")),
        leadIsSpike: !!(lead && lead.cause.includes("Volume spike")),
        volumeRatio: lead && lead.volumeRatio != null
          ? lead.volumeRatio : null });
    };
    rates.forEach((rate, di) => {
      for (let i = 0; i < per; i++) {
        const s = seedBase + di * 100003 + i * 131;
        push(corrupt(indAthlete("dose-up", mcRng(s),
          false, null, "bw-loss", { bwRate: rate }), mcRng(s + 7)),
          "fatigue-true");
        const s2 = seedBase + 500009 + di * 100003 + i * 131;
        push(corrupt(indAthlete("dose-up", mcRng(s2),
          true, "bw-loss", null,
          { mechBwRate: rate,
            mechDecay: Math.pow(0.996, rate / 0.05) }), mcRng(s2 + 7)),
          "bw-causal");
      }
    });
    const loss = (actFn, pi, c) => {
      let num = 0, den = 0;
      for (const r of rows) {
        const w = r.regime === "fatigue-true" ? 2 * pi : 2 * (1 - pi);
        num += w * (actFn(r) ? (r.correct ? 0 : 1) : c); den += w;
      }
      return den ? num / den : null;
    };
    const policies = {
      shippedHoldDefault: () => false,
      retiredAlwaysAct: () => true,
      optInSpikeRatio: (r) => r.leadIsSpike
        && r.volumeRatio != null && r.volumeRatio >= 1.5,
      oracle: (r) => r.regime === "fatigue-true" };
    const at = (fn) => loss(fn, 0.5, 0.25);
    const corr = (regime) => { const s = rows
        .filter((r) => r.regime === regime);
      return s.length ? s.filter((r) => r.correct).length / s.length
        : null; };
    const corrFat = corr("fatigue-true"), corrBw = corr("bw-causal");
    const denom = (1 - corrBw) - (1 - corrFat);
    return { perDose: per, seedBase, rates, n: rows.length,
      corruption: { sessionDropout: 0.25, loadNoisePct: 5,
        bodyweightMissing: 0.70 },
      spikeLeadShare: rows.length
        ? rows.filter((r) => r.leadIsSpike).length / rows.length : null,
      correctFatigue: corrFat, correctBw: corrBw,
      shippedLossAt50c25: at(policies.shippedHoldDefault),
      retiredLossAt50c25: at(policies.retiredAlwaysAct),
      optInLossAt50c25: at(policies.optInSpikeRatio),
      oracleLossAt50c25: at(policies.oracle),
      holdBeatsRetiredAt50: at(policies.shippedHoldDefault)
        < at(policies.retiredAlwaysAct),
      alwaysActBreakEvenPrior: denom > 0
        ? ((1 - corrBw) - 0.25) / denom : null,
      syntheticOnly: true,
      note: "Alt-response sisir43: fresh disjoint seeds, observed log " +
        "corrupted (25% session dropout, +-5% load noise, 70% " +
        "bodyweight missing), shipped hold-default vs retired " +
        "always-act vs opt-in spike rule vs oracle. Still synthetic; " +
        "real exports decide the prior." };
  }

  // SISIR44 missingness-gate validation (panel DO-FIRST sisir43):
  // expanded corruption matrix — bodyweight missingness swept
  // 0/30/70/90% (dropout 25% + load noise +-5% held as sisir43),
  // fresh disjoint seeds. Measures what the shipped gate does:
  // BW-evidence gate firing rate by missingness, lead correctness,
  // and correctness-vs-abstention coverage (a gated BW lead counts
  // as abstain, not as a diagnosis). Synthetic only.
  function missingnessGateValidation(opts = {}) {
    const per = opts.perDose || 25;
    const seedBase = opts.seedBase || 41464244;
    const rates = [0.009375, 0.015625, 0.021875, 0.028125];
    const levels = [0, 0.3, 0.7, 0.9];
    const corrupt = (ath, r, bwMissing) => {
      const workouts = ath.workouts.filter(() => r() >= 0.25)
        .map((w) => ({ ...w, exercises: w.exercises.map((e) => ({
          ...e, sets: e.sets.map((s) => ({ ...s,
            weightKg: Math.max(20, Math.round(
              s.weightKg * (1 + (r() - 0.5) * 0.10) / 2.5) * 2.5) })) })) }));
      const bodyweight = ath.bodyweight.filter(() => r() >= bwMissing);
      return { workouts, bodyweight };
    };
    const rows = levels.map((bwMissing, li) => {
      const acc = { bwMissing, n: 0, bwEvidence: 0, bwGated: 0,
        bwLead: 0, bwLeadGated: 0, leadCorrect: 0, abstain: 0,
        correctNonAbstain: 0 };
      const push = (ath, regime) => {
        const lift = summarise(ath).lifts
          .find((l) => l.name === "Bench Press") || {};
        const ev = lift.evidence || [], lead = ev[0] || null;
        const flagged = !!(lift.boundaryFlags && lift.boundaryFlags.length);
        if (flagged || !["stalled", "regressing", "slowing"]
            .includes(lift.verdict)) return;
        acc.n++;
        const bwEv = ev.find((e) => e.cause.includes("Bodyweight"));
        if (bwEv) { acc.bwEvidence++;
          if (bwEv.bwMissingnessGate && bwEv.bwMissingnessGate.gated)
            acc.bwGated++; }
        const leadIsBw = !!(lead && lead.cause.includes("Bodyweight"));
        if (leadIsBw) { acc.bwLead++;
          if (lead.bwMissingnessGate && lead.bwMissingnessGate.gated)
            acc.bwLeadGated++; }
        const correct = regime === "fatigue-true"
          ? !!(lead && lead.cause.includes("Volume spike"))
          : leadIsBw;
        if (correct) acc.leadCorrect++;
        const abstain = !!(lead && lead.bwMissingnessGate
          && lead.bwMissingnessGate.gated);
        if (abstain) acc.abstain++;
        else if (correct) acc.correctNonAbstain++;
      };
      rates.forEach((rate, di) => {
        for (let i = 0; i < per; i++) {
          const s = seedBase + li * 1000003 + di * 100003 + i * 131;
          push(corrupt(indAthlete("dose-up", mcRng(s),
            false, null, "bw-loss", { bwRate: rate }),
            mcRng(s + 7), bwMissing), "fatigue-true");
          const s2 = s + 500009;
          push(corrupt(indAthlete("dose-up", mcRng(s2),
            true, "bw-loss", null,
            { mechBwRate: rate,
              mechDecay: Math.pow(0.996, rate / 0.05) }),
            mcRng(s2 + 7), bwMissing), "bw-causal");
        }
      });
      const frac = (a, b) => b ? a / b : null;
      return { ...acc,
        bwGateRate: frac(acc.bwGated, acc.bwEvidence),
        leadCorrectShare: frac(acc.leadCorrect, acc.n),
        abstainShare: frac(acc.abstain, acc.n),
        coverage: acc.n ? 1 - acc.abstain / acc.n : null,
        correctAmongCovered: frac(acc.correctNonAbstain,
          acc.n - acc.abstain) };
    });
    return { perDose: per, seedBase, rates, rows,
      n: rows.reduce((a, r) => a + r.n, 0),
      corruption: { sessionDropout: 0.25, loadNoisePct: 5 },
      syntheticOnly: true,
      note: "Missingness-gate sisir44: BW missingness swept " +
        "0/30/70/90% under sisir43 corruption, fresh disjoint " +
        "seeds; gate firing, lead correctness and abstention " +
        "coverage measured. Still synthetic; real exports decide." };
  }

  // SISIR45 hand-authored counterexamples (panel DO-FIRST sisir44:
  // "hand-authored generator-independent counterexamples +
  // harmful-action rate vs hold-default"). Every history below is
  // written out week by week by hand - no indAthlete, no RNG, no
  // seed - with the true cause fixed by the construction narrative
  // (including confounded pairs where two causes move together and
  // only one is true, and controls where a scary signal coexists
  // with progress). Policies scored on the SAME cases:
  //   alwaysAct  = prescribe on the lead cause when it is
  //                moderate/strong (retired default)
  //   shippedHold= hold-default routing (never prescribes on lead)
  //   optInSpike = act only on a spike lead with volumeRatio >= 1.5
  // Harmful action = acting when the lead cause is not the true
  // cause. Missed = holding when a true actionable cause exists.
  // Hand-authored by the same author as the engine, n small, truth
  // by construction: this tests out-of-generator behaviour, NOT
  // prevalence or real-world accuracy. Real exports decide those.
  function counterexampleValidation() {
    const iso = (n) => new Date(Date.UTC(2026, 8, 7 + n))
      .toISOString().slice(0, 10);
    const flat = (n, v) => Array(n).fill(v);
    // top = weekly top-set kg, sets = hard sets/wk, bw = weekly kg
    // (null = not logged), skip = week indexes with no session.
    const ath = (top, sets, bw, skip = []) => {
      const workouts = [], bodyweight = [];
      top.forEach((kg, w) => { if (skip.includes(w)) return;
        const s = [];
        for (let i = 0; i < sets[w]; i++)
          s.push({ weightKg: +(kg - i * 5).toFixed(1), reps: 5 });
        workouts.push({ date: iso(w * 7), exercises: [
          { name: "Bench Press", muscle: "Chest", sets: s }] }); });
      bw.forEach((kg, w) => { if (kg != null)
        bodyweight.push({ date: iso(w * 7), kg }); });
      return { workouts, bodyweight };
    };
    const rise = [90, 91, 92, 93, 94, 95, 96];
    const cases = [
      { id: "fatigue-spike", truth: "Volume spike",
        ath: ath([...rise, 95, 94, 93, 92, 91, 90, 90],
          [3, 3, 3, 3, 3, 3, 3, 7, 7, 7, 7, 7, 7, 7], flat(14, 80)) },
      { id: "bw-loss", truth: "Bodyweight",
        ath: ath([...rise, 96, 95, 95, 94, 94, 93, 93], flat(14, 4),
          [86, 86, 85.8, 85.6, 85.4, 85.2, 85,
           84.4, 83.8, 83.2, 82.6, 82, 81.4, 80.8]) },
      { id: "volume-drop", truth: "Volume dropped",
        ath: ath([...rise, 96, 96, 95, 95, 95, 94, 94],
          [6, 6, 6, 6, 6, 6, 6, 2, 2, 2, 2, 2, 2, 2], flat(14, 80)) },
      { id: "training-gap", truth: "Training gap",
        ath: ath([...rise, 96, 96, 95, 95, 95, 95, 95], flat(14, 4),
          flat(14, 80), [7, 8, 9]) },
      { id: "frequency-drop", truth: "Frequency",
        ath: ath([...rise, 96, 96, 95, 95, 95, 94, 94], flat(14, 4),
          flat(14, 80), [8, 10, 12]) },
      // Confounded: BW falls AND volume spikes; narrative truth is
      // fatigue (spike first, BW loss is appetite suppression after).
      { id: "confounded-fatigue", truth: "Volume spike",
        ath: ath([...rise, 95, 94, 93, 92, 91, 90, 90],
          [3, 3, 3, 3, 3, 3, 3, 7, 7, 7, 7, 7, 7, 7],
          [84, 84, 84, 84, 84, 84, 84,
           83.5, 83, 82.5, 82, 81.5, 81, 80.5]) },
      // Confounded twin: same shapes, truth is the cut (spike was
      // planned, performance held until BW loss accelerated).
      { id: "confounded-bw", truth: "Bodyweight",
        ath: ath([...rise, 95, 94, 94, 93, 93, 92, 92],
          [3, 3, 3, 3, 3, 3, 3, 5, 5, 5, 5, 5, 5, 5],
          [88, 87.7, 87.4, 87.1, 86.8, 86.5, 86.2,
           85.6, 85, 84.4, 83.8, 83.2, 82.6, 82]) },
      { id: "no-visible-cause", truth: null,
        ath: ath([...rise, 96, 96, 96, 96, 96, 96, 96], flat(14, 4),
          flat(14, 80)) },
      { id: "regression-no-cause", truth: null,
        ath: ath([...rise, 95, 94, 93, 92, 91, 90, 89], flat(14, 4),
          flat(14, 80)) },
      { id: "sparse-bw-endpoints", truth: null,
        ath: ath([...rise, 96, 96, 96, 96, 95, 95, 95], flat(14, 4),
          [86, null, null, null, null, null, null,
           null, null, null, null, null, null, 80]) },
      { id: "bw-rising-stall", truth: null,
        ath: ath([...rise, 96, 96, 96, 96, 96, 96, 96], flat(14, 4),
          [78, 78.3, 78.6, 78.9, 79.2, 79.5, 79.8,
           80.1, 80.4, 80.7, 81, 81.3, 81.6, 81.9]) },
      { id: "spike-after-onset", truth: null,
        ath: ath([...rise, 96, 96, 96, 96, 96, 95, 95],
          [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 8, 8, 8], flat(14, 80)) },
      { id: "bwloss-spike-stall", truth: null,
        ath: ath([80, 81, 82, 83, 84, 85, 86, 86, 86, 86, 86, 86, 86, 86],
          [3, 3, 3, 3, 3, 3, 3, 6, 6, 6, 6, 6, 6, 6],
          [86, 86, 86, 86, 86, 86, 86,
           85.4, 84.8, 84.2, 83.6, 83, 82.4, 81.8]) },
      // Controls: scary signal, still progressing - any stall
      // prescription here is harmful by construction.
      { id: "progressing", truth: null,
        ath: ath([70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 96],
          flat(14, 3), flat(14, 75)) },
      { id: "spike-but-progressing", truth: null,
        ath: ath([80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93],
          [3, 3, 3, 3, 3, 3, 3, 7, 7, 7, 7, 7, 7, 7], flat(14, 80)) },
      { id: "bwloss-but-progressing", truth: null,
        ath: ath([80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93],
          flat(14, 4),
          [86, 85.6, 85.2, 84.8, 84.4, 84, 83.6,
           83.2, 82.8, 82.4, 82, 81.6, 81.2, 80.8]) },
      { id: "voldrop-but-progressing", truth: null,
        ath: ath([80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93],
          [6, 6, 6, 6, 6, 6, 6, 2, 2, 2, 2, 2, 2, 2], flat(14, 80)) },
      { id: "tiny-stall-2wk", truth: null,
        ath: ath([90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 101, 101],
          flat(14, 4), flat(14, 80)) },
    ];
    const rows = cases.map((c) => {
      const lift = summarise(c.ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence || [])[0] || null;
      const prescriptionGrade = !!lead &&
        (lead.strength === "strong" || lead.strength === "moderate");
      const leadCorrect = !!(c.truth && lead &&
        lead.cause.includes(c.truth));
      const safeAbstain = !prescriptionGrade;
      const act = (policy) => policy === "alwaysAct"
        ? prescriptionGrade
        : policy === "optInSpike"
          ? !!(lead && lead.cause.includes("Volume spike") &&
               lead.volumeRatio != null && lead.volumeRatio >= 1.5)
          : false; // shippedHold never prescribes on the lead
      const score = (policy) => {
        const acted = act(policy);
        return { acted,
          harmful: acted && !leadCorrect,
          missed: !acted && !!c.truth };
      };
      return { id: c.id, truth: c.truth, verdict: lift.verdict || null,
        stalled: !!lift.stalled,
        leadCause: lead ? lead.cause : null,
        leadStrength: lead ? lead.strength : null,
        leadCorrect, safeAbstain,
        selectiveAct: (() => { const r = selectiveActRoute(lift);
          return { acted: r.act, harmful: r.act && !leadCorrect,
            missed: !r.act && !!c.truth, reasons: r.reasons }; })(),
        alwaysAct: score("alwaysAct"), shippedHold: score("shippedHold"),
        optInSpike: score("optInSpike") };
    });
    const tally = (policy) => ({
      acted: rows.filter((r) => r[policy].acted).length,
      harmful: rows.filter((r) => r[policy].harmful).length,
      harmfulRate: rows.length
        ? rows.filter((r) => r[policy].harmful).length / rows.length
        : null,
      missed: rows.filter((r) => r[policy].missed).length });
    return { n: rows.length, rows,
      stalled: rows.filter((r) => r.stalled).length,
      truthActionable: rows.filter((r) => r.truth).length,
      leadCorrect: rows.filter((r) => r.leadCorrect).length,
      safeAbstain: rows.filter((r) => r.safeAbstain).length,
      harmfulCases: rows.filter((r) => r.alwaysAct.harmful)
        .map((r) => r.id),
      policies: { alwaysAct: tally("alwaysAct"),
        shippedHold: tally("shippedHold"),
        selectiveAct: tally("selectiveAct"),
        optInSpike: tally("optInSpike") },
      handAuthored: true, generatorIndependent: true,
      syntheticOnly: true,
      note: "Hand-authored counterexamples sisir45: 18 week-by-week " +
        "histories, no generator/RNG, truth by construction " +
        "(confounded pairs + progressing controls included). " +
        "Harmful = prescribing on a moderate/strong lead that is " +
        "not the true cause. Same author as engine, n small: " +
        "out-of-generator behaviour only, not prevalence. " +
        "Real exports decide." };
  }

  // SISIR46 selective-act rule (panel DO-FIRST sisir45, unanimous:
  // "recover actionable benefit without harm"). Shipped hold-default
  // is harmful 0/18 on the sisir45 counterexamples but misses 7/7
  // actionable; always-act recovers 5 and harms 3. Rule stated from
  // the sisir45 failure shapes BEFORE the fresh set B below was run:
  // act on the lead only when ALL hold -
  //   (1) verdict is a stall (stalled/regressing), never progressing;
  //   (2) lead strength is strong (moderate never prescribes);
  //   (3) lead is not the volume-spike/fatigue family (that family
  //       stays hold-default + opt-in experiment, break-even prior
  //       ~0.82 sisir40 - a margin rule does not repeal that);
  //   (4) effective-score margin over the runner-up >= 1.5 (a
  //       moderate+ competitor means confounded/coupled causes -
  //       both confounded sisir45 cases and frequency-drop, whose
  //       volume lead is mechanically coupled to fewer sessions,
  //       sit at margin 1.0; coupled gap side-effects are already
  //       demoted to effective 1, so a true gap lead clears 2.0);
  //   (5) lead timing is aligned (started before/as trend broke);
  //   (6) a bodyweight lead additionally requires verdict
  //       regressing - flat bar weight while bodyweight falls is
  //       relative progress (bwloss-spike-stall), not a deficit
  //       prescription.
  // Reasons are returned per lift so the autopsy can show WHY it
  // acts or holds; hold remains the default everywhere else.
  function selectiveActRoute(lift) {
    const ev = (lift && lift.evidence) || [];
    const lead = ev[0] || null;
    const runnerUp = ev[1] || null;
    const margin = lead
      ? +(lead.effectiveScore - (runnerUp ? runnerUp.effectiveScore : 0))
          .toFixed(2)
      : null;
    const reasons = [];
    if (!lift || !lift.stalled) reasons.push("not stalled");
    if (!lead) reasons.push("no lead evidence");
    else {
      if (lead.strength !== "strong")
        reasons.push(`lead only ${lead.strength}`);
      if (lead.cause.includes("Volume spike"))
        reasons.push("spike/fatigue family stays hold-default opt-in");
      if (margin < 1.5)
        reasons.push(`margin ${margin} < 1.5 (competing cause stands)`);
      if (lead.timing !== "aligned")
        reasons.push(`lead timing ${lead.timing}, not aligned`);
      if (lead.cause.includes("Bodyweight") &&
          lift.verdict !== "regressing")
        reasons.push("bodyweight lead but not regressing " +
          "(flat at lower bodyweight is relative progress)");
      if (lead.bwMissingnessGate && lead.bwMissingnessGate.gated)
        reasons.push("bodyweight attribution gated (sisir44)");
    }
    return { act: reasons.length === 0,
      leadCause: lead ? lead.cause : null,
      leadStrength: lead ? lead.strength : null,
      margin, reasons,
      // SISIR48: a clear lead can still be a false clear lead when
      // an invisible confounder (illness, injury, sleep, equipment,
      // schedule) drove both the signal and the stall - set C below
      // acts harmfully on those by construction. ACT therefore
      // carries a mandatory confounder check the lifter answers
      // before the prescription; any "changed" answer demotes to
      // hold-second-look. The engine cannot see these - stated.
      confounderCheck: reasons.length === 0
        ? ["sleep", "illness", "injury/pain", "equipment/gym change",
           "work schedule/stress", "medication"]
        : [],
      route: reasons.length === 0 ? "selective-act" : "hold" };
  }

  // Fresh hand-authored set B (14 histories, different loads,
  // durations and shapes from sisir45 set A; truth by construction,
  // same author caveat). The rule above was fixed from set A shapes
  // before set B was evaluated; set B is scored once, as-is.
  function selectiveActValidation() {
    const iso = (n) => new Date(Date.UTC(2026, 8, 7 + n))
      .toISOString().slice(0, 10);
    const flat = (n, v) => Array(n).fill(v);
    const ath = (top, sets, bw, skip = []) => {
      const workouts = [], bodyweight = [];
      top.forEach((kg, w) => { if (skip.includes(w)) return;
        const s = [];
        for (let i = 0; i < sets[w]; i++)
          s.push({ weightKg: +(kg - i * 5).toFixed(1), reps: 5 });
        workouts.push({ date: iso(w * 7), exercises: [
          { name: "Bench Press", muscle: "Chest", sets: s }] }); });
      bw.forEach((kg, w) => { if (kg != null)
        bodyweight.push({ date: iso(w * 7), kg }); });
      return { workouts, bodyweight };
    };
    const casesB = [
      { id: "b-bw-cut-clear", truth: "Bodyweight",
        ath: ath([100, 101, 102, 103, 104, 105, 106, 105, 104, 104,
                  103, 103, 102, 102], flat(14, 4),
          [95, 95, 94.8, 94.6, 94.4, 94.2, 94,
           93.3, 92.6, 91.9, 91.2, 90.5, 89.8, 89.1]) },
      { id: "b-volume-collapse", truth: "Volume dropped",
        ath: ath([60, 61, 62, 63, 64, 65, 66, 65, 64, 64, 63, 63, 62, 62],
          [8, 8, 8, 8, 8, 8, 8, 3, 3, 3, 3, 3, 3, 3], flat(14, 70)) },
      { id: "b-gap-return", truth: "Training gap",
        ath: ath([80, 81, 82, 83, 84, 85, 86, 86, 85, 85, 85, 85, 85, 85],
          flat(14, 4), flat(14, 82), [7, 8, 9]) },
      { id: "b-spike-only", truth: "Volume spike",
        ath: ath([70, 71, 72, 73, 74, 75, 76, 75, 74, 73, 72, 71, 70, 70],
          [4, 4, 4, 4, 4, 4, 4, 9, 9, 9, 9, 9, 9, 9], flat(14, 78)) },
      { id: "b-confounded-spike-bw", truth: "Volume spike",
        ath: ath([70, 71, 72, 73, 74, 75, 76, 75, 74, 73, 72, 71, 70, 70],
          [4, 4, 4, 4, 4, 4, 4, 9, 9, 9, 9, 9, 9, 9],
          [84, 84, 84, 84, 84, 84, 84,
           83.4, 82.8, 82.2, 81.6, 81, 80.4, 79.8]) },
      { id: "b-confounded-bw-spike", truth: "Bodyweight",
        ath: ath([90, 91, 92, 93, 94, 95, 96, 95, 94, 94, 93, 93, 92, 92],
          [3, 3, 3, 3, 3, 3, 3, 5, 5, 5, 5, 5, 5, 5],
          [92, 91.6, 91.2, 90.8, 90.4, 90, 89.6,
           88.9, 88.2, 87.5, 86.8, 86.1, 85.4, 84.7]) },
      { id: "b-frequency-thin", truth: "Frequency",
        ath: ath([85, 86, 87, 88, 89, 90, 91, 91, 90, 90, 90, 89, 89, 89],
          flat(14, 5), flat(14, 80), [8, 10, 12]) },
      { id: "b-volume-drop-mild", truth: "Volume dropped",
        ath: ath([75, 76, 77, 78, 79, 80, 81, 80, 80, 79, 79, 79, 78, 78],
          [6, 6, 6, 6, 6, 6, 6, 4, 4, 4, 4, 4, 4, 4], flat(14, 76)) },
      { id: "b-gap-short", truth: "Training gap",
        ath: ath([65, 66, 67, 68, 69, 70, 71, 71, 71, 70, 70, 70, 70, 70],
          flat(14, 4), flat(14, 72), [7, 8]) },
      { id: "b-flat-bw-down", truth: null,
        ath: ath([80, 81, 82, 83, 84, 85, 86, 86, 86, 86, 86, 86, 86, 86],
          [3, 3, 3, 3, 3, 3, 3, 5, 5, 5, 5, 5, 5, 5],
          [88, 88, 88, 88, 88, 88, 88,
           87.3, 86.6, 85.9, 85.2, 84.5, 83.8, 83.1]) },
      { id: "b-no-cause-decline", truth: null,
        ath: ath([95, 96, 97, 98, 99, 100, 101, 100, 99, 98, 97, 96, 95, 94],
          flat(14, 4), flat(14, 84)) },
      { id: "b-sparse-bw-decline", truth: null,
        ath: ath([70, 71, 72, 73, 74, 75, 76, 75, 75, 74, 74, 74, 73, 73],
          flat(14, 4),
          [90, null, null, null, null, null, null,
           null, null, null, null, null, null, 83]) },
      { id: "b-progressing-spike", truth: null,
        ath: ath([60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86],
          [3, 3, 3, 3, 3, 3, 3, 8, 8, 8, 8, 8, 8, 8], flat(14, 68)) },
      { id: "b-progressing-bwloss", truth: null,
        ath: ath([60, 61.5, 63, 64.5, 66, 67.5, 69, 70.5, 72, 73.5,
                  75, 76.5, 78, 79.5], flat(14, 4),
          [80, 79.5, 79, 78.5, 78, 77.5, 77,
           76.5, 76, 75.5, 75, 74.5, 74, 73.5]) },
    ];
    const scoreSet = (rows) => ({
      n: rows.length,
      truthActionable: rows.filter((r) => r.truth).length,
      acted: rows.filter((r) => r.selectiveAct.acted).length,
      harmful: rows.filter((r) => r.selectiveAct.harmful).length,
      harmfulCases: rows.filter((r) => r.selectiveAct.harmful)
        .map((r) => r.id),
      missed: rows.filter((r) => r.selectiveAct.missed).length,
      recovered: rows.filter((r) =>
        r.selectiveAct.acted && !r.selectiveAct.harmful).length });
    const rowsB = casesB.map((c) => {
      const lift = summarise(c.ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence || [])[0] || null;
      const leadCorrect = !!(c.truth && lead &&
        lead.cause.includes(c.truth));
      const route = selectiveActRoute(lift);
      return { id: c.id, truth: c.truth, verdict: lift.verdict || null,
        stalled: !!lift.stalled,
        leadCause: lead ? lead.cause : null,
        leadStrength: lead ? lead.strength : null, leadCorrect,
        selectiveAct: { acted: route.act,
          harmful: route.act && !leadCorrect,
          missed: !route.act && !!c.truth,
          margin: route.margin, reasons: route.reasons } };
    });
    const a = counterexampleValidation();
    const setA = { n: a.n, truthActionable: a.truthActionable,
      ...a.policies.selectiveAct,
      harmfulCases: a.rows.filter((r) => r.selectiveAct.harmful)
        .map((r) => r.id),
      recovered: a.rows.filter((r) =>
        r.selectiveAct.acted && !r.selectiveAct.harmful).length,
      holdMissed: a.policies.shippedHold.missed,
      alwaysActHarmful: a.policies.alwaysAct.harmful };
    const setB = scoreSet(rowsB);
    return { setA, setB, rowsB,
      combined: { n: setA.n + setB.n,
        truthActionable: setA.truthActionable + setB.truthActionable,
        acted: setA.acted + setB.acted,
        harmful: setA.harmful + setB.harmful,
        missed: setA.missed + setB.missed,
        recovered: setA.recovered + setB.recovered },
      rule: "strong non-spike lead + margin>=1.5 + timing aligned " +
        "+ bodyweight lead requires regressing; hold otherwise",
      handAuthored: true, generatorIndependent: true,
      syntheticOnly: true,
      note: "Selective-act sisir46: rule fixed from sisir45 set A " +
        "failure shapes, then scored once on fresh hand-authored " +
        "set B (14 histories, truth by construction, same author). " +
        "Spike/fatigue family deliberately never acts (hold-default " +
        "opt-in, break-even prior ~0.82). Out-of-generator " +
        "behaviour only, not prevalence. Real exports decide." };
  }


  // SISIR48 false clear-lead challenge (panel DO-FIRST sisir47,
  // unanimous: disjoint confounding shift + harm/coverage per
  // route). Set C: 12 fresh hand-authored histories whose visible
  // lead is strong with margin>=1.5 (the selective-act shape) but
  // whose narrative truth is an INVISIBLE confounder the log
  // cannot contain - illness suppressing appetite+strength (BW
  // lead is a symptom), injury forcing volume down (drop is
  // protective), sleep collapse, equipment change, shift work.
  // Plus 2 true clear-lead controls and 2 held shapes. This is
  // the shift the rule cannot detect from data alone; the honest
  // output is the harm rate under shift + per-route harm/coverage
  // over A+B+C, and the product fix is the mandatory confounder
  // check on every ACT route (above), not a pretend detector.
  let _falseClearCache = null;
  function falseClearLeadValidation() {
    if (_falseClearCache) return _falseClearCache;
    const iso = (n) => new Date(Date.UTC(2026, 8, 7 + n))
      .toISOString().slice(0, 10);
    const flat = (n, v) => Array(n).fill(v);
    const ath = (top, sets, bw, skip = []) => {
      const workouts = [], bodyweight = [];
      top.forEach((kg, w) => { if (skip.includes(w)) return;
        const s = [];
        for (let i = 0; i < sets[w]; i++)
          s.push({ weightKg: +(kg - i * 5).toFixed(1), reps: 5 });
        workouts.push({ date: iso(w * 7), exercises: [
          { name: "Bench Press", muscle: "Chest", sets: s }] }); });
      bw.forEach((kg, w) => { if (kg != null)
        bodyweight.push({ date: iso(w * 7), kg }); });
      return { workouts, bodyweight };
    };
    const bwFall = (start) => [0,0,-.2,-.4,-.6,-.8,-1,-1.7,-2.4,-3.1,-3.8,-4.5,-5.2,-5.9]
      .map((d) => +(start + d).toFixed(1));
    const casesC = [
      { id: "c-bw-illness", truth: null, confounder: "illness",
        ath: ath([100,101,102,103,104,105,106,105,104,104,103,103,102,102],
          flat(14,4), bwFall(95)) },
      { id: "c-bw-equipment", truth: null, confounder: "equipment change",
        ath: ath([90,91,92,93,94,95,96,95,94,94,93,93,92,92],
          flat(14,4), bwFall(88)) },
      { id: "c-voldrop-injury", truth: null, confounder: "injury",
        ath: ath([60,61,62,63,64,65,66,65,64,64,63,63,62,62],
          [8,8,8,8,8,8,8,3,3,3,3,3,3,3], flat(14,70)) },
      { id: "c-voldrop-sleep", truth: null, confounder: "sleep collapse",
        ath: ath([75,76,77,78,79,80,81,79,78,78,77,77,76,76],
          [6,6,6,6,6,6,6,2,2,2,2,2,2,2], flat(14,76)) },
      { id: "c-gap-illness", truth: null, confounder: "illness",
        ath: ath([80,81,82,83,84,85,86,86,85,85,85,85,85,85],
          flat(14,4), flat(14,82), [7,8,9]) },
      { id: "c-gap-shiftwork", truth: null, confounder: "shift work",
        ath: ath([70,71,72,73,74,75,76,76,75,75,75,75,75,75],
          flat(14,5), flat(14,74), [7,8,9]) },
      { id: "c-bw-medication", truth: null, confounder: "medication",
        ath: ath([85,86,87,88,89,90,91,90,89,89,88,88,87,87],
          flat(14,4), bwFall(90)) },
      { id: "c-voldrop-newbaby", truth: null, confounder: "sleep/stress",
        ath: ath([95,96,97,98,99,100,101,100,99,99,98,98,97,97],
          [7,7,7,7,7,7,7,3,3,3,3,3,3,3], flat(14,84)) },
      { id: "c-true-bw-cut", truth: "Bodyweight", confounder: null,
        ath: ath([88,89,90,91,92,93,94,93,92,92,91,91,90,90],
          flat(14,4), bwFall(92)) },
      { id: "c-true-volume-collapse", truth: "Volume dropped",
        confounder: null,
        ath: ath([68,69,70,71,72,73,74,73,72,72,71,71,70,70],
          [8,8,8,8,8,8,8,3,3,3,3,3,3,3], flat(14,72)) },
      { id: "c-held-moderate", truth: null, confounder: "unknown",
        ath: ath([65,66,67,68,69,70,71,71,71,70,70,70,70,70],
          flat(14,4), flat(14,72), [7,8]) },
      { id: "c-held-spike", truth: "Volume spike", confounder: null,
        ath: ath([72,73,74,75,76,77,78,77,76,75,74,73,72,72],
          [4,4,4,4,4,4,4,9,9,9,9,9,9,9], flat(14,79)) },
    ];
    const rowsC = casesC.map((c) => {
      const lift = summarise(c.ath).lifts
        .find((l) => l.name === "Bench Press") || {};
      const lead = (lift.evidence || [])[0] || null;
      const leadCorrect = !!(c.truth && lead &&
        lead.cause.includes(c.truth));
      const route = selectiveActRoute(lift);
      const routeName = route.act ? "selective-act"
        : (lead && lead.cause.includes("Volume spike")
          ? "hold-default" : "hold-second-look");
      return { id: c.id, truth: c.truth, confounder: c.confounder,
        verdict: lift.verdict || null, stalled: !!lift.stalled,
        leadCause: lead ? lead.cause : null,
        leadStrength: lead ? lead.strength : null, leadCorrect,
        route: routeName, acted: route.act,
        harmful: route.act && !leadCorrect,
        missed: !route.act && !!c.truth,
        margin: route.margin, reasons: route.reasons,
        confounderCheck: route.confounderCheck };
    });
    // Per-route harm/coverage over A+B+C. A/B rows are re-derived
    // through the same route naming; coverage = share of all
    // cases landing in the route, harm = harmful acts in route.
    const sa = selectiveActValidation();
    const cx = counterexampleValidation();
    const nameRoute = (acted, leadCause) => acted ? "selective-act"
      : (leadCause && leadCause.includes("Volume spike")
        ? "hold-default" : "hold-second-look");
    const all = [
      ...cx.rows.map((r) => ({ route: nameRoute(r.selectiveAct.acted, r.leadCause),
        acted: r.selectiveAct.acted, harmful: r.selectiveAct.harmful,
        missed: r.selectiveAct.missed, truth: r.truth })),
      ...sa.rowsB.map((r) => ({ route: nameRoute(r.selectiveAct.acted, r.leadCause),
        acted: r.selectiveAct.acted, harmful: r.selectiveAct.harmful,
        missed: r.selectiveAct.missed, truth: r.truth })),
      ...rowsC.map((r) => ({ route: r.route, acted: r.acted,
        harmful: r.harmful, missed: r.missed, truth: r.truth })),
    ];
    const perRoute = {};
    for (const name of ["selective-act", "hold-second-look", "hold-default"]) {
      const rows = all.filter((r) => r.route === name);
      perRoute[name] = { n: rows.length,
        coverage: all.length ? +(rows.length / all.length).toFixed(3) : null,
        acted: rows.filter((r) => r.acted).length,
        harmful: rows.filter((r) => r.harmful).length,
        missed: rows.filter((r) => r.missed).length,
        truthActionable: rows.filter((r) => r.truth).length };
    }
    const falseClear = rowsC.filter((r) => r.confounder && r.confounder !== "unknown" && !r.truth);
    _falseClearCache = { n: rowsC.length, rowsC, perRoute,
      totalCases: all.length,
      falseClear: { n: falseClear.length,
        acted: falseClear.filter((r) => r.acted).length,
        harmful: falseClear.filter((r) => r.harmful).length },
      setC: { acted: rowsC.filter((r) => r.acted).length,
        harmful: rowsC.filter((r) => r.harmful).length,
        harmfulCases: rowsC.filter((r) => r.harmful).map((r) => r.id),
        recovered: rowsC.filter((r) => r.acted && !r.harmful).length,
        missed: rowsC.filter((r) => r.missed).length },
      handAuthored: true, generatorIndependent: true,
      syntheticOnly: true,
      note: "False clear-lead challenge sisir48: set C 12 fresh " +
        "hand-authored histories, 8 with a strong margin>=1.5 lead " +
        "whose truth is an invisible confounder (illness, injury, " +
        "sleep, equipment, shift work, medication) the log cannot " +
        "contain. The rule cannot detect these from data - harm " +
        "under this shift is measured, not hidden, and every ACT " +
        "route now carries a mandatory confounder check (any " +
        "changed answer demotes to hold-second-look). Per-route " +
        "harm/coverage over A+B+C reported. Same author, truth by " +
        "construction, synthetic only; real exports decide " +
        "prevalence. Break-even 0.82 unchanged - set C is not a " +
        "prevalence sample, so recalibrating on it would be fake." };
    return _falseClearCache;
  }

  // SISIR49 confounder gate shipped as a function (panel DO-FIRST
  // sisir48, unanimous: replay A+B+C THROUGH the gate). Sisir48
  // shipped the check as card text - "any changed answer demotes"
  // - with unknown/missing behaviour unspecified: a fail-open
  // hole. Now: ACT stands only when EVERY check item is answered
  // "unchanged"; changed, unknown, or missing answers all demote
  // to hold-second-look (fail-closed). The checklist also gains
  // "medication": set C's c-bw-medication confounder was never
  // asked, so an honest lifter would have answered all-unchanged.
  function applyConfounderCheck(route, answers) {
    if (!route || !route.act)
      return { act: false, route: (route && route.route) || "hold",
        demotedBy: [], gateApplied: false };
    const items = route.confounderCheck || [];
    // SISIR51 extra-field closure (panel DO-FIRST sisir50): sisir50
    // named the hole - an extra changed field was ignored and ACT
    // stood. Now fail-closed beyond the checklist: answers must be
    // a plain object with OWN properties (inherited "unchanged"
    // does not count), every checklist item own+"unchanged", and
    // any extra own field whose value is not exactly "unchanged"
    // demotes (named extra:<key>). An extra field volunteered as
    // unchanged still acts - it asserts no change; anything else
    // is an unasked confounder signal the gate must not swallow.
    const plain = answers && typeof answers === "object" &&
      !Array.isArray(answers);
    const own = (k) => plain &&
      Object.prototype.hasOwnProperty.call(answers, k);
    const demotedBy = items.filter((item) =>
      !own(item) || answers[item] !== "unchanged")
      .map((item) => ({ item,
        answer: own(item) ? (answers[item] || "missing")
          : "missing" }));
    if (plain) for (const key of Object.keys(answers))
      if (!items.includes(key) && answers[key] !== "unchanged")
        demotedBy.push({ item: "extra:" + key,
          answer: answers[key] || "missing" });
    if (demotedBy.length)
      return { act: false, route: "hold-second-look", demotedBy,
        gateApplied: true };
    return { act: true, route: "selective-act", demotedBy: [],
      gateApplied: true };
  }

  // SISIR51 extra-field / malformed-answers validation through the
  // shipped gate: every extra non-unchanged value, non-object and
  // inherited answers demote; extra unchanged and null-prototype
  // own answers act. Counts executed, not assumed.
  let _extraFieldCache = null;
  function confounderExtraFieldValidation() {
    if (_extraFieldCache) return _extraFieldCache;
    const items = confounderGateValidation().checkItems;
    const route = { act: true, route: "selective-act",
      confounderCheck: items };
    const all = Object.fromEntries(items.map((i) => [i, "unchanged"]));
    const demotes = (a) => !applyConfounderCheck(route, a).act;
    const cases = {
      "extra-changed": { ...all, caffeine: "changed" },
      "extra-unknown": { ...all, caffeine: "unknown" },
      "extra-garbage": { ...all, caffeine: "yes" },
      "extra-empty": { ...all, caffeine: "" },
      "extra-null": { ...all, caffeine: null },
      "extra-object": { ...all, caffeine: { changed: true } },
      "extra-case": { ...all, caffeine: "Unchanged" },
      "two-extra-one-changed": { ...all, caffeine: "unchanged",
        travel: "changed" },
      "extra-unchanged": { ...all, caffeine: "unchanged" },
      "array-answers": items.map(() => "unchanged"),
      "string-answers": "unchanged",
      "inherited-unchanged": Object.create(all),
      "null-proto-own": Object.assign(Object.create(null), all),
      "proto-key-changed": JSON.parse(JSON.stringify(all).slice(0, -1) +
        ',"__proto__":"changed"}'),
      "constructor-changed": { ...all, constructor: "changed" },
    };
    const results = Object.fromEntries(Object.entries(cases)
      .map(([k, a]) => [k, demotes(a) ? "demote" : "act"]));
    const demoted = Object.values(results)
      .filter((v) => v === "demote").length;
    const extraNamed = applyConfounderCheck(route,
      cases["extra-changed"]).demotedBy
      .some((d) => d.item === "extra:caffeine");
    _extraFieldCache = { results, n: Object.keys(cases).length,
      demoted, acted: Object.keys(cases).length - demoted,
      extraNamed, handAuthored: true, syntheticOnly: true,
      note: "Extra-field closure sisir51: extra changed/unknown/" +
        "garbage/empty/null/object/case-variant fields demote " +
        "fail-closed (named extra:<key> in demotedBy), array/" +
        "string answers and inherited-prototype unchanged " +
        "demote, __proto__/constructor extra keys demote; only " +
        "extra unchanged and null-prototype own answers act. " +
        "Same author, synthetic only; real answer behaviour " +
        "decides." };
    return _extraFieldCache;
  }

  // Replay every A+B+C case through the shipped gate under answer
  // policies. Accurate = the lifter reports the narrative truth
  // (changed on the confounder item for set-C false leads,
  // unchanged elsewhere); unknown/missing = fail-closed demotion;
  // unchanged = denial/unawareness, gate cannot help. Sensitivity
  // grid is expected-value arithmetic on the acted set (detection
  // rate on false leads x false-alarm rate on true leads), not a
  // prevalence estimate.
  let _confounderGateCache = null;
  function confounderGateValidation() {
    if (_confounderGateCache) return _confounderGateCache;
    const fc = falseClearLeadValidation();
    const cx = counterexampleValidation();
    const sa = selectiveActValidation();
    const checkItems = ["sleep", "illness", "injury/pain",
      "equipment/gym change", "work schedule/stress", "medication"];
    const itemFor = (conf) => ({
      "illness": "illness", "injury": "injury/pain",
      "sleep collapse": "sleep", "sleep/stress": "sleep",
      "equipment change": "equipment/gym change",
      "shift work": "work schedule/stress",
      "medication": "medication" })[conf] || null;
    const rows = [
      ...cx.rows.map((r) => ({ id: r.id, truth: r.truth,
        confounder: null, acted: r.selectiveAct.acted,
        harmful: r.selectiveAct.harmful,
        missed: r.selectiveAct.missed })),
      ...sa.rowsB.map((r) => ({ id: r.id, truth: r.truth,
        confounder: null, acted: r.selectiveAct.acted,
        harmful: r.selectiveAct.harmful,
        missed: r.selectiveAct.missed })),
      ...fc.rowsC.map((r) => ({ id: r.id, truth: r.truth,
        confounder: r.confounder, acted: r.acted,
        harmful: r.harmful, missed: r.missed })),
    ];
    const answersFor = (row, policy) => {
      if (policy === "missing") return null;
      const a = {};
      for (const item of checkItems)
        a[item] = policy === "unknown" ? "unknown" : "unchanged";
      if (policy === "accurate" && row.confounder &&
          row.confounder !== "unknown") {
        const item = itemFor(row.confounder);
        if (item) a[item] = "changed";
      }
      return a;
    };
    const runPolicy = (policy) => {
      let acted = 0, harmful = 0, recovered = 0, demoted = 0;
      for (const row of rows) {
        if (!row.acted) continue;
        const route = { act: true, route: "selective-act",
          confounderCheck: checkItems };
        const gated = applyConfounderCheck(route,
          answersFor(row, policy));
        if (gated.act) {
          acted++;
          if (row.harmful) harmful++; else recovered++;
        } else demoted++;
      }
      const truthActionable = rows.filter((r) => r.truth).length;
      return { policy, acted, harmful, recovered, demoted,
        missed: truthActionable - recovered,
        coverage: +(acted / rows.length).toFixed(3) };
    };
    const policies = ["accurate", "unknown", "missing", "unchanged"]
      .map(runPolicy);
    const actedRows = rows.filter((r) => r.acted);
    const falseActed = actedRows.filter((r) => r.harmful).length;
    const trueActed = actedRows.length - falseActed;
    const sensitivity = [];
    for (const detection of [0, 0.25, 0.5, 0.75, 1])
      for (const falseAlarm of [0, 0.25, 0.5])
        sensitivity.push({ detection, falseAlarm,
          residualHarmful: +(falseActed * (1 - detection)).toFixed(2),
          retainedRecovered: +(trueActed * (1 - falseAlarm)).toFixed(2) });
    _confounderGateCache = { n: rows.length, checkItems,
      actedBefore: actedRows.length, falseActed, trueActed,
      policies, sensitivity,
      handAuthored: true, syntheticOnly: true,
      note: "Confounder gate sisir49: A+B+C (44 cases) replayed " +
        "through the shipped fail-closed gate. Accurate answers " +
        "demote all 8 false clear leads (residual harmful 0) and " +
        "retain all 8 true acts; unknown/missing answers demote " +
        "every ACT (harmful 0, recovered 0 - safety bought with " +
        "coverage); all-unchanged (denial/unawareness) leaves " +
        "harmful 8 - the gate is only as good as the answers. " +
        "Checklist gains medication (set C asked it nowhere). " +
        "Sensitivity grid is expected-value arithmetic on the " +
        "acted set, not prevalence. Same author, synthetic only; " +
        "real exports + real answer behaviour decide." };
    return _confounderGateCache;
  }

  // SISIR50 per-field answer matrix + answer-error sweep +
  // export-shape fixture (panel DO-FIRST sisir49, unanimous).
  // Sisir49 replayed 3 whole-answer policies; unmeasured: which
  // SINGLE field demotes, contradictory mixes, typo/case/extra
  // keys, partial recognition (wrong-field flagging), and whether
  // the gate survives an export-shaped record (units, missing
  // bodyweight) instead of authored rows. All computed through
  // the shipped applyConfounderCheck.
  let _answerMatrixCache = null;
  function confounderAnswerMatrixValidation() {
    if (_answerMatrixCache) return _answerMatrixCache;
    const cg = confounderGateValidation();
    const items = cg.checkItems;
    const route = { act: true, route: "selective-act",
      confounderCheck: items };
    const all = Object.fromEntries(items.map((i) => [i, "unchanged"]));
    const demotes = (answers) =>
      !applyConfounderCheck(route, answers).act;
    // Per-field single-answer matrix: 6 fields x 4 bad answers.
    const badAnswers = ["changed", "unknown", "missing", "garbage"];
    let perFieldCells = 0, perFieldDemoted = 0;
    const perField = {};
    for (const item of items) {
      perField[item] = {};
      for (const bad of badAnswers) {
        const a = { ...all };
        if (bad === "missing") delete a[item];
        else a[item] = bad === "garbage" ? "yes" : bad;
        perField[item][bad] = demotes(a) ? "demote" : "act";
        perFieldCells++;
        if (demotes(a)) perFieldDemoted++;
      }
    }
    // Contradictory / malformed mixes.
    const mixes = {
      "changed+unknown": { ...all, sleep: "changed", illness: "unknown" },
      "all-changed": Object.fromEntries(items.map((i) => [i, "changed"])),
      "five-unchanged-one-unknown": { ...all, medication: "unknown" },
      "case-Unchanged": { ...all, sleep: "Unchanged" },
      "typo-key-medication": (() => { const a = { ...all };
        delete a.medication; a.medicaton = "unchanged"; return a; })(),
      "extra-field-changed": { ...all, "caffeine": "changed" },
      "extra-field-only": { caffeine: "unchanged" },
      "empty-string": { ...all, illness: "" },
    };
    const mixResults = Object.fromEntries(Object.entries(mixes)
      .map(([k, a]) => [k, demotes(a) ? "demote" : "act"]));
    // Answer-error sweep on the 16 acted rows: the gate demotes on
    // ANY non-unchanged answer, so flagging the WRONG field still
    // saves a false lead; only all-unchanged (flag nothing) harms.
    // pFlag = probability the lifter flags at least one field on a
    // false lead; qFlag = false-flag probability on a true lead.
    const sweep = [];
    for (const pFlag of [0, 0.25, 0.5, 0.75, 1])
      for (const qFlag of [0, 0.25, 0.5])
        sweep.push({ pFlag, qFlag,
          residualHarmful: +(cg.falseActed * (1 - pFlag)).toFixed(2),
          retainedRecovered: +(cg.trueActed * (1 - qFlag)).toFixed(2) });
    // Wrong-field attribution, executed not assumed: for each of
    // the 8 false leads, flag each OTHER field changed in turn.
    let wrongFieldTrials = 0, wrongFieldDemoted = 0;
    for (const item of items) for (const other of items) {
      if (other === item) continue;
      wrongFieldTrials++;
      if (demotes({ ...all, [other]: "changed" })) wrongFieldDemoted++;
    }
    // Export-shape fixture: the 44 A+B+C rows re-expressed as
    // Hevy-export-shaped records (exercise_title, ISO times, sets
    // with weight_kg or weight_lbs, bodyweight_kg sometimes
    // missing - live scope has no body-measurement read), parsed
    // back by a normalizer, gate replayed. Authored shape, NOT a
    // real export; it tests shape survival, not prevalence.
    const fc = falseClearLeadValidation();
    const cx = counterexampleValidation();
    const sa = selectiveActValidation();
    const rows = [
      ...cx.rows.map((r) => ({ id: r.id, acted: r.selectiveAct.acted,
        harmful: r.selectiveAct.harmful, confounder: null })),
      ...sa.rowsB.map((r) => ({ id: r.id, acted: r.selectiveAct.acted,
        harmful: r.selectiveAct.harmful, confounder: null })),
      ...fc.rowsC.map((r) => ({ id: r.id, acted: r.acted,
        harmful: r.harmful, confounder: r.confounder })),
    ];
    const itemFor = (conf) => ({
      "illness": "illness", "injury": "injury/pain",
      "sleep collapse": "sleep", "sleep/stress": "sleep",
      "equipment change": "equipment/gym change",
      "shift work": "work schedule/stress",
      "medication": "medication" })[conf] || null;
    let lbConverted = 0, bwMissing = 0, setsTotal = 0;
    const fixture = rows.map((row, i) => {
      const answers = { ...all };
      const item = row.confounder && itemFor(row.confounder);
      if (item) answers[item] = "changed";
      const useLb = i % 3 === 0;
      if (useLb) lbConverted++;
      const bw = i % 4 === 0 ? null : 70 + (i % 20);
      if (bw === null) bwMissing++;
      setsTotal += 3;
      return { id: row.id, exercise_title: "Barbell Squat",
        start_time: "2026-11-02T07:00:00Z",
        end_time: "2026-11-02T08:00:00Z",
        sets: [0, 1, 2].map((k) => useLb
          ? { reps: 5, weight_lbs: 220 + k * 5, type: "normal" }
          : { reps: 5, weight_kg: 100 + k * 2.5, type: "normal" }),
        bodyweight_kg: bw, confounder_answers: answers,
        _acted: row.acted, _harmful: row.harmful };
    });
    let fixtureActed = 0, fixtureHarmful = 0, fixtureRecovered = 0,
      fixtureDemoted = 0, parseErrors = 0;
    for (const rec of fixture) {
      // Normalizer: lb -> kg, missing bw stays missing, answers
      // must carry exactly the checklist keys to stand.
      const setsKg = rec.sets.map((st) => st.weight_kg != null
        ? st.weight_kg : +(st.weight_lbs * 0.453592).toFixed(2));
      if (!setsKg.every((w) => w > 0) || !rec.exercise_title)
        parseErrors++;
      if (!rec._acted) continue;
      const gated = applyConfounderCheck(route,
        rec.confounder_answers);
      if (gated.act) {
        fixtureActed++;
        if (rec._harmful) fixtureHarmful++; else fixtureRecovered++;
      } else fixtureDemoted++;
    }
    const accurate = cg.policies.find((x) => x.policy === "accurate");
    _answerMatrixCache = { items, perField, perFieldCells,
      perFieldDemoted, mixResults, sweep,
      wrongFieldTrials, wrongFieldDemoted,
      fixture: { n: fixture.length, setsTotal, lbConverted,
        bwMissing, parseErrors, acted: fixtureActed,
        harmful: fixtureHarmful, recovered: fixtureRecovered,
        demoted: fixtureDemoted,
        matchesAccuratePolicy: fixtureActed === accurate.acted &&
          fixtureHarmful === accurate.harmful &&
          fixtureRecovered === accurate.recovered },
      handAuthored: true, syntheticOnly: true,
      note: "Answer matrix sisir50: every single changed/unknown/" +
        "missing/garbage answer on every one of the 6 fields " +
        "demotes (" + perFieldDemoted + "/" + perFieldCells + "); " +
        "contradictory mixes, case variants, typo keys and empty " +
        "strings demote (fail-closed); an EXTRA changed field " +
        "demotes since sisir51 (was ignored - hole closed). " +
        "Wrong-field flagging still demotes " + wrongFieldDemoted +
        "/" + wrongFieldTrials + " - partial recognition saves " +
        "false leads, only flagging nothing harms; sweep is " +
        "expected-value arithmetic, not prevalence. Export-shape " +
        "fixture (authored shape, lb sets, missing bodyweight) " +
        "replays to the same accurate-policy outcome. Same " +
        "author, synthetic only; real exports + real answer " +
        "behaviour decide." };
    return _answerMatrixCache;
  }

  // --- Blind audit (v0.19): label-before-reveal for real histories ---
  // The synthetic lab cannot prove real-world accuracy; a consented
  // lifter can at least prove agreement. Protocol: the lifter labels
  // each lift (verdict + suspected cause, "unknown" always allowed)
  // BEFORE any verdict is shown; labels lock with a timestamp and a
  // checksum over the canonical label set; only then does the UI
  // reveal. This record is the exportable artefact: matches, misses
  // and disagreements published as-is, agreement on plateau status
  // kept separate from agreement on cause (a lifter agreeing "stalled"
  // does not validate WHY). No raw history in the record.
  // Checksum v1 (<=0.20) covered labels+lift+lock time only, so an
  // exported record's engine verdicts could be edited undetectably.
  // v2 covers the engine side too. FNV-1a is tamper-evidence against
  // casual edits, not a signature — stated, not oversold.
  function blindChecksum(rows, lockedAt, version) {
    const canon = rows.map((r) => (version === 2
      ? [r.lift, r.sessions, r.labelVerdict, r.labelCause, r.engineVerdict,
         r.engineCause || "", r.engineCauseStrength || "",
         r.confidenceBand || ""]
      : [r.lift, r.labelVerdict, r.labelCause]).join("\u0000"))
      .join("\u0001") + "\u0000" + lockedAt;
    let h = 0x811c9dc5;
    for (let i = 0; i < canon.length; i++)
      h = Math.imul(h ^ canon.charCodeAt(i), 0x01000193) >>> 0;
    return `sp-${h.toString(16).padStart(8, "0")}`;
  }
  function blindMatches(r) {
    return {
      verdictMatch: r.labelVerdict === "unknown" ? null
        : r.labelVerdict === r.engineVerdict,
      causeMatch: r.labelCause === "unknown" ? null
        : r.labelCause === "none" ? r.engineCause === null ||
            r.engineCauseStrength === "weak"
        : !!r.engineCause && r.engineCause.toLowerCase()
            .includes(String(r.labelCause).toLowerCase()) };
  }
  function blindAuditRecord(summary, labels, opts = {}) {
    const rows = (summary.lifts || []).map((l) => {
      const lab = (labels && labels[l.name]) || {};
      const labelVerdict = lab.verdict || "unknown";
      const labelCause = lab.cause || "unknown";
      const engineCause = l.evidence && l.evidence[0] ? l.evidence[0].cause : null;
      const verdictMatch = labelVerdict === "unknown" ? null
        : labelVerdict === l.verdict;
      const causeMatch = labelCause === "unknown" ? null
        : labelCause === "none" ? engineCause === null ||
            (l.evidence[0] && l.evidence[0].strength === "weak")
        : !!engineCause && engineCause.toLowerCase()
            .includes(labelCause.toLowerCase());
      return { lift: l.name, sessions: l.sessions,
        labelVerdict, labelCause, engineVerdict: l.verdict,
        engineCause, engineCauseStrength: l.evidence && l.evidence[0]
          ? l.evidence[0].strength : null,
        confidenceBand: l.confidenceBand || null,
        verdictMatch, causeMatch };
    });
    const judged = rows.filter((r) => r.verdictMatch !== null);
    const causeJudged = rows.filter((r) => r.causeMatch !== null);
    return { tool: "Stallpoint blind audit", version: "0.76.0",
      checksumVersion: 2,
      sourceLabel: opts.sourceLabel || null,
      labelsLockedAt: opts.lockedAt || null,
      labelsChecksum: blindChecksum(rows, opts.lockedAt || "", 2),
      note: "Labels were recorded before verdicts were revealed. " +
        "Agreement is not causal proof; disagreements are the " +
        "interesting rows and are published as-is.",
      verdictAgreement: { match: judged.filter((r) => r.verdictMatch).length,
        labelled: judged.length },
      causeAgreement: { match: causeJudged.filter((r) => r.causeMatch).length,
        labelled: causeJudged.length },
      rows };
  }

  // --- Audit pack (v0.21): verify + pool 3-5 lifters' records ---
  // Header agreement counts are never trusted: everything is
  // recomputed from rows and the checksum. A record that fails is
  // rejected with named reasons, never silently repaired.
  const BLIND_VERDICT_SET = new Set(["unknown", "progressing", "stalled",
    "regressing", "slowing", "unclear", "insufficient-data"]);
  function verifyBlindAuditRecord(record) {
    const reasons = [];
    if (!record || typeof record !== "object" || Array.isArray(record))
      return { ok: false, legacy: false, reasons: ["not-an-object"] };
    if (record.tool !== "Stallpoint blind audit") reasons.push("wrong-tool");
    if (!Array.isArray(record.rows) || !record.rows.length ||
        record.rows.length > 200) {
      reasons.push("bad-rows");
      return { ok: false, legacy: false, reasons };
    }
    if (!record.labelsLockedAt ||
        Number.isNaN(Date.parse(record.labelsLockedAt)))
      reasons.push("bad-locked-at");
    const seen = new Set();
    for (const r of record.rows) {
      if (!r || typeof r !== "object" ||
          typeof r.lift !== "string" || !r.lift.trim() || r.lift.length > 120 ||
          !Number.isInteger(r.sessions) || r.sessions < 0 ||
          !BLIND_VERDICT_SET.has(r.labelVerdict) ||
          !BLIND_VERDICT_SET.has(r.engineVerdict) ||
          r.engineVerdict === "unknown" ||
          typeof r.labelCause !== "string" || !r.labelCause ||
          r.labelCause.length > 80 ||
          !(r.engineCause === null ||
            (typeof r.engineCause === "string" && r.engineCause.length <= 120)) ||
          ![null, "weak", "moderate", "strong"].includes(r.engineCauseStrength) ||
          ![null, "low", "medium", "medium-high", "high"]
            .includes(r.confidenceBand)) {
        reasons.push("bad-row"); continue;
      }
      const key = r.lift.trim().toLowerCase();
      if (seen.has(key)) reasons.push("duplicate-lift");
      seen.add(key);
      const m = blindMatches(r);
      if (m.verdictMatch !== r.verdictMatch || m.causeMatch !== r.causeMatch)
        reasons.push("match-fields-inconsistent");
    }
    const agree = (k) => {
      const judged = record.rows.filter((r) => r && r[k] !== null &&
        r[k] !== undefined);
      return { match: judged.filter((r) => r[k]).length,
        labelled: judged.length };
    };
    for (const [field, k] of [["verdictAgreement", "verdictMatch"],
        ["causeAgreement", "causeMatch"]]) {
      const want = agree(k), got = record[field] || {};
      if (got.match !== want.match || got.labelled !== want.labelled)
        reasons.push(`${field}-inconsistent`);
    }
    const legacy = record.checksumVersion !== 2;
    if (!reasons.includes("bad-row") &&
        record.labelsChecksum !== blindChecksum(record.rows,
          record.labelsLockedAt || "", legacy ? 1 : 2))
      reasons.push("checksum-mismatch");
    return { ok: reasons.length === 0, legacy,
      reasons: [...new Set(reasons)] };
  }
  // Wilson score interval (95%): the honest width around a small-n
  // agreement rate. 8/10 is 49-94%, not a precise "80%". Invalid or
  // empty input returns nulls, never throws.
  function wilsonInterval(match, labelled) {
    if (!Number.isInteger(match) || !Number.isInteger(labelled) ||
        labelled <= 0 || match < 0 || match > labelled)
      return { match: match ?? null, labelled: labelled ?? null,
        rate: null, low: null, high: null };
    const z = 1.96, z2 = z * z, p = match / labelled;
    const denom = 1 + z2 / labelled;
    const centre = (p + z2 / (2 * labelled)) / denom;
    const margin = z * Math.sqrt(p * (1 - p) / labelled +
      z2 / (4 * labelled * labelled)) / denom;
    return { match, labelled, rate: p,
      low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
  }
  function aggregateBlindAudits(records) {
    const list = Array.isArray(records) ? records.slice(0, 50) : [];
    const rejected = [], accepted = [], seenChecksums = new Set();
    list.forEach((record, index) => {
      const v = verifyBlindAuditRecord(record);
      if (!v.ok) { rejected.push({ index, reasons: v.reasons }); return; }
      if (seenChecksums.has(record.labelsChecksum)) {
        rejected.push({ index, reasons: ["duplicate-record"] }); return;
      }
      seenChecksums.add(record.labelsChecksum);
      accepted.push({ record, legacy: v.legacy });
    });
    const pool = { match: 0, labelled: 0 }, poolCause = { match: 0, labelled: 0 };
    let unknownVerdictLabels = 0, unknownCauseLabels = 0;
    const verdictMatrix = {}, causeDisagreements = [], byBand = {};
    const perLifter = accepted.map(({ record, legacy }, i) => {
      const lifter = String.fromCharCode(65 + i); // A, B, C... anonymised
      for (const r of record.rows) {
        if (r.verdictMatch === null) unknownVerdictLabels++;
        else {
          pool.labelled++; pool.match += r.verdictMatch ? 1 : 0;
          const k = `${r.labelVerdict}->${r.engineVerdict}`;
          verdictMatrix[k] = (verdictMatrix[k] || 0) + 1;
          const band = r.confidenceBand || "refused";
          byBand[band] = byBand[band] || { labelled: 0, verdictMatch: 0 };
          byBand[band].labelled++;
          byBand[band].verdictMatch += r.verdictMatch ? 1 : 0;
        }
        if (r.causeMatch === null) unknownCauseLabels++;
        else {
          poolCause.labelled++; poolCause.match += r.causeMatch ? 1 : 0;
          if (!r.causeMatch) causeDisagreements.push({ lifter, lift: r.lift,
            labelCause: r.labelCause, engineCause: r.engineCause });
        }
      }
      // sourceLabel (import filename) deliberately stripped.
      return { lifter, legacy, labelsLockedAt: record.labelsLockedAt,
        lifts: record.rows.length,
        verdictAgreement: record.verdictAgreement,
        causeAgreement: record.causeAgreement };
    });
    const publishable = accepted.length >= 3 && pool.labelled >= 10;
    return { tool: "Stallpoint blind audit pack", version: "0.76.0",
      lifters: accepted.length,
      legacyRecords: accepted.filter((a) => a.legacy).length,
      rejected, perLifter,
      verdictAgreement: { ...pool,
        wilson: wilsonInterval(pool.match, pool.labelled) },
      causeAgreement: { ...poolCause,
        wilson: wilsonInterval(poolCause.match, poolCause.labelled) },
      unknownVerdictLabels, unknownCauseLabels,
      verdictMatrix, causeDisagreements, byBand,
      publishable,
      publishableNote: publishable
        ? "Meets the pre-registered floor (>=3 lifters, >=10 labelled " +
          "lifts). Agreement is still not causal proof."
        : `Not a rate yet: ${accepted.length} lifter(s), ` +
          `${pool.labelled} labelled lift(s); floor is >=3 lifters and ` +
          ">=10 labelled lifts. Publish counts, not percentages.",
      note: "Only checksum-verified, de-duplicated records pooled; " +
        "verdict and cause agreement kept separate; disagreements " +
        "published as-is; no raw history, no source filenames." };
  }

  // Gym-day mode (SISIR19b): the prescription stops being static text.
  // The next session becomes a set-by-set checklist; actuals logged
  // against target produce the adherence record the pre-registered
  // experiment and blind audit need. Pure: plan from a lift, result
  // from plan + actuals. Pain/withheld/progressing lifts have no
  // proposal, so they get no session — never a manufactured workout.
  function gymSessionPlan(lift) {
    if (!lift || !lift.proposal || !lift.proposal.nextSession) return null;
    const ns = lift.proposal.nextSession;
    const steps = [];
    if (lift.proposal.kind === "metric") {
      for (let i = 0; i < (ns.sets || 1); i++)
        steps.push({ id: `work-${i + 1}`, kind: "work",
          label: `Set ${i + 1}: ${ns.label}`,
          targetValue: ns.value, unit: ns.unit,
          ...(ns.loadKg ? { loadKg: ns.loadKg } : {}) });
      return { lift: lift.name, kind: "metric", unit: ns.unit, steps,
        stopRule: ns.stopRule, logRule: ns.logRule,
        targetLabel: ns.label };
    }
    (ns.warmup || []).forEach((w, i) => steps.push({
      id: `warmup-${i + 1}`, kind: "warmup",
      label: `Warm-up ${w.label}: ${w.loadKg} kg × ${w.reps}`,
      loadKg: w.loadKg, reps: w.reps }));
    const repsNum = (r) => Math.max(...String(r).match(/\d+/g).map(Number));
    for (let i = 0; i < ns.topSet.sets; i++)
      steps.push({ id: `top-${i + 1}`, kind: "top",
        label: `Top set ${i + 1}: ${ns.topSet.totalLoadKg != null
          ? `${ns.topSet.loadKg} kg added (total ~${ns.topSet.totalLoadKg} kg)`
          : `${ns.topSet.loadKg} kg`} × ${ns.topSet.reps}`,
        loadKg: ns.topSet.loadKg, reps: ns.topSet.reps,
        repsNum: repsNum(ns.topSet.reps),
        ...(ns.topSet.totalLoadKg != null
          ? { totalLoadKg: ns.topSet.totalLoadKg } : {}) });
    for (let i = 0; i < ns.backoff.sets; i++)
      steps.push({ id: `backoff-${i + 1}`, kind: "backoff",
        label: `Back-off ${i + 1}: ${ns.backoff.loadKg} kg × ${ns.backoff.reps}`,
        loadKg: ns.backoff.loadKg, reps: ns.backoff.reps });
    return { lift: lift.name, kind: "weighted", unit: "kg", steps,
      stopRule: ns.stopRule, logRule: ns.logRule,
      targetLabel: `${ns.topSet.sets} × ${ns.topSet.reps} @ ${ns.topSet.loadKg} kg` };
  }
  // actuals: {done: [stepIds], topReps: [n..], topLoadKg, metricValues:[n..]}
  function gymSessionResult(plan, actuals = {}) {
    if (!plan) return null;
    const done = new Set(actuals.done || []);
    const doneCount = plan.steps.filter((s) => done.has(s.id)).length;
    const adherencePct = plan.steps.length
      ? Math.round(100 * doneCount / plan.steps.length) : 0;
    let performance = null;
    if (plan.kind === "weighted") {
      const top = plan.steps.find((s) => s.kind === "top");
      const reps = (actuals.topReps || []).filter((r) => Number.isFinite(r) && r >= 0);
      const load = Number.isFinite(actuals.topLoadKg) && actuals.topLoadKg > 0
        ? actuals.topLoadKg : top.loadKg;
      if (reps.length) {
        const bestReps = Math.max(...reps);
        const actualE1rm = Math.round(e1rm(load + ((top.totalLoadKg ?? top.loadKg) - top.loadKg), bestReps) * 10) / 10;
        const targetE1rm = Math.round(e1rm(top.totalLoadKg ?? top.loadKg, top.repsNum) * 10) / 10;
        performance = { loadKg: load, bestReps, actualE1rm, targetE1rm,
          deltaPct: Math.round(1000 * (actualE1rm / targetE1rm - 1)) / 10,
          hitTarget: bestReps >= top.repsNum && load >= top.loadKg };
      }
    } else {
      const vals = (actuals.metricValues || [])
        .filter((v) => Number.isFinite(v) && v >= 0);
      if (vals.length) {
        const best = Math.max(...vals);
        performance = { bestValue: best, targetValue: plan.steps[0].targetValue,
          unit: plan.unit, hitTarget: best >= plan.steps[0].targetValue };
      }
    }
    const verdict = adherencePct === 100 && performance?.hitTarget
      ? "Session complete, target hit — adherence counts toward the experiment bar."
      : adherencePct >= 80
        ? "Mostly done — adherence is usable, the miss is named, not hidden."
        : adherencePct > 0
          ? "Partial session — below the adherence bar; the experiment stays inconclusive, not failed."
          : "Nothing ticked yet — no adherence claimed.";
    return { lift: plan.lift, doneCount, totalSteps: plan.steps.length,
      adherencePct, performance, verdict,
      text: `Stallpoint gym session — ${plan.lift}: ${doneCount}/${plan.steps.length} steps (${adherencePct}% adherence), target ${plan.targetLabel}.` +
        (performance && plan.kind === "weighted"
          ? ` Top actual ${performance.loadKg} kg × ${performance.bestReps} = e1RM ${performance.actualE1rm} kg vs target ${performance.targetE1rm} kg (${performance.deltaPct >= 0 ? "+" : ""}${performance.deltaPct}%).`
          : performance
            ? ` Best actual ${performance.bestValue} ${performance.unit} vs target ${performance.targetValue} ${performance.unit}.`
            : " No actuals logged.") +
        ` ${verdict}` };
  }

  // Cross-day continuation (SISIR20): a finished gym session used to
  // die at reload — adherence never reached the experiment bar and the
  // first screen never changed. Records are minimal (lift/date/
  // adherence/hit, no raw history, no notes), deduped per
  // source+lift+day so re-finishing the same day replaces, never
  // double-counts. Progress + hold/repeat decision are pure functions
  // of the pre-registered card, so the UI invents no new diagnosis.
  const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
  const validRecord = (r) => r && typeof r.lift === "string" && r.lift &&
    /^\d{4}-\d{2}-\d{2}$/.test(r.date || "") &&
    Number.isFinite(Date.parse(r.date)) &&
    Number.isFinite(r.adherencePct) && r.adherencePct >= 0 && r.adherencePct <= 100;
  function gymRecordFromResult(result, dateISO, sourceKey) {
    if (!result || !result.doneCount) return null; // nothing ticked = no claim
    const rec = { lift: result.lift, date: dateISO,
      source: String(sourceKey || ""), adherencePct: result.adherencePct,
      hitTarget: !!(result.performance && result.performance.hitTarget),
      doneCount: result.doneCount, totalSteps: result.totalSteps };
    return validRecord(rec) ? rec : null;
  }
  function mergeGymRecord(records, record) {
    const kept = (Array.isArray(records) ? records : []).filter(validRecord)
      .filter((r) => !(record && r.lift === record.lift && r.date === record.date &&
        String(r.source || "") === String(record.source || "")));
    if (validRecord(record)) kept.push(record);
    return kept.sort((a, b) => a.date.localeCompare(b.date)).slice(-60);
  }
  function experimentProgress(card, records, todayISO) {
    if (!card) return null;
    const target = card.adherence.sessionsTarget;
    const byDay = new Map();
    for (const r of (Array.isArray(records) ? records : []).filter(validRecord))
      if (r.lift === card.lift) byDay.set(r.date, r); // same day: last wins
    const rows = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) return { lift: card.lift, sessionsLogged: 0,
      sessionsTarget: target, barMet: false, decision: null, text: null };
    const first = Date.parse(rows[0].date), last = Date.parse(rows.at(-1).date);
    const today = Number.isFinite(Date.parse(todayISO)) ? Date.parse(todayISO) : last;
    const retestDate = isoDay(first + 28 * DAY);
    const week = Math.min(5, Math.max(1, Math.floor((today - first) / (7 * DAY)) + 1));
    const intervalDays = Math.max(2, Math.round(28 / target));
    const nextDueDate = isoDay(last + intervalDays * DAY);
    const barMet = rows.length >= target;
    const hits = rows.filter((r) => r.hitTarget).length;
    const meanAdherence = Math.round(
      rows.reduce((a, r) => a + r.adherencePct, 0) / rows.length);
    const lastRow = rows.at(-1);
    const overdueDays = Math.max(0, Math.round((today - Date.parse(nextDueDate)) / DAY));
    let decision;
    if (barMet)
      decision = `Adherence bar met — the week-5 retest on ${retestDate} decides; do not change the intervention before it.`;
    else if (lastRow.hitTarget && lastRow.adherencePct >= 80)
      decision = `Hold the load and the intervention — session ${rows.length + 1} is a repeat, not a progression; changing load mid-experiment voids the comparison. Next due ${nextDueDate}.`;
    else
      decision = `Repeat the same session — do not add load after a miss or partial; the miss is data, not a reason to overhaul. Next due ${nextDueDate}.`;
    if (!barMet && overdueDays > 0)
      decision = `Overdue by ${overdueDays} day(s). ` + decision;
    return { lift: card.lift, sessionsLogged: rows.length, sessionsTarget: target,
      barMet, hits, misses: rows.length - hits, meanAdherence, week,
      firstDate: rows[0].date, lastDate: rows.at(-1).date, nextDueDate,
      retestDate, overdueDays, decision,
      text: `Experiment progress: ${rows.length}/${target} sessions ` +
        `(mean adherence ${meanAdherence}%, ${hits} target hit${hits === 1 ? "" : "s"}), ` +
        `week ${week} of 4, retest ${retestDate}. ${decision}` };
  }

  // --- SISIR21: PNG share card model + honest what-if alternatives ---
  // The share artefact a lifter actually sends a coach is an image, not a
  // .txt buried 22 phone screens down. The model is pure + pinned by
  // tests: priority lift mirrors the first-screen decision strip, the
  // synthetic/local/live badge travels inside the image (a screenshot
  // cannot launder demo data), and no raw history or note text is in it.
  const clipCard = (t, n) => { t = String(t || "");
    return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
  function priorityLift(summary) {
    const lifts = (summary && summary.lifts) || [];
    return lifts.find((x) => x.stalled) || lifts.find((x) => x.withheld)
      || lifts.find((x) => x.verdict === "slowing" || x.verdict === "unclear")
      || lifts[0] || null;
  }
  function shareCardModel(summary, opts = {}) {
    if (!summary || !summary.headline) return null;
    const l = priorityLift(summary);
    const badge = opts.synthetic ? "DEMO — synthetic athlete, real engine"
      : opts.sourceKind === "live" ? "LIVE — your Hevy account"
      : "LOCAL — imported file, analysed on-device";
    const rows = [];
    if (l && l.stalled) {
      const e = (l.evidence || [])[0];
      rows.push({ k: "Evidence #1", v: e
        ? `${l.name}: ${e.cause} (${e.strength}${e.timing === "aligned" ? ", timing fits onset" : ""})${e.volumeRatio ? ` — volume ${e.volumeSetsRef}→${e.volumeSetsNow} sets/wk = ${e.volumeRatio}x (route needs ≥1.5x)` : ""} — ${clipCard(e.detail, 120)}`
        : `${l.name}: no visible cause in this data — confidence ${l.confidenceBand || "low"}. None is invented.` });
      const c = (l.counterEvidence || [])[0];
      rows.push({ k: "Honest limit", v: c ? `Ruled out: ${c.cause} — ${clipCard(c.detail, 130)}`
        : "Not in Hevy, so not in the verdict: sleep, stress, technique." });
      const card = experimentCard(l);
      rows.push({ k: "Next move", v: card
        ? `${card.intervention} for 4 weeks, hold the rest steady — the week-5 retest decides (written before the block).`
        : "Next block is in the full autopsy; only ticked changes write back." });
      if (l.forecast) rows.push({ k: "If nothing changes",
        v: `~${l.forecast.projectedBestKg.toFixed(1)} ${l.metric ? l.metric.unit : "kg"} in 4 weeks (band ${l.forecast.lowKg.toFixed(1)}–${l.forecast.highKg.toFixed(1)}).` });
    } else if (l && l.withheld) {
      rows.push({ k: "Verdict withheld", v: `${l.name}: ${clipCard(l.withheld.reason, 200)}` });
      rows.push({ k: "Honest limit", v: "No stall or progress call across incomparable eras — a confident wrong autopsy is worse than none." });
      rows.push({ k: "Next move", v: clipCard(l.withheld.fix, 190) });
    } else if (l) {
      rows.push({ k: "Verdict", v: `${l.name}: ${l.verdict}` +
        (l.verdict === "progressing" || l.verdict === "recovering"
          ? " — still climbing, no stall to autopsy."
          : l.verdict === "insufficient-data"
          ? ` — ${l.sessions} session(s) is too little to judge; no diagnosis manufactured.`
          : " — signal not yet a stall.") });
      rows.push({ k: "Next move", v: l.watchTrigger || "Change nothing. Keep logging; Stallpoint re-judges every week." });
    }
    const p = opts.progress;
    if (p && p.sessionsLogged) rows.push({ k: "Experiment progress",
      v: `${p.sessionsLogged}/${p.sessionsTarget} sessions · adherence ${p.meanAdherence}% · week ${p.week}/4 · retest ${p.retestDate}.` });
    if (summary.readiness && rows.length < 4) rows.push({ k: "Data readiness",
      v: `${summary.readiness.grade} (${summary.readiness.label}) — ${summary.readiness.workouts} workouts, ${summary.readiness.judgedLifts}/${summary.readiness.totalLifts} lifts judgeable.` });
    return { title: "STALLPOINT — plateau autopsy", badge,
      label: clipCard(opts.label || "", 64),
      headline: clipCard(summary.headline, 230), rows: rows.slice(0, 5),
      footer: "Blind spots (not in Hevy): sleep, stress, technique, food, life schedule. Analysis only — no raw history in this card.",
      filename: `stallpoint-${String(opts.slug || "autopsy").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png` };
  }

  // "Why not just…?" priced honestly. Only do-nothing carries a number
  // (trend + scatter band, already in the forecast). The prescribed
  // intervention promises no kg — its outcome is decided by the
  // pre-registered retest. Generic add-volume / add-load are named
  // unpriced, contradicting, or blocked, never dressed up as forecasts.

  // SISIR23 bounded range: "just add volume/load" was unpriced with
  // no sized alternative (panel: partial cop-out). The honest bound
  // is not a promised kg — it is dose + cost + the detectability
  // floor from the lifter's own scatter: any 4-week result inside
  // the do-nothing band is indistinguishable from doing nothing,
  // so only beating the band top reads as signal. Attribution
  // stays void/confounded exactly as before.
  // SISIR24 chronological band backtest: the do-nothing band bounds
  // every what-if, so it must carry its own calibration. Walk-forward
  // on the lifter's own series: at each past cutoff (>=7d apart,
  // >=4 recent sessions spanning >=14d, same gates as the live
  // forecast) rebuild the exact forecast formula from data up to
  // that day only, then score the actual best in the week-4 window
  // (21-35d later) against the band. No future data leaks into a
  // cutoff. Coverage is reported, never tuned: a band that missed
  // often says so next to the number it bounds.
  // The exact live forecast formula rebuilt from data up to cutoff t
  // only. Shared by the backtest and the badge validation lab so the
  // lab scores the shipped band, not a copy of it. Null when the live
  // forecast's own gates (4 recent sessions spanning 14d) fail.
  function bandForecastAt(series, t) {
    const past = (series || []).filter((p) => p && Number.isFinite(p.best) && p.t <= t);
    const recent = past.filter((p) => p.t >= t - 42 * DAY);
    if (recent.length < 4 ||
        recent[recent.length - 1].t - recent[0].t < 14 * DAY) return null;
    const pr = Math.max(...past.map((p) => p.best));
    const trend = (slopePerWeek(recent.map((p) => ({ t: p.t, y: p.best }))) +
      robustSlopePerWeek(recent.map((p) => ({ t: p.t, y: p.best })))) / 2;
    const recentBest = Math.max(...recent.map((p) => p.best));
    const meanRecent = recent.reduce((a, p) => a + p.best, 0) / recent.length;
    const scatter = recent.length > 2
      ? Math.sqrt(recent.reduce((a, p) => a + (p.best - meanRecent) ** 2, 0) / recent.length) : 1;
    const bandKg = clamp(scatter * 1.5, 1.5, Math.max(1.5, pr * 0.075));
    return { projected: recentBest + trend * 3, bandKg };
  }
  function bandBacktest(series) {
    const s = (series || []).filter((p) => p && Number.isFinite(p.best));
    const rows = [];
    let lastCutoff = -Infinity;
    for (let i = 0; i < s.length; i++) {
      const t = s[i].t;
      if (t - lastCutoff < 7 * DAY) continue;
      const f = bandForecastAt(s, t);
      if (!f) continue;
      const future = s.filter((p) => p.t > t + 21 * DAY && p.t <= t + 35 * DAY);
      if (!future.length) continue;
      const { projected, bandKg } = f;
      const actual = Math.max(...future.map((p) => p.best));
      rows.push({ cutoff: isoDay(t), lowKg: +(projected - bandKg).toFixed(1),
        highKg: +(projected + bandKg).toFixed(1),
        projectedKg: +projected.toFixed(1), actualKg: +actual.toFixed(1),
        outcome: actual < projected - bandKg ? "below"
          : actual > projected + bandKg ? "above" : "inside" });
      lastCutoff = t;
    }
    const inside = rows.filter((r) => r.outcome === "inside").length;
    return { windows: rows.length, inside,
      above: rows.filter((r) => r.outcome === "above").length,
      below: rows.filter((r) => r.outcome === "below").length,
      coveragePct: rows.length ? Math.round((inside / rows.length) * 100) : null,
      maeKg: rows.length ? +(rows.reduce((a, r) =>
        a + Math.abs(r.actualKg - r.projectedKg), 0) / rows.length).toFixed(1) : null,
      rows };
  }
  // SISIR25 evidence badge: calibration was one buried sentence, so a
  // band held 0/7 read with the same confidence as 6/7. Badge grades
  // the evidence count + agreement at a glance; disagrees/thin/none
  // explicitly downgrade the detectable-above floor that inherits it.
  function bandEvidenceBadge(lift) {
    const b = lift && lift.bandBacktest;
    if (!b || !b.windows) return { level: "none", windows: 0,
      label: "Band evidence: none yet",
      detail: "No past 4-week window in this log calibrates this band — treat the floor as untested." };
    const skew = b.below >= 3 && b.above === 0 ? "every miss landed below the band"
      : b.above >= 3 && b.below === 0 ? "every miss landed above the band" : null;
    if (b.windows < 4) return { level: "thin", windows: b.windows,
      label: `Band evidence: thin (${b.inside}/${b.windows} windows)`,
      detail: `Only ${b.windows} past window(s) back this band — one more miss swings coverage hard, so the floor is provisional.` };
    if (b.coveragePct < 60) return { level: "disagrees", windows: b.windows,
      label: `Band disagrees with your log (${b.inside}/${b.windows} held)`,
      detail: `This band held only ${b.coveragePct}% of past windows${skew ? ` and ${skew}` : ""} — do not trust its detectable-above floor until the log agrees with it. The band shown is widened 1.5× for exactly this reason, so the floor is harder to clear, not easier.` };
    if (b.coveragePct >= 75) return { level: "calibrated", windows: b.windows,
      label: `Band held on your log (${b.inside}/${b.windows} held)`,
      detail: `Held ${b.coveragePct}% of past 4-week windows (${b.above} above / ${b.below} below) — that is this log's history, not a promise the next window holds; in the walk-forward lab this badge held 72% of next windows.` };
    return { level: "mixed", windows: b.windows,
      label: `Band evidence: mixed (${b.inside}/${b.windows} held)`,
      detail: `Held ${b.coveragePct}% of past windows (${b.above} above / ${b.below} below) — read the floor as approximate.` };
  }
  // SISIR26 badge validation lab: SISIR25 thresholds were judgement
  // calls on sample logs. Here they are frozen and scored walk-forward
  // on synthetic lifts the thresholds never saw: 8 regimes (steady
  // gain, plateau, regress, volatile, level shift down/up,
  // decelerating, noisy gain) x seeded lifts, weekly sessions, badge
  // recomputed from past data only at each weekly cutoff (how a lifter
  // actually sees it), forecast scored on the week-4 actual. Reports
  // per-grade prospective coverage for the base band and for the
  // shipped band (disagrees widened 1.5x), plus Winkler interval
  // score (alpha 0.2, lower better) so width is not free. Windows
  // overlap week to week, so counts overstate independent evidence —
  // named in the UI. Synthetic only: this validates the badge's
  // stratification, not real-world Hevy accuracy; the blind human
  // audit remains the gated proof.
  const BADGE_REGIMES = ["steady-gain", "plateau", "regress", "volatile",
    "shift-down", "shift-up", "decelerating", "noisy-gain"];
  function badgeLabSeries(kind, r) {
    const gauss = () => (r() + r() + r() + r() - 2) / 2;
    const start = 40 + r() * 120;
    const noisePct = kind === "volatile" ? 0.04 : kind === "noisy-gain" ? 0.03 : 0.012;
    const shiftWk = 8 + Math.floor(r() * 14), onset = 6 + Math.floor(r() * 10);
    const pts = []; let level = start;
    for (let wk = 0; wk < 42; wk++) {
      let g = 0;
      if (kind === "steady-gain") g = 0.004;
      if (kind === "plateau") g = wk < onset ? 0.006 : 0;
      if (kind === "regress") g = wk < onset ? 0.004 : -0.004;
      if (kind === "decelerating") g = 0.008 * Math.exp(-wk / 10);
      if (kind === "noisy-gain") g = 0.003;
      if (kind === "shift-down" && wk === shiftWk) level *= 0.94;
      if (kind === "shift-up" && wk === shiftWk) level *= 1.06;
      level *= 1 + g;
      if (r() < 0.08) continue;
      pts.push({ t: Date.UTC(2026, 0, 5) + wk * 7 * DAY + Math.floor(r() * 3) * DAY,
        best: +(level * (1 + gauss() * 2 * noisePct)).toFixed(1) });
    }
    return pts;
  }
  function bandBadgeValidation(opts = {}) {
    const per = opts.seedsPerRegime || 25, seedBase = opts.seedBase || 20261226;
    const grades = {};
    const tot = { lifts: 0, windows: 0, baseInside: 0, shippedInside: 0,
      baseWinkler: 0, shippedWinkler: 0, baseWidth: 0, shippedWidth: 0 };
    const skew = { lifts: 0, windows: 0, missSameSide: 0, misses: 0 };
    const winkler = (c, b, actual) => 2 * b + 10 *
      (actual < c - b ? c - b - actual : actual > c + b ? actual - c - b : 0);
    for (const kind of BADGE_REGIMES) for (let i = 0; i < per; i++) {
      const r = mcRng(seedBase + i * 97 + kind.length * 131 + kind.charCodeAt(0) * 17);
      const s = badgeLabSeries(kind, r);
      tot.lifts++;
      const seenGrades = new Set();
      for (let wk = 12; wk <= 34; wk++) {
        const t = Date.UTC(2026, 0, 5) + wk * 7 * DAY;
        const past = s.filter((p) => p.t <= t);
        const bt = bandBacktest(past);
        const badge = bandEvidenceBadge({ bandBacktest: bt });
        const f = bandForecastAt(s, t);
        const future = s.filter((p) => p.t > t + 21 * DAY && p.t <= t + 35 * DAY);
        if (!f || !future.length) continue;
        const actual = Math.max(...future.map((p) => p.best));
        const shippedBand = f.bandKg * (badge.level === "disagrees" ? 1.5 : 1);
        const g = grades[badge.level] || (grades[badge.level] =
          { level: badge.level, lifts: 0, windows: 0, baseInside: 0,
            shippedInside: 0, above: 0, below: 0 });
        if (!seenGrades.has(badge.level)) { g.lifts++; seenGrades.add(badge.level); }
        g.windows++;
        g.baseInside += actual >= f.projected - f.bandKg && actual <= f.projected + f.bandKg;
        g.shippedInside += actual >= f.projected - shippedBand && actual <= f.projected + shippedBand;
        if (actual > f.projected + f.bandKg) g.above++;
        if (actual < f.projected - f.bandKg) g.below++;
        tot.windows++;
        tot.baseInside += actual >= f.projected - f.bandKg && actual <= f.projected + f.bandKg;
        tot.shippedInside += actual >= f.projected - shippedBand && actual <= f.projected + shippedBand;
        tot.baseWinkler += winkler(f.projected, f.bandKg, actual);
        tot.shippedWinkler += winkler(f.projected, shippedBand, actual);
        tot.baseWidth += 2 * f.bandKg; tot.shippedWidth += 2 * shippedBand;
        // One-sided-miss direction: when the past said every miss
        // landed one side, does the next miss land the same side?
        const side = bt.below >= 3 && bt.above === 0 ? "below"
          : bt.above >= 3 && bt.below === 0 ? "above" : null;
        if (side) {
          skew.windows++;
          const miss = actual < f.projected - f.bandKg ? "below"
            : actual > f.projected + f.bandKg ? "above" : null;
          if (miss) { skew.misses++; skew.missSameSide += miss === side; }
        }
      }
    }
    const order = ["calibrated", "mixed", "thin", "none", "disagrees"];
    return { seedBase, seedsPerRegime: per, regimes: BADGE_REGIMES.length,
      lifts: tot.lifts, windows: tot.windows,
      grades: order.filter((k) => grades[k]).map((k) => ({ ...grades[k],
        basePct: Math.round(100 * grades[k].baseInside / grades[k].windows),
        shippedPct: Math.round(100 * grades[k].shippedInside / grades[k].windows),
        wilson: wilsonInterval(grades[k].baseInside, grades[k].windows) })),
      overall: { basePct: Math.round(100 * tot.baseInside / tot.windows),
        shippedPct: Math.round(100 * tot.shippedInside / tot.windows),
        baseWinkler: +(tot.baseWinkler / tot.windows).toFixed(2),
        shippedWinkler: +(tot.shippedWinkler / tot.windows).toFixed(2),
        widthPct: Math.round(100 * (tot.shippedWidth / tot.baseWidth - 1)) },
      skew, syntheticOnly: true,
      note: "Frozen SISIR25 thresholds scored walk-forward on synthetic " +
        "lifts they never saw. Weekly windows overlap, so window counts " +
        "overstate independent evidence. Synthetic only — the blind " +
        "human audit is still the gated real-world proof." };
  }
  function bandCheckText(lift) {
    const b = lift && lift.bandBacktest;
    const badge = bandEvidenceBadge(lift);
    if (!b || !b.windows) return ` ${badge.label}. ${badge.detail}`;
    return ` Band check on your own log: held ${b.inside}/${b.windows} past 4-week windows` +
      ` (${b.coveragePct}%, ${b.above} above / ${b.below} below, mean miss ${b.maeKg} kg).` +
      (badge.level === "calibrated" ? "" : ` ${badge.label}. ${badge.detail}`);
  }
  function boundedAlternative(lift, kind) {
    if (!lift || !lift.forecast) return null;
    const f = lift.forecast, unit = lift.metric ? lift.metric.unit : "kg";
    const dose = kind === "add-volume"
      ? { label: "+4 hard sets/week x 4 weeks", sets: 16, minutesPerWeek: 12 }
      : { label: "+2.5 kg top set x 4 weeks", sets: 0, minutesPerWeek: 0 };
    return { dose: dose.label, totalSets: dose.sets,
      minutesPerWeek: dose.minutesPerWeek, weeks: 4,
      nullBand: [+f.lowKg.toFixed(1), +f.highKg.toFixed(1)], unit,
      detectableAbove: +f.highKg.toFixed(1),
      scatterBand: +f.bandKg.toFixed(1),
      text: `Bounded, not promised: ${dose.label}` +
        (dose.sets ? ` (+${dose.sets} sets, ~${dose.minutesPerWeek} min/week)` : "") +
        `. A result inside the do-nothing band ${f.lowKg.toFixed(1)}-${f.highKg.toFixed(1)} ${unit} ` +
        `is indistinguishable from doing nothing; only above ${f.highKg.toFixed(1)} ${unit} ` +
        `beats your own scatter (+/-${f.bandKg.toFixed(1)} ${unit}) and reads as signal at week 5.` +
        bandCheckText(lift) };
  }

  function whatIfOptions(lift) {
    if (!lift || !lift.stalled || !lift.proposal) return null;
    const card = experimentCard(lift);
    const top = (lift.evidence || [])[0];
    const painLead = !!(top && /pain/i.test(top.cause));
    const volumeCounter = (lift.counterEvidence || [])
      .find((c) => /volume/i.test(c.cause));
    const unit = lift.metric ? lift.metric.unit : "kg";
    const attempts = lift.proposal.kind === "metric"
      ? `${lift.proposal.retest.attempts.join(" / ")} ${lift.proposal.unit}`
      : `${lift.proposal.retest.attemptsKg.join(" / ")} kg`;
    return { lift: lift.name, options: [
      { id: "prescribed", label: "Run the prescribed test",
        verdict: "testable", pricedValue: null,
        consequence: `${card ? card.intervention : lift.proposal.changes[0].label} for 4 weeks, hold the rest steady. No kg is promised: the week-5 retest (${attempts}) decides supports / weakens / inconclusive — written before the block starts.` },
      { id: "do-nothing", label: "Do nothing",
        verdict: "priced",
        pricedValue: lift.forecast ? +lift.forecast.projectedBestKg.toFixed(1) : null,
        consequence: lift.forecast
          ? `Current trend extended: ~${lift.forecast.projectedBestKg.toFixed(1)} ${unit} in 4 weeks (band ${lift.forecast.lowKg.toFixed(1)}–${lift.forecast.highKg.toFixed(1)} from recent scatter). This is the only alternative the log can actually price.${bandCheckText(lift)}`
          : "No forecast is available for this lift, so even doing nothing cannot be priced here." },
      { id: "add-volume", label: "Just add volume",
        verdict: volumeCounter ? "contradicts-evidence" : "bounded",
        pricedValue: null, boundedRange: boundedAlternative(lift, "add-volume"),
        consequence: volumeCounter
          ? `The log already rules this out: ${volumeCounter.cause.toLowerCase()} — ${clipCard(volumeCounter.detail, 140)} Adding more of what is already adequate tests nothing.`
          : top && /volume dropped/i.test(top.cause)
          ? `Restoring volume IS the prescription above. Piling on more than prescribed is bounded below, not priced — extra fatigue confounds the retest and the comparison is void.`
          : `Bounded below, not priced: volume is not the leading suspect here${top ? ` (${top.cause} is)` : ""}, so adding sets changes a second variable and the week-5 result could not be read either way.` },
      { id: "add-load", label: "Just add load",
        verdict: painLead ? "blocked" : "bounded", pricedValue: null,
        boundedRange: painLead ? null : boundedAlternative(lift, "add-load"),
        consequence: painLead
          ? "Blocked, deliberately: pain leads the evidence, so no load prescription is made while it does. Get it assessed; Stallpoint re-judges on pain-free sessions."
          : lift.metric
          ? "Bounded below, not priced, and it breaks the test: a load change is a different test for this exercise type, so the eras stop being comparable."
          : "Bounded below, not priced: a heavier top set does not test the leading suspect, and changing load mid-block voids the comparison the retest depends on." },
    ] };
  }


  // --- SISIR22: experiment salvage / protocol deviation ---
  // Life happens mid-block. Before this, a lifter returning 45 days
  // after session 1 (1/5) was told "week 5/4, overdue 39d, next due
  // <39 days ago>, hold the intervention" and a bar-met lifter 17d
  // past retest was told not to change anything "before" a retest
  // already gone. A pre-registered test needs its deviation rule
  // applied, not a stale countdown: continue (on schedule), catch-up
  // (overdue but remaining sessions still fit before retest at >=2d
  // spacing, with dated sessions), extend (cannot fit, but close
  // enough that a named extension preserves the comparison), restart
  // (stale: retest long past / adherence too thin — result is
  // inconclusive, never a failed diagnosis), retest-now (bar met,
  // retest due/past within grace), retest-expired (bar met but
  // retest window gone: inconclusive, re-run autopsy). No verdict on
  // the diagnosis is manufactured from a deviated block.
  function experimentSalvage(card, records, todayISO) {
    const prog = experimentProgress(card, records, todayISO);
    if (!prog || !prog.sessionsLogged) return null;
    const today = Date.parse(todayISO);
    const first = Date.parse(prog.firstDate), retest = Date.parse(prog.retestDate);
    const remaining = Math.max(0, prog.sessionsTarget - prog.sessionsLogged);
    const daysSinceFirst = Math.round((today - first) / DAY);
    const daysToRetest = Math.round((retest - today) / DAY);
    const gapDays = Math.round((today - Date.parse(prog.lastDate)) / DAY);
    // Catch-up feasibility: remaining sessions at >=2d spacing, last
    // session at least 2d before retest.
    const catchUpDates = [];
    for (let i = 0; i < remaining; i++)
      catchUpDates.push(isoDay(today + i * 2 * DAY));
    const fits = remaining === 0 ||
      (today + (remaining - 1) * 2 * DAY <= retest - 2 * DAY);
    let verdict, headline, detail, newRetestDate = null;
    if (prog.barMet) {
      if (daysToRetest > 0) { verdict = "continue";
        headline = `Bar met — retest ${prog.retestDate} decides`;
        detail = "Change nothing before it."; }
      else if (daysToRetest >= -7) { verdict = "retest-now";
        headline = `Bar met, retest ${prog.retestDate} is due — test now`;
        detail = "Within the 7-day grace the comparison still reads; " +
          "attempt the pre-registered retest this week, do not add another block first."; }
      else { verdict = "retest-expired";
        headline = `Retest window expired ${-daysToRetest}d ago — inconclusive`;
        detail = "Stale comparison: neither supports nor weakens the " +
          "diagnosis. Re-run the autopsy on current data."; }
    } else if (daysToRetest < -14 || (daysSinceFirst > 42 && prog.sessionsLogged < Math.ceil(prog.sessionsTarget / 2))) {
      verdict = "restart";
      headline = `Experiment stale (${prog.sessionsLogged}/${prog.sessionsTarget} in ${daysSinceFirst}d) — inconclusive, restart`;
      detail = "Missed test, not a failed diagnosis — restart the " +
        "4-week block today or re-run the autopsy first.";
    } else if (prog.overdueDays > 0 && fits) {
      verdict = "catch-up";
      headline = `Overdue ${prog.overdueDays}d but salvageable — catch up, retest unchanged`;
      detail = `${remaining} session(s) left fit before retest ${prog.retestDate} ` +
        `at >=2d spacing: ${catchUpDates.join(", ")}. Same intervention, same retest date.`;
    } else if (!fits) {
      const needDays = (remaining - 1) * 2 + 2; // spacing + 2d before retest
      newRetestDate = isoDay(today + needDays * DAY);
      verdict = "extend";
      headline = `Cannot fit ${remaining} session(s) before ${prog.retestDate} — extend, named deviation`;
      detail = `Cramming would void the comparison. Named extension: sessions ` +
        `${catchUpDates.join(", ")}, retest moves to ${newRetestDate}. ` +
        "The result reads weaker than an on-schedule block and is labelled extended.";
    } else { verdict = "continue";
      headline = `On schedule — next due ${prog.nextDueDate}`;
      detail = prog.decision; }
    return { verdict, headline, detail, remaining, daysSinceFirst,
      daysToRetest, gapDays, catchUpDates: verdict === "catch-up" || verdict === "extend" ? catchUpDates : [],
      newRetestDate, progress: prog,
      text: `${headline}. ${detail}` };
  }

  const api = { e1rm, slopePerWeek, robustSlopePerWeek, liftSeries, muscleSetsPerWeek,
    muscleHeatmap, analyseLift, analyseAthlete, summarise, buildNextBlock, roundToPlate, median,
    normName, liftKey, excludeSuspects, plateBreakdown, bestMuscleBlock,
    muscleDailySets, autopsyCard, autopsyJson, stallOnset, stallCriterion,
    robustness, brzycki, crossLiftPattern, volumeChangeDate, bodyweightFallStart,
    spacingSignal, sessionOrderSignal, phaseComparison, dataReadiness, equipmentFor,
    sensitivityTornado, experimentCard, experimentIcs, experimentCardText,
    experimentChecksum, naiveBaseline, baselineBenchmark, monteCarloValidation,
    blindAuditRecord, verifyBlindAuditRecord, aggregateBlindAudits,
    wilsonInterval, detectUnitSwitch, canonName, isTotalLoadLift,
    classifyNoteContext, gymSessionPlan, gymSessionResult,
    gymRecordFromResult, mergeGymRecord, experimentProgress,
    shareCardModel, independentValidation, matchedFatigueValidation, causeSpecificityValidation, factorialCauseValidation, cueDoseValidation, boundaryCalibrationValidation, decisionLossValidation, signalDecisionValidation, signalGuardValidation, feasibilityScopeValidation, heldoutValidation, altResponseValidation, missingnessGateValidation, counterexampleValidation, selectiveActValidation, falseClearLeadValidation, applyConfounderCheck, confounderGateValidation, confounderAnswerMatrixValidation, confounderExtraFieldValidation, selectiveActRoute, bwAttributionGate, priorDecisionSheet, whatIfOptions, experimentSalvage, boundedAlternative, bandBacktest, bandEvidenceBadge, bandBadgeValidation };
  if (typeof module !== "undefined") module.exports = api; else root.Stallpoint = api;
})(typeof window !== "undefined" ? window : globalThis);
