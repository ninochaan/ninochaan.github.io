// SISIR45 mutation check (panel DO-FIRST sisir44): seed one bug at
// a time into a COPY of the shipped contract source and require the
// deterministic oracle (contract/tests/sisir45_mutation.rs) to kill
// it. Control (unmutated copy) must pass. A mutant that passes =
// oracle blind spot, reported as SURVIVED and exit 1 — never hidden.
// Local Soroban host, labelled NOT stellar-core/RPC/live.
//   make mutation-contract   (or: node tools/mutation-check.mjs)
import { cpSync, mkdtempSync, readFileSync, writeFileSync,
         mkdirSync, rmSync, utimesSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const contractDir = join(appRoot, "contract");
const src = readFileSync(join(contractDir, "src", "lib.rs"), "utf8");

// Each mutant: exact shipped string -> seeded bug. Pattern must
// occur exactly once or the harness refuses to run (no silent drift).
export const MUTANTS = [
  { id: "payout-skim", bug: "reveal pays amount-1",
    from: ".transfer(&env.current_contract_address(), &recipient, &c.amount);",
    to: ".transfer(&env.current_contract_address(), &recipient, &(c.amount - 1));" },
  { id: "cancel-auth-skip", bug: "anyone can cancel (sender check dropped)",
    from: 'assert!(sender == c.sender, "only the sender can cancel");',
    to: 'assert!(true, "only the sender can cancel");' },
  { id: "replay-allowed", bug: "reveal ignores terminal status",
    from: 'assert!(c.status == Status::Open, "not open");\n        assert!(secret.len()',
    to: 'assert!(true, "not open");\n        assert!(secret.len()' },
  { id: "early-refund", bug: "refund before expiry allowed",
    from: 'assert!(env.ledger().sequence() > c.expiry_ledger, "not expired yet");',
    to: 'assert!(true, "not expired yet");' },
  { id: "commit-age-zero", bug: "MIN_COMMIT_AGE 2 -> 0 (copied-secret front-run)",
    from: "const MIN_COMMIT_AGE: u32 = 2;",
    to: "const MIN_COMMIT_AGE: u32 = 0;" },
  { id: "wrong-secret-accepted", bug: "commitment check dropped in reveal",
    from: 'assert!(hash2(&env, b"titipklaim/commitment/v2:", &secret, &nonce_bytes) == c.commitment, "wrong secret");',
    to: 'assert!(true, "wrong secret");' },
  { id: "reveal-after-expiry", bug: "expiry check dropped in reveal",
    from: 'assert!(now <= c.expiry_ledger, "expired");',
    to: 'assert!(true, "expired");' },
  { id: "zero-amount-create", bug: "amount > 0 check dropped in create",
    from: 'assert!(amount > 0, "amount must be > 0");',
    to: 'assert!(true, "amount must be > 0");' },
];

function runOracle(libRs, workDir, targetDir) {
  const crateDir = join(workDir, "crate");
  rmSync(crateDir, { recursive: true, force: true });
  mkdirSync(join(crateDir, "src"), { recursive: true });
  mkdirSync(join(crateDir, "tests"), { recursive: true });
  for (const f of ["Cargo.toml", "Cargo.lock"])
    cpSync(join(contractDir, f), join(crateDir, f));
  writeFileSync(join(crateDir, "src", "lib.rs"), libRs);
  cpSync(join(contractDir, "tests", "sisir45_mutation.rs"),
         join(crateDir, "tests", "sisir45_mutation.rs"));
  const env = { ...process.env,
    PATH: join(homedir(), ".cargo", "bin") + ":" + process.env.PATH,
    CARGO_TARGET_DIR: targetDir, CARGO_TERM_COLOR: "never" };
  try {
    const out = execFileSync("rustup",
      ["run", "stable", "cargo", "test", "--offline",
       "--test", "sisir45_mutation"],
      { cwd: crateDir, env, encoding: "utf8", timeout: 600000, maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"] });
    return { pass: true, tail: out.trim().split("\n").slice(-3).join(" ") };
  } catch (e) {
    const out = `${e.stdout || ""}\n${e.stderr || ""}`;
    const failLine = out.split("\n")
      .find((l) => /panicked|assertion|FAILED|error\[/.test(l)) ||
      out.trim().split("\n").slice(-4).join(" | ");
    return { pass: false, tail: failLine.trim().slice(0, 160) };
  }
}

// NOT tmpdir(): /tmp is a 512M tmpfs in this VM and a fresh cargo
// target dir overflows it mid-compile (control FAIL, sisir45).
const workBase = join(appRoot, "..", "validation", ".sisir45-mutation-tmp");
mkdirSync(workBase, { recursive: true });
const workDir = mkdtempSync(join(workBase, "run-"));
const targetDir = join(contractDir, "target"); // deps cached; mutant
// crate rebuilds only. Fingerprint forces shipped rebuild after.
const results = [];
try {
  for (const m of MUTANTS) {
    const count = src.split(m.from).length - 1;
    if (count !== 1)
      throw new Error(`mutant ${m.id}: pattern occurs ${count}x, refusing`);
  }
  const t0 = Date.now();
  const control = runOracle(src, workDir, targetDir);
  console.log(`control (shipped contract): ${control.pass ? "PASS" : "FAIL"} ${control.tail}`);
  results.push({ id: "control", bug: "none (shipped)", killed: null,
                 oraclePass: control.pass });
  if (!control.pass) throw new Error("control failed - oracle broken");
  for (const m of MUTANTS) {
    const r = runOracle(src.replace(m.from, m.to), workDir, targetDir);
    const killed = !r.pass;
    console.log(`mutant ${m.id} (${m.bug}): ${killed ? "KILLED" : "SURVIVED"} ${r.tail}`);
    results.push({ id: m.id, bug: m.bug, killed, oraclePass: r.pass,
                   evidence: r.tail });
  }
  // Restore shipped artifact: mutant builds share contract/target
  // and cargo fingerprinting can otherwise serve the last mutant
  // to a later in-place `cargo test` (observed sisir45: zero-amount
  // mutant leaked). Touch shipped source + rebuild in place, verify.
  const now = new Date();
  utimesSync(join(contractDir, "src", "lib.rs"), now, now);
  const env = { ...process.env,
    PATH: join(homedir(), ".cargo", "bin") + ":" + process.env.PATH,
    CARGO_TERM_COLOR: "never" };
  execFileSync("rustup",
    ["run", "stable", "cargo", "test", "--offline",
     "--test", "sisir45_mutation"],
    { cwd: contractDir, env, encoding: "utf8", timeout: 600000,
      maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  console.log("shipped contract restored + in-place oracle PASS");
  const killed = results.filter((r) => r.killed).length;
  const artifact = {
    surface: "local Soroban host, shipped contract+SAC, NOT stellar-core/RPC/live network",
    sisir: 45, controlPass: true,
    mutants: MUTANTS.length, killed, survived: MUTANTS.length - killed,
    mutationScore: killed / MUTANTS.length,
    oracle: "contract/tests/sisir45_mutation.rs (4 deterministic guard scenarios, exact balances)",
    results, runtimeSeconds: Math.round((Date.now() - t0) / 1000),
    command: "make mutation-contract (node tools/mutation-check.mjs)",
    note: "Seeded bugs in a COPY of src/lib.rs; shipped source untouched. " +
          "Killed = oracle test fails on the mutant. Not live network.",
  };
  const outPath = join(appRoot, "..", "validation",
                       "sisir45-mutation-results.json");
  writeFileSync(outPath, JSON.stringify(artifact, null, 1) + "\n");
  console.log(`mutation score ${killed}/${MUTANTS.length} killed, ` +
              `${artifact.survived} survived, ${artifact.runtimeSeconds}s`);
  console.log(killed === MUTANTS.length
    ? "MUTATION REPLAY PASS" : "MUTATION SURVIVORS PRESENT");
  process.exit(killed === MUTANTS.length ? 0 : 1);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
