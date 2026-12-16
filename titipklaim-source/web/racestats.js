// Race statistics: is the reveal "skew" real or a coin flip?
// Pure functions, unit-tested against known values. Used by the
// one-tap recount on proof.html so the verdict is computed in the
// judge's browser from chain-recounted wins, never asserted.
export function wilson(k, n, z = 1.959964) {
  if (!n) return { p: null, lo: null, hi: null };
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const m = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p, lo: Math.max(0, c - m), hi: Math.min(1, c + m) };
}
// Exact two-sided binomial p-value vs p0=0.5 (sum of outcomes at
// most as probable as k). Log-space pmf, stable to n in the thousands.
export function binomP(k, n, p0 = 0.5) {
  const lg = (x) => { // Lanczos log-gamma
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
      771.32342877765313, -176.61502916214059, 12.507343278686905,
      -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lg(1 - x);
    x -= 1; let a = c[0]; const t = x + 7.5;
    for (let i = 1; i < 9; i++) a += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  };
  const pmf = (i) => Math.exp(lg(n + 1) - lg(i + 1) - lg(n - i + 1) +
    i * Math.log(p0) + (n - i) * Math.log(1 - p0));
  const pk = pmf(k); let s = 0;
  for (let i = 0; i <= n; i++) { const pi = pmf(i); if (pi <= pk * (1 + 1e-9)) s += pi; }
  return Math.min(1, s);
}
// Verdict wording is deliberately bounded: a CI covering 0.5 does
// not prove p=0.5 exactly, it bounds any skew to the CI width.
export function skewVerdict(k, n) {
  const w = wilson(k, n), p = binomP(k, n);
  const covers = w.lo <= 0.5 && w.hi >= 0.5;
  return { k, n, rate: w.p, lo: w.lo, hi: w.hi, pValue: p, coversHalf: covers,
    label: covers
      ? `no detectable reveal skew: ${k}/${n} = ${(w.p * 100).toFixed(1)}%, ` +
        `95% CI ${(w.lo * 100).toFixed(1)}–${(w.hi * 100).toFixed(1)} covers 50% ` +
        `(exact binomial p=${p.toFixed(3)}); any true skew is bounded by that interval`
      : `reveal skew detected: ${k}/${n} = ${(w.p * 100).toFixed(1)}%, ` +
        `95% CI ${(w.lo * 100).toFixed(1)}–${(w.hi * 100).toFixed(1)} excludes 50% ` +
        `(exact binomial p=${p.toFixed(3)})` };
}
