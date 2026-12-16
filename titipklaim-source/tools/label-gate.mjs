// SISIR40 label gate: simulated/mock evidence must never read as live.
// Machine-checked over every judge-facing surface (README, proof,
// sender, claim pages) + the validation result records they cite.
// A block that mentions a simulated/mock surface must carry its
// qualifier in the SAME block; a simulated/mock claim paired with an
// un-negated "live" fails; named sections (sisir34/36/37/38/39/40)
// must keep their labels; result JSON must declare its surface.
// Pure functions exported for tests; CLI exits 1 on any violation.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const SURFACES = ["README.md", "web/proof.html",
  "web/index.html", "web/claim.html"];

// Split a surface into judge-readable blocks: HTML paragraphs/list
// items/sections, Markdown paragraphs. Tags stripped, ws collapsed.
export function blocksOf(text) {
  const html = /<(p|li|section|div|h[1-6])[\s>]/i.test(text);
  const raw = html
    ? text.split(/<\/(?:p|li|section|div|h[1-6])>/i)
    : text.split(/\n\s*\n/);
  return raw.map((b) => b.replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ").trim()).filter((b) => b.length > 20);
}

const MOCKY = /\b(simulat\w*|mock)\b/i;
const QUALIFIER = /(simulat\w*|mock|offline|labelled|labeled|not live|not-live|not stellar-core|not an rpc|not a simulated|demo)/i;
const LIVE_CLAIM = /\blive (network|testnet|surge|congestion|chain)\b|\bon (the )?live\b|\blive-network\b/i;
const LIVE_NEGATED = /(not|never|no|isn't|is not)[^.]{0,40}\blive\b|\blive\b[^.]{0,20}(not claimed|roadmap)/i;

// Forbidden unqualified claims anywhere judge-facing.
export const FORBIDDEN = [
  { name: "live surge/congestion claimed", re: /\blive (surge|congestion)\b/i },
  { name: "mainnet live/ready claimed",
    re: /\bmainnet (is )?(live|ready|deployed|launched)\b|\blive on mainnet\b/i },
  { name: "production-ready claimed", re: /\bproduction[- ]ready\b/i },
  { name: "real funds claimed",
    re: /\breal funds\b(?![^.]{0,30}(no|not|never))/i,
    allow: /(no|not|never)[^.]{0,30}real funds/i },
];

// Named proof sections and the label tokens each must keep.
export const REQUIRED = [
  { id: "sisir34", find: /Surge stress \(sisir34/i,
    needs: [/simulated/i], why: "simulated congestion" },
  { id: "sisir36", find: /Mixed-sequence fuzz \(sisir36\)/i,
    needs: [/simulated ledger/i], why: "simulated ledger" },
  { id: "sisir37", find: /Mixed-fault replay on the real contract \(sisir37\)/i,
    needs: [/not live network/i, /local Soroban host/i],
    why: "local host, not live" },
  { id: "sisir38", find: /Sequence-conflict \+ ambiguous-timeout guard \(sisir38\)/i,
    needs: [/labelled mock/i, /not live network/i], why: "labelled mock" },
  { id: "sisir39", find: /Exhaustion \+ recovery guard \(sisir39\)/i,
    needs: [/labelled mock/i, /not\s+live network/i], why: "labelled mock" },
  { id: "sisir40", find: /One-command prove \+ label gate \(sisir40\)/i,
    needs: [/make prove/i, /label gate/i], why: "prove + gate named" },
  { id: "sisir41", find: /Clean-room prove \(sisir41\)/i,
    needs: [/clean-room/i, /not stellar-core/i],
    why: "clean-room, not stellar-core" },
  { id: "sisir42", find: /Adversarial PIN\/QR abuse walkthrough \(sisir42\)/i,
    needs: [/labelled mock/i, /not\s+live network/i],
    why: "abuse walkthrough labelled mock" },
  { id: "sisir43", find: /Contract-level abuse execution \(sisir43\)/i,
    needs: [/local Soroban host/i, /not\s+live network/i],
    why: "contract abuse local host, not live" },
  { id: "sisir44", find: /Stateful sequence fuzzing \(sisir44\)/i,
    needs: [/local Soroban host/i, /not\s+live network/i],
    why: "seqfuzz local host, not live" },
  { id: "sisir45", find: /Mutation testing \(sisir45\)/i,
    needs: [/local Soroban host/i, /not\s+live network/i],
    why: "mutation local host, not live" },
  { id: "sisir46", find: /Reviewer self-run bundle \(sisir46\)/i,
    needs: [/not published/i, /sha256sum/i, /not\s+live network/i],
    why: "bundle local only, checksummed, not live" },
  { id: "sisir47", find: /PIN-loss \/ copied-QR recovery \(sisir47\)/i,
    needs: [/labelled mock/i, /not\s+live network/i, /stop guessing/i],
    why: "pin-loss route labelled mock, not live" },
  { id: "sisir48", find: /Recovery race proven on the local contract/i,
    needs: [/labelled mock/i, /not\s+live network/i, /stale/i, /grief-lock/i],
    why: "recovery race local host, stale QR + grief-lock named, not live" },
  { id: "sisir49", find: /Recovery interleavings fuzzed across/i,
    needs: [/labelled mock/i, /not\s+live network/i, /stale/i,
            /threat boundary/i, /make interleave-contract/i],
    why: "interleaving fuzz local host, threat boundary named, not live" },
  { id: "sisir50", find: /Attacker-first loss boundary pinned/i,
    needs: [/labelled mock/i, /not\s+live network/i, /max loss/i,
            /transcript-hash/i, /make race-regression-contract/i,
            /transcript-sha256/i],
    why: "race regression local host, loss boundary + transcript hash, not live" },
];

// Result records: surface declaration each must carry.
export const RECORDS = [
  { file: "sisir34-surge-results.json",
    ok: (r) => r.simulatedCongestion === true &&
      /NOT live/i.test(r.note || ""), why: "simulatedCongestion+NOT live" },
  { file: "sisir36-mixed-fuzz-results.json",
    ok: (r) => r.simulatedLedger === true, why: "simulatedLedger" },
  { file: "sisir37-mixed-fault-results.json",
    ok: (r) => /NOT live network/i.test(r.surface || ""),
    why: "surface NOT live" },
  { file: "sisir38-submit-guard-results.json",
    ok: (r) => /MOCK/i.test(r.surface || "") &&
      /NOT live network/i.test(r.surface || ""), why: "mock NOT live" },
  { file: "sisir39-exhaustion-results.json",
    ok: (r) => /MOCK/i.test(r.surface || "") &&
      /NOT live network/i.test(r.surface || ""), why: "mock NOT live" },
];

// surfaces: {name: text}; records: {file: parsed|null}
export function labelGate(surfaces, records = {}) {
  const violations = [];
  let blocks = 0, mockyBlocks = 0;
  for (const [name, text] of Object.entries(surfaces)) {
    for (const b of blocksOf(text)) {
      blocks++;
      if (MOCKY.test(b)) {
        mockyBlocks++;
        if (!QUALIFIER.test(b))
          violations.push(`${name}: simulated/mock block without ` +
            `qualifier: "${b.slice(0, 90)}..."`);
        if (LIVE_CLAIM.test(b) && !LIVE_NEGATED.test(b))
          violations.push(`${name}: simulated/mock block claims ` +
            `live un-negated: "${b.slice(0, 90)}..."`);
      }
      for (const f of FORBIDDEN)
        if (f.re.test(b) && !(f.allow && f.allow.test(b)))
          violations.push(`${name}: forbidden claim (${f.name}): ` +
            `"${b.slice(0, 90)}..."`);
    }
  }
  const proof = surfaces["web/proof.html"] || "";
  const proofBlocks = blocksOf(proof);
  for (const req of REQUIRED) {
    const block = proofBlocks.find((b) => req.find.test(b));
    if (!block) { violations.push(`proof: ${req.id} section missing`); continue; }
    for (const need of req.needs)
      if (!need.test(block))
        violations.push(`proof: ${req.id} label lost (${req.why}, ` +
          `missing ${need})`);
  }
  for (const rec of RECORDS) {
    const r = records[rec.file];
    if (r == null) { violations.push(`record ${rec.file} missing`); continue; }
    if (!rec.ok(r))
      violations.push(`record ${rec.file}: surface label lost (${rec.why})`);
  }
  return { pass: violations.length === 0, violations,
    blocks, mockyBlocks,
    required: REQUIRED.length, records: RECORDS.length };
}

export function loadGateInputs(appRoot) {
  const surfaces = {};
  for (const s of SURFACES)
    surfaces[s] = readFileSync(join(appRoot, s), "utf8");
  const records = {};
  for (const rec of RECORDS) {
    const p = join(appRoot, "..", "validation", rec.file);
    records[rec.file] = existsSync(p)
      ? JSON.parse(readFileSync(p, "utf8")) : null;
  }
  return { surfaces, records };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const { surfaces, records } = loadGateInputs(appRoot);
  const r = labelGate(surfaces, records);
  console.log(`label-gate: ${r.blocks} blocks (${r.mockyBlocks} ` +
    `simulated/mock), ${r.required} named sections, ` +
    `${r.records} records, ${r.violations.length} violations`);
  for (const v of r.violations) console.log(`FAIL  ${v}`);
  console.log(r.pass ? "label-gate PASS" : "label-gate FAIL");
  process.exit(r.pass ? 0 : 1);
}
