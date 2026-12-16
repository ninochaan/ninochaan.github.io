import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// SISIR54 boot resilience: module-graph failure must be visible, not
// silently dead buttons; import graph must be discoverable in <head>
// (modulepreload) instead of only after parsing to the module script.
const web = new URL("../web/", import.meta.url);
const read = (f) => readFileSync(new URL(f, web), "utf8");

test("sisir54: preload set exactly matches each page import graph", () => {
  for (const page of ["index.html", "claim.html", "proof.html"]) {
    const html = read(page);
    const imports = page === "proof.html" ? ["recount.js"]
      : [...new Set([...html.matchAll(/from\s+'\.\/([^']+)'/g)]
          .map((m) => m[1]))].sort();
    const preloads = [...html.matchAll(
      /rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(preloads, imports, page);
    // boot watchdog + preloads live in <head>, before the module script
    assert.ok(html.indexOf('src="boot.js"') < html.indexOf("</head>"), page);
    assert.ok(html.indexOf("modulepreload") <
      html.indexOf('type="module"'), page);
  }
});

test("sisir54: every page module signals ready after wiring handlers", () => {
  assert.match(read("index.html"), /batchPreview\(\);window\.__tkReady=1;/);
  assert.match(read("claim.html"), /init\(\);window\.__tkReady=1;/);
  assert.match(read("recount.js"), /typeof window!=="undefined"\)window\.__tkReady=1;\s*$/);
});

function runBoot({ ready }) {
  const timers = [], listeners = {}, appended = [];
  const btn = {};
  const document = {
    readyState: "complete",
    body: { appendChild: (d) => appended.push(d) },
    createElement: () => ({
      setAttribute() {}, style: {}, innerHTML: "",
      getElementsByTagName: () => [btn],
    }),
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
  };
  const window = {
    __tkReady: ready, document,
    setTimeout: (fn, ms) => timers.push([fn, ms]),
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    location: { reload() { window.reloaded = true; } },
  };
  vm.runInNewContext(read("boot.js"), { window, document });
  return { timers, listeners, appended, btn, window };
}

test("sisir54: watchdog banner only when module never signals ready", () => {
  const dead = runBoot({ ready: undefined });
  assert.equal(dead.timers.length, 1);
  assert.equal(dead.timers[0][1], 8000);
  dead.timers[0][0](); // 8s elapsed, module graph dead
  assert.equal(dead.appended.length, 1);
  assert.match(dead.appended[0].innerHTML, /Still loading/);
  dead.btn.onclick(); // tap-to-reload, never auto-reload
  assert.equal(dead.window.reloaded, true);

  const alive = runBoot({ ready: 1 });
  alive.timers[0][0]();
  assert.equal(alive.appended.length, 0); // slow-but-ready: no banner

  const errored = runBoot({ ready: undefined });
  errored.listeners.error(); // import 404 surfaces before the timer
  assert.equal(errored.appended.length, 1);
});

test("sisir54: boot.js stays ES5 for cheap recipient WebViews", () => {
  const src = read("boot.js");
  assert.doesNotMatch(src, /=>|\bconst\b|\blet\b|`|\?\./);
});
