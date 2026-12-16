// SISIR41 clean-room prove (panel DO-FIRST sisir40, sol leg):
// re-run `make prove` from a FRESH copy with no prove artifact and
// no sisir38/39 replay records, scrubbed env (no proxy, fresh HOME),
// then compare counts + judge-surface hashes against the source.
// Historical validation records are copied as hash-pinned inputs
// (judge-verify reads them); everything prove regenerates starts
// absent, so a stale/hand-edited record cannot carry the result.
// Offline, local mock replays labelled — NOT stellar-core/RPC/live.
// No publish, no submit. Artifact: validation/cleanroom-artifact.json
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const LANE = join(APP, "..");
const sha = (p) => existsSync(p)
  ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;

// Files that must start ABSENT in the clean room: prove regenerates
// every one of them. Exported for tests.
export const REGENERATED = [
  "validation/prove-artifact.json",
  "validation/prove-summary.md",
  "validation/sisir38-submit-guard-results.json",
  "validation/sisir39-exhaustion-results.json",
  "validation/cleanroom-artifact.json",
];
// Judge-facing surfaces whose hashes must match source == clean room.
export const HASHED = ["app/README.md", "app/web/proof.html",
  "app/contract/tests/sisir49_interleave.rs",
  "app/contract/tests/sisir50_race_regression.rs",
  "app/web/index.html", "app/web/claim.html",
  "app/tools/label-gate.mjs", "app/tools/prove.mjs",
  "app/tools/cleanroom-prove.mjs", "app/tools/judge-verify.mjs",
  "app/Makefile", "app/package.json"];

export function cleanroomPlan() {
  return { regenerated: REGENERATED, hashed: HASHED,
    excludes: ["app/contract/target",
      "app/node_modules", ...REGENERATED],
    envScrubbed: ["http_proxy", "https_proxy", "HTTP_PROXY",
      "HTTPS_PROXY", "TITIPKLAIM_PROVE_BOOTSTRAP"] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t0 = Date.now();
  const room = mkdtempSync(join(tmpdir(), "titipklaim-cleanroom-"));
  const skip = (src) => {
    const rel = src.slice(LANE.length + 1);
    return rel.startsWith("app/contract/target") ||
      rel.startsWith("app/node_modules") ||
      rel.startsWith("panel-") || REGENERATED.includes(rel) ||
      (rel.startsWith("validation/") && /\.(png|log)$/.test(rel));
  };
  cpSync(join(LANE, "app"), join(room, "app"),
    { recursive: true, filter: (s) => !skip(s) });
  cpSync(join(LANE, "validation"), join(room, "validation"),
    { recursive: true, filter: (s) => !skip(s) });
  const absentBefore = REGENERATED.filter((f) =>
    !existsSync(join(room, f)));
  const env = { ...process.env, HOME: room,
    TITIPKLAIM_CLEANROOM: "1" };
  for (const k of cleanroomPlan().envScrubbed) delete env[k];
  const r = spawnSync("node", ["tools/prove.mjs"],
    { cwd: join(room, "app"), encoding: "utf8",
      timeout: 600_000, env });
  const out = (r.stdout || "") + (r.stderr || "");
  process.stdout.write(out);
  let artifact = null;
  try { artifact = JSON.parse(readFileSync(
    join(room, "validation/prove-artifact.json"), "utf8")); }
  catch { /* reported below */ }
  const hashMatch = HASHED.map((f) => ({ file: f,
    source: sha(join(LANE, f)), cleanroom: sha(join(room, f)),
    match: sha(join(LANE, f)) === sha(join(room, f)) }));
  const regeneratedPresent = REGENERATED.slice(0, 4)
    .filter((f) => existsSync(join(room, f)));
  const counts = artifact ? Object.fromEntries(artifact.steps
    .map((s) => [s.name, s.counts])) : null;
  const ok = r.status === 0 && !!artifact && artifact.allPass &&
    absentBefore.length === REGENERATED.length &&
    regeneratedPresent.length === 4 &&
    hashMatch.every((h) => h.match);
  const result = {
    generatedAt: new Date().toISOString(),
    surface: "offline clean-room re-execution in a fresh temp copy; " +
      "sisir38/39 replays are labelled mock Horizon, NOT " +
      "stellar-core/RPC/live; no network, proxy env scrubbed",
    node: process.version, secs: +((Date.now() - t0) / 1000).toFixed(1),
    absentBefore, regeneratedPresent, counts,
    steps: artifact ? artifact.steps.map((s) =>
      ({ name: s.name, ok: s.ok, counts: s.counts })) : [],
    hashMatch, allPass: ok,
  };
  writeFileSync(join(LANE, "validation/cleanroom-artifact.json"),
    JSON.stringify(result, null, 2));
  console.log(`cleanroom-prove: ${ok ? "PASS" : "FAIL"} ` +
    `${result.secs}s absent-before ${absentBefore.length}/` +
    `${REGENERATED.length} regenerated ` +
    `${regeneratedPresent.length}/4 hashes ` +
    `${hashMatch.filter((h) => h.match).length}/${HASHED.length}`);
  rmSync(room, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}
