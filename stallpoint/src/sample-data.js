// Labelled synthetic athletes — demo mode so judges with sparse accounts see
// full value. Deterministic generator; NOT real user data. Each athlete is a
// designed case: A volume+energy stall, B detraining gap, C progressing
// control twin, D fatigue/regression, E too-sparse-to-judge, F messy account,
// G systemic cut, H no visible cause, I crammed schedule, J dormant account,
// K session-order pre-fatigue (bench slid behind chest work, volume held),
// L always-late control (order stable, volume dropped — order ruled out).
(function (root) {
  "use strict";
  function iso(base, addDays) {
    const t = new Date(base + "T00:00:00Z");
    t.setUTCDate(t.getUTCDate() + addDays);
    return t.toISOString().slice(0, 10);
  }
  // lifts: {name, muscle, start, gain (kg/wk), stallAfter?, declineAfter?,
  //         decline?, reps, sets(week), skip?[]}
  function build(base, weeks, lifts, bwStart, bwWeekly) {
    const workouts = [], bodyweight = [];
    for (let wk = 0; wk < weeks; wk++) {
      bodyweight.push({ date: iso(base, wk * 7), kg: +(bwStart + bwWeekly * wk).toFixed(1) });
      lifts.forEach((L, li) => {
        if (L.skip && L.skip.includes(wk)) return;
        const gainWeeks = Math.min(wk, L.stallAfter ?? weeks);
        const decline = L.declineAfter != null && wk > L.declineAfter
          ? (L.decline || 0) * (wk - L.declineAfter) : 0;
        const top = L.start + L.gain * gainWeeks - decline + (wk % 3 === 2 ? -1.25 : 0);
        const sets = [];
        for (let s = 0; s < L.sets(wk); s++)
          sets.push({ weightKg: +(top - s * 5).toFixed(1), reps: L.reps });
        workouts.push({ date: iso(base, wk * 7 + li * 2),
          exercises: [{ name: L.name, muscle: L.muscle, sets }] });
      });
    }
    return { workouts, bodyweight };
  }
  const athletes = [
    { id: "stalled-bencher", label: "Sample A — stalled bencher",
      story: "Bench flat 7 weeks while chest volume and bodyweight slid. Squat (control) still climbs.",
      ...build("2026-09-07", 14, [
        { name: "Bench Press", muscle: "Chest", start: 92.5, gain: 1.25, stallAfter: 6, reps: 5, sets: (w) => (w < 6 ? 6 : 3) },
        { name: "Incline DB Press", muscle: "Chest", start: 34, gain: 0.5, stallAfter: 6, reps: 8, sets: (w) => (w < 6 ? 5 : 2) },
        { name: "Squat", muscle: "Legs", start: 120, gain: 1.5, reps: 5, sets: () => 4 },
      ], 82.0, -0.18) },
    { id: "returner", label: "Sample B — detrained returner",
      story: "Three weeks away mid-block. The deadlift flatline is a gap, not a program flaw.",
      ...build("2026-09-07", 12, [
        { name: "Deadlift", muscle: "Back", start: 150, gain: 0, stallAfter: 0, reps: 3, sets: () => 3, skip: [4, 5, 6] },
        { name: "Overhead Press", muscle: "Shoulders", start: 52.5, gain: 0.6, reps: 6, sets: () => 4 },
      ], 76.0, 0.05) },
    { id: "novice", label: "Sample C — progressing novice",
      story: "Control twin: everything climbing. The correct insight is 'change nothing'.",
      ...build("2026-09-07", 10, [
        { name: "Squat", muscle: "Legs", start: 70, gain: 2.5, reps: 5, sets: () => 3 },
        { name: "Bench Press", muscle: "Chest", start: 50, gain: 1.25, reps: 5, sets: () => 3 },
      ], 68.0, 0.12) },
    { id: "overreached", label: "Sample D — overreached, going backwards",
      story: "Row volume doubled, performance fell, no light week in two months. Fatigue shape.",
      ...build("2026-09-07", 14, [
        { name: "Barbell Row", muscle: "Back", start: 80, gain: 1.0, stallAfter: 7,
          declineAfter: 8, decline: 1.0, reps: 6, sets: (w) => (w < 7 ? 3 : 6) },
        { name: "Lat Pulldown", muscle: "Back", start: 60, gain: 0.5, stallAfter: 7,
          declineAfter: 8, decline: 0.5, reps: 10, sets: (w) => (w < 7 ? 3 : 5) },
      ], 78.0, 0.04) },
    { id: "sparse", label: "Sample E — brand-new account",
      story: "Three sessions logged. Stallpoint refuses to diagnose — that refusal is the feature.",
      ...build("2026-11-30", 3, [
        { name: "Bench Press", muscle: "Chest", start: 40, gain: 2.5, reps: 8, sets: () => 3 },
      ], 70.0, 0) },
    { id: "messy-account", label: "Sample F — messy real account",
      story: "Name variants, a 200 kg mislog, an AM/PM split, flat pull-ups judged on total load, a lbs bodyweight typo. Both stalls survive the mess — and the mess is reported, not hidden.",
      ...messy() },
    { id: "systemic-cutter", label: "Sample G — systemic stall on a cut",
      story: "Bench, squat and row all flat while bodyweight fell 6 kg. The pattern is systemic and relative strength is rising — the limiter is energy, not programming.",
      ...build("2026-09-07", 14, [
        { name: "Bench Press", muscle: "Chest", start: 95, gain: 1.0, stallAfter: 6, reps: 5, sets: () => 4 },
        { name: "Squat", muscle: "Legs", start: 130, gain: 1.25, stallAfter: 6, reps: 5, sets: () => 4 },
        { name: "Barbell Row", muscle: "Back", start: 85, gain: 1.0, stallAfter: 6, reps: 6, sets: () => 4 },
      ], 90.0, -0.43) },
    { id: "unknown-cause", label: "Sample H — plateau, no visible cause",
      story: "Volume adequate, bodyweight stable, reps and intensity varied, a deload taken — and bench still flat. Stallpoint reports low confidence instead of inventing a culprit.",
      ...unknownCause() },
    { id: "crammed-schedule", label: "Sample I — crammed schedule",
      story: "Bench every Monday and Tuesday back-to-back. Monday (6 days' rest) is fine; Tuesday is always ~5% down. The calendar is the limiter, not the program.",
      ...crammed() },
    { id: "dormant-account", label: "Sample J — dormant account",
      story: "A real stall — nine weeks ago. Nothing logged since. Stallpoint dates the autopsy instead of pretending it is current, and the next block ramps back.",
      ...build("2026-07-06", 14, [
        { name: "Bench Press", muscle: "Chest", start: 92.5, gain: 1.25, stallAfter: 6, reps: 5, sets: (w) => (w < 6 ? 6 : 3) },
        { name: "Incline DB Press", muscle: "Chest", start: 34, gain: 0.5, stallAfter: 6, reps: 8, sets: (w) => (w < 6 ? 5 : 2) },
        { name: "Squat", muscle: "Legs", start: 120, gain: 1.5, reps: 5, sets: () => 4 },
      ], 82.0, -0.18), asOfOverrideDays: 63 },
    { id: "reordered-bench", label: "Sample K — benched last, measured weaker",
      story: "Same chest volume, same loads attempted — but bench slid from first exercise to third, behind incline and fly work. The plateau tracks the reorder, not the program. Train it first again and the retest decides.",
      ...reordered() },
    { id: "always-late", label: "Sample L — always late, order ruled out",
      story: "Bench was always third in the session and climbed fine; it stalled when chest volume halved. Stallpoint rules session order OUT instead of blaming the slot.",
      ...alwaysLate() },
  ];
  // K: chest volume held at 10 sets/wk all 14 weeks; only bench's SLOT
  // changes at week 7 (1st -> 3rd, behind 5 weighted chest sets) and its
  // top set stops climbing / dips. Squat control climbs on its own day.
  function reordered() {
    const workouts = [], bodyweight = [];
    const repsCycle = [5, 6, 3, 7];
    for (let wk = 0; wk < 14; wk++) {
      const mon = iso("2026-09-07", wk * 7);
      bodyweight.push({ date: mon, kg: 80 });
      const deload = wk === 10;
      // Late top sets: varied load/reps, e1RM ~110 vs 116.7 PR — measured
      // weaker behind chest work, no monotony/no-overload confound.
      const lateTop = [[94.5, 5], [92, 6], [100, 3], [89.5, 7]][wk % 4];
      const [benchTop, benchReps] = wk <= 6 ? [92.5 + wk * 1.25, 5] : lateTop;
      const bench = { name: "Bench Press", muscle: "Chest",
        sets: Array.from({ length: deload ? 3 : 5 }, (_, i) =>
          ({ weightKg: benchTop - i * 5, reps: i === 0 ? benchReps : 6 })) };
      const incline = { name: "Incline DB Press", muscle: "Chest",
        sets: Array.from({ length: deload ? 2 : wk < 7 ? 5 : 3 }, (_, i) =>
          ({ weightKg: 30 + wk * 0.5 - i * 2, reps: 8 })) };
      const fly = { name: "Cable Fly", muscle: "Chest",
        sets: Array.from({ length: deload ? 1 : 2 }, (_, i) =>
          ({ weightKg: 20 + wk * 0.5 - i * 2.5, reps: 12 })) };
      workouts.push({ date: mon,
        exercises: wk < 7 ? [bench, incline] : [incline, fly, bench] });
      workouts.push({ date: iso("2026-09-07", wk * 7 + 3), exercises: [
        { name: "Squat", muscle: "Legs",
          sets: Array.from({ length: 4 }, (_, i) =>
            ({ weightKg: 120 + wk * 1.5 - i * 7.5, reps: 5 })) }] });
    }
    return { workouts, bodyweight };
  }
  // L: bench always 3rd; chest volume halves at week 7 and bench stalls.
  function alwaysLate() {
    const workouts = [], bodyweight = [];
    const repsCycle = [5, 6, 3, 7];
    for (let wk = 0; wk < 14; wk++) {
      const mon = iso("2026-09-07", wk * 7);
      bodyweight.push({ date: mon, kg: 80 });
      const late = wk >= 7;
      const [benchTop, benchReps] = wk <= 6 ? [92.5 + wk * 1.25, 5]
        : [[100, 5], [97.5, 6], [102.5, 3], [95, 7]][wk % 4];
      workouts.push({ date: mon, exercises: [
        { name: "Incline DB Press", muscle: "Chest",
          sets: Array.from({ length: late ? 2 : 4 }, (_, i) =>
            ({ weightKg: 30 + wk * 0.5 - i * 2, reps: 8 })) },
        { name: "Cable Fly", muscle: "Chest",
          sets: Array.from({ length: late ? 1 : 3 }, (_, i) =>
            ({ weightKg: 20 + wk * 0.5 - i * 2.5, reps: 12 })) },
        { name: "Bench Press", muscle: "Chest",
          sets: Array.from({ length: late ? 3 : 5 }, (_, i) =>
            ({ weightKg: benchTop - i * 5, reps: i === 0 ? benchReps : 6 })) },
      ] });
      workouts.push({ date: iso("2026-09-07", wk * 7 + 3), exercises: [
        { name: "Squat", muscle: "Legs",
          sets: Array.from({ length: 4 }, (_, i) =>
            ({ weightKg: 120 + wk * 1.5 - i * 7.5, reps: 5 })) }] });
    }
    return { workouts, bodyweight };
  }
  // I: bench Mon (rested, top weight climbs then flat) + Tue (1 day later,
  // always 5 kg down on the top set). Squat control climbs weekly.
  function crammed() {
    const workouts = [], bodyweight = [];
    for (let wk = 0; wk < 12; wk++) {
      bodyweight.push({ date: iso("2026-09-07", wk * 7), kg: 80 });
      const monTop = 95 + Math.min(wk, 5) * 1.25;
      const deload = wk === 9;
      for (const [off, top] of [[0, monTop], [1, monTop - 5]])
        workouts.push({ date: iso("2026-09-07", wk * 7 + off), exercises: [
          { name: "Bench Press", muscle: "Chest",
            sets: Array.from({ length: deload ? 2 : 5 }, (_, s) =>
              ({ weightKg: top - s * 5, reps: s === 0 ? 5 : 6 + (s % 3) })) }] });
      workouts.push({ date: iso("2026-09-07", wk * 7 + 3), exercises: [
        { name: "Squat", muscle: "Legs",
          sets: Array.from({ length: 4 }, (_, s) =>
            ({ weightKg: 120 + wk * 1.5 - s * 7.5, reps: 5 })) }] });
    }
    return { workouts, bodyweight };
  }
  // Every case file is judged "as of" a few days after its last workout,
  // so the demo never rots into staleness as calendar time passes. The
  // dormant case overrides that: its whole point is the gap.
  for (const a of athletes) {
    const last = a.workouts.map((w) => w.date).sort().pop();
    a.asOf = iso(last, a.asOfOverrideDays ?? 3);
    delete a.asOfOverrideDays;
  }
  // H: everything the log can see looks right. Bench e1RM flat via varied
  // load/rep combos (no monotony), chest 12 sets/wk over 3 days with a
  // deload week, bodyweight stable, accessories still progressing.
  function unknownCause() {
    const workouts = [], bodyweight = [];
    const benchTop = [[100, 5], [97.5, 6], [102.5, 3], [95, 7]]; // e1RM ~114-117
    for (let wk = 0; wk < 14; wk++) {
      const mon = iso("2026-09-07", wk * 7);
      bodyweight.push({ date: mon, kg: 80 + (wk % 2 ? 0.2 : -0.2) });
      const deload = wk === 10;
      const climb = Math.min(wk, 6) * 1.25;
      const [topW, topR] = wk <= 6 ? [92.5 + climb, 5] : benchTop[wk % 4];
      workouts.push({ date: mon, exercises: [{ name: "Bench Press", muscle: "Chest",
        sets: Array.from({ length: deload ? 2 : 5 }, (_, s) =>
          ({ weightKg: topW - s * 5, reps: s === 0 ? topR : 6 })) }] });
      workouts.push({ date: iso("2026-09-07", wk * 7 + 2), exercises: [
        { name: "Incline DB Press", muscle: "Chest",
          sets: Array.from({ length: deload ? 2 : 4 }, (_, s) =>
            ({ weightKg: 32 + wk * 0.5 - s * 2, reps: 8 })) }] });
      workouts.push({ date: iso("2026-09-07", wk * 7 + 4), exercises: [
        { name: "Cable Fly", muscle: "Chest",
          sets: Array.from({ length: deload ? 1 : 3 }, (_, s) =>
            ({ weightKg: 20 + wk * 0.5 - s * 2.5, reps: 12 })) }] });
    }
    return { workouts, bodyweight };
  }
  // Hand-built mess: every defect the hardening layer exists for, in one case.
  function messy() {
    const names = ["Bench Press", "bench press ", "Bench Press!", "BENCH PRESS"];
    const workouts = [], bodyweight = [];
    for (let wk = 0; wk < 12; wk++) {
      const date = iso("2026-09-07", wk * 7);
      bodyweight.push({ date, kg: wk === 11 ? 180 : 82 }); // lbs typed as kg
      const top = wk === 8 ? 200 : Math.min(95 + wk * 1.25, 100); // wk8 = mislog
      const nSets = wk < 4 ? 6 : 3;
      workouts.push({ date, exercises: [
        { name: names[wk % 4], muscle: "Chest",
          sets: Array.from({ length: nSets }, (_, s) =>
            ({ weightKg: top - s * 5, reps: 5, ...(s === 0 ? { rpe: 9 } : {}) })) },
        { name: "Pull Up", muscle: "Back",
          sets: [{ weightKg: 0, reps: 8 }, { weightKg: 0, reps: 7 }, { weightKg: 0, reps: 6 }] },
      ] });
      if (wk === 10) // AM/PM split: second bench session same day
        workouts.push({ date, exercises: [{ name: "Bench Press", muscle: "Chest",
          sets: [{ weightKg: 80, reps: 8 }, { weightKg: 80, reps: 8 }] }] });
    }
    return { workouts, bodyweight };
  }

  // Designed truth per case file, for the baseline scoreboard. Synthetic
  // only: this is the answer key the fixtures were built with, not a
  // claim about real lifters.
  athletes.benchmarkTruth = {
    "stalled-bencher": ["Bench Press", "stalled", "Volume dropped"],
    "returner": ["Deadlift", "stalled", "Training gap"],
    "novice": ["Bench Press", "progressing", null],
    "overreached": ["Barbell Row", "regressing", "Volume spike"],
    "sparse": ["Bench Press", "insufficient-data", null],
    "messy-account": ["Bench Press", "stalled", "Volume dropped"],
    "systemic-cutter": ["Bench Press", "stalled", "Bodyweight falling"],
    "unknown-cause": ["Bench Press", "stalled", null],
    "crammed-schedule": ["Bench Press", "stalled", "Sessions too close"],
    "dormant-account": ["Bench Press", "stalled", "Volume dropped"],
    "reordered-bench": ["Bench Press", "stalled", "Session-order"],
    "always-late": ["Bench Press", "stalled", "Volume dropped"],
  };
  if (typeof module !== "undefined") module.exports = athletes; else root.SAMPLE_ATHLETES = athletes;
})(typeof window !== "undefined" ? window : globalThis);
