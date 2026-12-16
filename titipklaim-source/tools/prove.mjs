// SISIR40 one-command prove (panel DO-FIRST sisir39): `make prove`
// or `npm run prove` re-executes the evidence instead of trusting
// stale result files, then emits ONE CI artifact a judge can diff.
// Steps, in order: sisir38 replay regenerated (47 checks) ->
// sisir39 replay regenerated (44 checks) -> label gate on the FRESH
// records (simulated/mock can never read as live; sisir41 reorder
// so prove also passes clean-room with records absent) -> full JS
// suite -> judge-verify reading
// the FRESH records. Result-file hashes before/after regeneration
// are recorded, so a hand-edited "pass" record shows as drift and
// is overwritten by the re-run. Artifact: validation/prove-artifact
// .json + prove-summary.md. Exit 1 if any step fails. Offline:
// mock replays are local and labelled (see label gate); no network,
// no publish, no submit.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const LANE = join(APP, "..");
const sha = (p) => existsSync(p)
  ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;
const RECORDS = ["sisir38-submit-guard-results.json",
  "sisir39-exhaustion-results.json"];
const HASHED = ["README.md", "web/proof.html", "web/index.html",
  "web/claim.html", "tools/label-gate.mjs", "tools/prove.mjs",
  "tools/judge-verify.mjs", "Makefile", "package.json"];

const before = Object.fromEntries(RECORDS.map((f) =>
  [f, sha(join(LANE, "validation", f))]));

const STEPS = [
  { name: "sisir38-replay", cmd: ["node", "validation/sisir38-submit-guard.mjs"],
    cwd: LANE, parse: (o) => { const m = o.match(/(\d+)\/(\d+) checks/);
      return m && { pass: +m[1], total: +m[2] }; } },
  { name: "sisir39-replay", cmd: ["node", "validation/sisir39-exhaustion.mjs"],
    cwd: LANE, parse: (o) => { const m = o.match(/(\d+)\/(\d+) checks/);
      return m && { pass: +m[1], total: +m[2] }; } },
  { name: "label-gate", cmd: ["node", "tools/label-gate.mjs"], cwd: APP,
    parse: (o) => { const m = o.match(/(\d+) blocks \((\d+) simulated\/mock\), (\d+) named sections, (\d+) records, (\d+) violations/);
      return m && { blocks: +m[1], mockyBlocks: +m[2],
        sections: +m[3], records: +m[4], violations: +m[5] }; } },
  { name: "js-suite", cmd: ["node", "--test"], cwd: APP,
    parse: (o) => { const p = o.match(/[#\u2139] pass (\d+)/),
        f = o.match(/[#\u2139] fail (\d+)/),
        t = o.match(/[#\u2139] tests (\d+)/);
      return p && { pass: +p[1], fail: f ? +f[1] : null,
        total: t ? +t[1] : null }; } },
  { name: "judge-verify", cmd: ["node", "tools/judge-verify.mjs"], cwd: APP,
    parse: (o) => { const m = o.match(/judge-verify: (\d+) PASS, (\d+) FAIL/);
      return m && { pass: +m[1], fail: +m[2] }; } },
];

const steps = [];
for (const s of STEPS) {
  const t0 = Date.now();
  const r = spawnSync(s.cmd[0], s.cmd.slice(1),
    { cwd: s.cwd, encoding: "utf8", timeout: 600_000,
      env: (s.name === "judge-verify" || s.name === "js-suite")
        ? { ...process.env, TITIPKLAIM_PROVE_BOOTSTRAP: "1" }
        : process.env });
  const out = (r.stdout || "") + (r.stderr || "");
  const counts = s.parse(out) || null;
  const ok = r.status === 0 && counts !== null &&
    (counts.fail === undefined || counts.fail === 0) &&
    (counts.violations === undefined || counts.violations === 0);
  steps.push({ name: s.name, command: s.cmd.join(" "),
    exit: r.status, secs: +((Date.now() - t0) / 1000).toFixed(1),
    counts, ok, tail: out.trim().split("\n").slice(-3) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${s.name}  ` +
    `${JSON.stringify(counts)}  ${steps.at(-1).secs}s`);
  if (!ok) console.log(out.slice(-2000));
}

const after = Object.fromEntries(RECORDS.map((f) =>
  [f, sha(join(LANE, "validation", f))]));
const drift = RECORDS.filter((f) => before[f] !== after[f]);
function writeArtifact() {
const artifact = {
  generatedAt: new Date().toISOString(),
  surface: "offline local re-execution; sisir38/39 replays are " +
    "labelled mock Horizon, NOT stellar-core/RPC/live; no network",
  allPass: steps.every((s) => s.ok),
  steps,
  recordDriftOnRegen: drift,
  hashes: Object.fromEntries(HASHED.map((f) => [f, sha(join(APP, f))])),
  recordHashes: after,
};
const outJson = join(LANE, "validation", "prove-artifact.json");
const outMd = join(LANE, "validation", "prove-summary.md");
writeFileSync(outJson, JSON.stringify(artifact, null, 2));
writeFileSync(outMd, [
  "# TitipKlaim prove artifact (sisir40)",
  `Generated ${artifact.generatedAt} by \`make prove\` — offline, ` +
    "mock replays labelled, not live network.",
  "",
  ...steps.map((s) => `- ${s.ok ? "PASS" : "FAIL"} ${s.name}: ` +
    `${JSON.stringify(s.counts)} (${s.secs}s, \`${s.command}\`)`),
  `- record drift on regeneration: ${drift.length ? drift.join(", ") : "none"}`,
  `- allPass: ${artifact.allPass}`,
  "",
].join("\n"));
return artifact;
}
let artifact = writeArtifact();
// Confirmation: judge-verify must also pass reading the artifact
// just written (its sisir40 check), then the artifact is rewritten
// including this step — no stale-artifact bootstrap hole.
{
  const t0 = Date.now();
  const r = spawnSync("node", ["tools/judge-verify.mjs"],
    { cwd: APP, encoding: "utf8", timeout: 600_000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = out.match(/judge-verify: (\d+) PASS, (\d+) FAIL/);
  const counts = m && { pass: +m[1], fail: +m[2] };
  const ok = r.status === 0 && counts && counts.fail === 0;
  steps.push({ name: "judge-verify-on-artifact",
    command: "node tools/judge-verify.mjs", exit: r.status,
    secs: +((Date.now() - t0) / 1000).toFixed(1), counts, ok,
    tail: out.trim().split("\n").slice(-3) });
  console.log(`${ok ? "PASS" : "FAIL"}  judge-verify-on-artifact  ` +
    `${JSON.stringify(counts)}`);
  if (!ok) console.log(out.slice(-2000));
  artifact = writeArtifact();
}
console.log(`prove: ${artifact.allPass ? "ALL PASS" : "FAIL"} -> ` +
  "validation/prove-artifact.json + prove-summary.md" +
  (drift.length ? ` (drift regenerated: ${drift.join(", ")})` : ""));
process.exit(artifact.allPass ? 0 : 1);
