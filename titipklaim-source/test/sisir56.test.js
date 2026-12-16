// Sisir56: stalled network must settle. Before: loadSdk script had
// onload/onerror only (stall = pending forever, retry never ran) and
// 11 fetch/fetchImpl call sites had 0 AbortSignal (retry() only acts
// after a rejection, a hung fetch never rejects).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const stellar = readFileSync(new URL("../web/stellar.js", import.meta.url), "utf8");
const { fetchWithTimeout, SDK_LOAD_TIMEOUT_MS, FETCH_TIMEOUT_MS,
  SUBMIT_TIMEOUT_MS } = await import("../web/stellar.js");

test("hanging fetch rejects as named timeout retry() can catch", async () => {
  const hang = (url, opts) => new Promise((_, reject) =>
    opts.signal.addEventListener("abort",
      () => reject(new Error("AbortError"))));
  const t0 = Date.now();
  await assert.rejects(fetchWithTimeout("https://x", {}, 30, hang),
    /fetch timeout after 30ms/);
  assert.ok(Date.now() - t0 < 1000, "settles at the bound, not forever");
});

test("fast fetch passes through with signal; real errors untouched", async () => {
  let seen;
  const ok = async (url, opts) => { seen = opts; return { status: 200 }; };
  assert.equal((await fetchWithTimeout("https://x", { method: "GET" },
    1000, ok)).status, 200);
  assert.ok(seen.signal instanceof AbortSignal);
  await assert.rejects(
    fetchWithTimeout("https://x", {}, 1000,
      async () => { throw new Error("Horizon error 500"); }),
    /Horizon error 500/);
});

test("bounds are mobile-realistic and wired at every call site", () => {
  assert.equal(SDK_LOAD_TIMEOUT_MS, 25_000); // 838,978B SDK, slow phone
  assert.equal(FETCH_TIMEOUT_MS, 15_000);
  assert.equal(SUBMIT_TIMEOUT_MS, 30_000);
  assert.match(stellar, /SDK script load timeout/);
  assert.match(stellar, /s\.remove\(\)/);
  assert.ok(!/(?<!WithTimeout)(?<!\w)fetch\(/.test(stellar),
    "no bare unbounded fetch() left");
  // submit POST timeout -> existing ambiguous/reconcile path
  assert.match(stellar, /SUBMIT_TIMEOUT_MS, fetchImpl/);
  assert.match(stellar, /decision = "ambiguous"/);
});
