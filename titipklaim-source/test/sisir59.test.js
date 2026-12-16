// SISIR59: blocked storage must not kill boot or the post-lock success
// path. Before: 16 bare localStorage/sessionStorage sites — claim boot
// language read at module top level, removeItem after on-chain lock
// before the claim link rendered, wallet setItem before UI paint,
// loadSent/saveSent in render/success paths. Site-data blocked or a
// sandboxed iframe without allow-same-origin throws SecurityError
// synchronously on access. After: safeGet/safeSet/safeRemove never
// throw, memory fallback keeps the same-tab flow alive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStorage, safeSet } from "../web/storage.js";
import { loadClaims, saveClaims, loadSent, saveSent } from "../web/demo.js";
const idx = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const claim = readFileSync(new URL("../web/claim.html", import.meta.url), "utf8");
const demo = readFileSync(new URL("../web/demo.js", import.meta.url), "utf8");

const throwing = () => { throw new Error("SecurityError: access denied"); };
test("storage fully blocked: get/set/remove never throw, memory round-trips", () => {
  const s = createStorage({ local: { getItem: throwing, setItem: throwing, removeItem: throwing },
    session: null });
  assert.equal(s.get("local", "tk-lang"), null); // claim boot survives
  assert.equal(s.set("session", "tk-wallet", '{"secret":"S"}'), false);
  assert.equal(s.get("session", "tk-wallet"), '{"secret":"S"}');
  s.remove("session", "tk-activation-pending"); // post-lock path survives
  s.remove("session", "tk-wallet");
  assert.equal(s.get("session", "tk-wallet"), null, "removed secret must not resurrect from memory");
});
test("quota-full mid-flow: failed write shadows, later real write wins, areas separate", () => {
  const real = new Map([["k", "old"]]);
  let quota = true;
  const backend = { getItem: (k) => real.get(k) ?? null,
    setItem: (k, v) => { if (quota) throw new Error("QuotaExceededError"); real.set(k, v); },
    removeItem: (k) => real.delete(k) };
  const s = createStorage({ local: backend, session: backend });
  assert.equal(s.set("local", "k", "new"), false);
  assert.equal(s.get("local", "k"), "new", "memory shadow beats stale persisted value");
  assert.equal(s.get("session", "k"), "old", "session area has its own memory");
  quota = false;
  assert.equal(s.set("local", "k", "persisted"), true);
  assert.equal(s.get("local", "k"), "persisted");
  s.remove("local", "k");
  assert.equal(s.get("local", "k"), null);
});
test("demo loaders: corrupt/non-array storage degrades, round-trip works", () => {
  safeSet("local", "titipklaim-sent-v1", "not json{");
  assert.deepEqual(loadSent(), []);
  safeSet("local", "titipklaim-sent-v1", '{"x":1}');
  assert.deepEqual(loadSent(), []);
  saveSent([{ id: 1 }]); assert.deepEqual(loadSent(), [{ id: 1 }]);
  safeSet("local", "titipklaim-demo-v2", "broken");
  assert.deepEqual(loadClaims(), {});
  saveClaims({ 1: { status: "open" } });
  assert.equal(loadClaims()[1].status, "open");
});
test("all sites wired, 0 bare storage left, preload pinned", () => {
  for (const s of [idx, claim, demo])
    assert.ok(!/(local|session)Storage\./.test(s), "bare storage site remains");
  for (const s of [idx, claim]) {
    assert.match(s, /modulepreload" href="storage\.js"/);
    assert.match(s, /from '\.\/storage\.js'/);
  }
  assert.match(claim, /safeGet\('local','tk-lang'\)/);
  assert.match(idx, /safeRemove\('session','tk-activation-pending'\)/);
});
