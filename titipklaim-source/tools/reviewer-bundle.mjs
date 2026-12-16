// SISIR46 reviewer self-run bundle (panel DO-FIRST sisir45,
// unanimous: "checksummed reviewer bundle, verify extract-and-run
// in clean room"). Builds a local tar.gz a reviewer can extract
// and run WITHOUT the working tree: app/ + validation records +
// SHA256SUMS + REVIEWER.md, secret-scanned, then verified by
// extracting it fresh, checking every checksum, proving a
// one-byte tamper is detected, and running the JS suite +
// judge-verify + label gate inside the extract (proxy env
// scrubbed). This is a LOCAL bundle only - NOT published, no
// repo/URL/video; publishing stays owner-gated. Surfaces inside
// keep their labels: mock/simulated replays are labelled mock,
// contract proofs run on the local Soroban host, NOT
// stellar-core/RPC/live network.
// Artifact: validation/sisir46-reviewer-bundle.json (the copy
// inside the bundle is marked provisional - it predates the
// extract-and-run results recorded in the lane copy).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const LANE = join(APP, "..");
export const BUNDLE_NAME = "titipklaim-reviewer-bundle.tar.gz";
const SKIP = [/contract\/target\//, /node_modules\//, /\.DS_Store$/,
  /\.log$/, /__pycache__\//, /validation\/screenshots\//,
  new RegExp(BUNDLE_NAME.replace(/\./g, "\\.") + "$")];

export function bundlePlan() {
  return { bundle: BUNDLE_NAME,
    includes: ["app/", "validation/*.json|md|mjs records",
      "SHA256SUMS", "REVIEWER.md"],
    excludes: ["app/contract/target", "node_modules", "*.log",
      "validation screenshots", "the bundle itself"],
    reviewerRuns: ["sha256sum -c SHA256SUMS", "node --test (app/)",
      "node tools/judge-verify.mjs", "node tools/label-gate.mjs"],
    surface: "local bundle only, NOT published; mock/simulated " +
      "surfaces labelled; contract proofs local Soroban host, " +
      "NOT stellar-core/RPC/live network" };
}

function collect(base, prefix) {
  const out = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = prefix + relative(base, p);
      if (SKIP.some((r) => r.test(rel + (e.isDirectory() ? "/" : ""))))
        continue;
      if (e.isDirectory()) walk(p);
      else out.push({ src: p, rel });
    }
  })(base);
  return out;
}

const SECRET = [
  { name: "stellar-secret-seed", re: /\bS[A-Z2-7]{55}\b/ },
  { name: "private-key-block",
    re: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/ },
  { name: "api-key-assignment",
    re: /(api[_-]?key|secret|token|password)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/i },
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t0 = Date.now();
  const stage = mkdtempSync(join(tmpdir(), "titipklaim-bundle-"));
  const root = join(stage, "titipklaim-reviewer-bundle");
  mkdirSync(root, { recursive: true });
  const files = [...collect(APP, "app/"),
    ...collect(join(LANE, "validation"), "validation/")
      .filter((f) => /\.(json|md|mjs)$/.test(f.rel))];
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  // Secret scan before anything is packed (same patterns + the one
  // labelled testnet faucet exception as publish-pack).
  const hits = [], labelled = [];
  for (const f of files) {
    if (/\.(png|jpg|wasm)$/.test(f.rel) ||
        f.rel.includes("web/vendor/")) continue;
    const text = readFileSync(f.src, "utf8");
    for (const s of SECRET) if (s.re.test(text)) {
      if (f.rel === "app/web/stellar.js" &&
          /LABELLED testnet/.test(text))
        labelled.push(`${f.rel}: ${s.name} (labelled testnet faucet, allowed)`);
      else hits.push(`${f.rel}: ${s.name}`);
    }
  }
  if (hits.length) {
    console.log("reviewer-bundle: SECRET HITS, refusing to pack");
    console.log(hits.join("\n"));
    process.exit(1);
  }
  for (const f of files) {
    mkdirSync(dirname(join(root, f.rel)), { recursive: true });
    cpSync(f.src, join(root, f.rel));
  }
  const reviewerMd = [
    "# TitipKlaim reviewer bundle (sisir46)",
    "",
    "Local self-run bundle - NOT published. No public repo/URL/video",
    "yet (owner-gated). Everything below runs offline.",
    "",
    "## Verify integrity first",
    "    sha256sum -c SHA256SUMS",
    "Every file must report OK. Any edited byte fails its line.",
    "",
    "## Run the proofs (Node >= 20)",
    "    cd app",
    "    node --test                    # JS suite",
    "    node tools/judge-verify.mjs    # claim-vs-file checks",
    "    node tools/label-gate.mjs      # simulated/mock label gate",
    "    node tools/prove.mjs           # one-command prove",
    "",
    "## Optional, needs Rust",
    "    make mutation-contract   # 8 seeded mutants vs oracle,",
    "                             # local Soroban host, NOT live",
    "    make abuse-contract      # 210 attacks refused, local host",
    "    make seqfuzz-contract    # stateful sequence fuzz, local host",
    "    make interleave-contract # recovery interleaving fuzz (sisir49),",
    "                             # local host; expect transcript-hash",
    "                             # fnv1a64=c153fbbeaf1cd7de",
    "                             # transcript-sha256=dd9958a93319191a21d75e5d7f17d2492e8f313e2b53d9446bb902d2d63eaf8f",
    "    make race-regression-contract # attacker-first loss boundary",
    "                             # (sisir50), local host; expect",
    "                             # transcript-hash fnv1a64=a6776e872a228688",
    "                             # transcript-sha256=b152bcaced0e3766f9d89cdfca9a84a87e78ee4c54969ec9d1cc51a0107735fc",
    "",
    "## Honest labels",
    "- Mock/simulated replays are labelled mock/simulated in place;",
    "  they are NOT stellar-core, NOT an RPC server, NOT live network.",
    "- Contract proofs run the shipped contract on the local Soroban",
    "  host - not stellar-core/RPC/live network.",
    "- One labelled exception ships in web/stellar.js: a worthless",
    "  testnet-only faucet issuer key, labelled in the source.",
    "  Secret scan of this bundle: 0 unlabelled hits.",
    "- validation/sisir46-reviewer-bundle.json inside this bundle is",
    "  marked provisional (written before extract-and-run); the lane",
    "  copy records the extraction results.",
    "",
  ].join("\n");
  writeFileSync(join(root, "REVIEWER.md"), reviewerMd);
  const provisional = {
    generatedAt: new Date().toISOString(), provisional: true,
    bundle: BUNDLE_NAME, files: files.length + 2,
    secretHits: hits, labelledTestnetKeys: labelled,
    surface: bundlePlan().surface };
  mkdirSync(join(root, "validation"), { recursive: true });
  writeFileSync(join(root,
    "validation/sisir46-reviewer-bundle.json"),
    JSON.stringify(provisional, null, 2));
  // SHA256SUMS over everything except itself.
  const packed = [...files.map((f) => f.rel), "REVIEWER.md",
    "validation/sisir46-reviewer-bundle.json"].sort();
  const sums = packed.map((rel) => {
    const h = createHash("sha256")
      .update(readFileSync(join(root, rel))).digest("hex");
    return `${h}  ${rel}`;
  });
  writeFileSync(join(root, "SHA256SUMS"), sums.join("\n") + "\n");
  const tarPath = join(LANE, "validation", BUNDLE_NAME);
  const tar = spawnSync("tar",
    ["--sort=name", "--owner=0", "--group=0", "--numeric-owner",
     "-czf", tarPath, "-C", stage, "titipklaim-reviewer-bundle"],
    { encoding: "utf8" });
  if (tar.status !== 0) {
    console.log("reviewer-bundle: tar failed", tar.stderr);
    process.exit(1);
  }
  const tarBytes = statSync(tarPath).size;
  const tarSha = createHash("sha256")
    .update(readFileSync(tarPath)).digest("hex");
  // Extract fresh and verify like a reviewer would.
  const extract = mkdtempSync(join(tmpdir(), "titipklaim-extract-"));
  const untar = spawnSync("tar", ["-xzf", tarPath, "-C", extract],
    { encoding: "utf8" });
  const exRoot = join(extract, "titipklaim-reviewer-bundle");
  const env = { ...process.env, HOME: extract };
  for (const k of ["http_proxy", "https_proxy", "HTTP_PROXY",
                   "HTTPS_PROXY"]) delete env[k];
  const run = (cmd, args, cwd) => {
    const r = spawnSync(cmd, args,
      { cwd, encoding: "utf8", timeout: 600_000, env });
    return { status: r.status,
      out: (r.stdout || "") + (r.stderr || "") };
  };
  const sumCheck = run("sha256sum", ["-c", "SHA256SUMS"], exRoot);
  const sumsOk = (sumCheck.out.match(/: OK/g) || []).length;
  // One-byte tamper must be caught, then restored.
  const victim = join(exRoot, "app/README.md");
  const orig = readFileSync(victim);
  const tampered = Buffer.from(orig);
  tampered[10] = tampered[10] ^ 1;
  writeFileSync(victim, tampered);
  const tamperCheck = run("sha256sum", ["-c", "SHA256SUMS"], exRoot);
  const tamperDetected = tamperCheck.status !== 0 &&
    /app\/README\.md: FAILED/.test(tamperCheck.out);
  writeFileSync(victim, orig);
  // Regenerate prove artifacts inside the extract first (16 Dec
  // publish freeze): a packed prove-artifact from the lane can be
  // stale/FAIL and would fail extract tests+judge circularly; a
  // reviewer runs prove themselves, so the extract does too.
  const prove = run("node", ["tools/prove.mjs"], join(exRoot, "app"));
  const tests = run("node", ["--test"], join(exRoot, "app"));
  const testPass = +(tests.out.match(/(?:#|ℹ) pass (\d+)/) || [])[1] || 0;
  const testFail = +(tests.out.match(/(?:#|ℹ) fail (\d+)/) || [])[1] || 0;
  const verify = run("node", ["tools/judge-verify.mjs"],
    join(exRoot, "app"));
  const verifyPass = +(verify.out.match(/judge-verify: (\d+) PASS/)
    || [])[1] || 0;
  const gate = run("node", ["tools/label-gate.mjs"],
    join(exRoot, "app"));
  const gateLine = (gate.out.match(/label-gate:.*/) || [""])[0];
  const ok = untar.status === 0 && sumCheck.status === 0 &&
    sumsOk === packed.length && tamperDetected &&
    prove.status === 0 && /prove: ALL PASS/.test(prove.out) &&
    tests.status === 0 && testFail === 0 && verify.status === 0 &&
    gate.status === 0;
  const result = {
    generatedAt: new Date().toISOString(), provisional: false,
    bundle: BUNDLE_NAME, bundleBytes: tarBytes, bundleSha256: tarSha,
    files: packed.length + 1, packedFiles: packed.length,
    secretHits: hits, labelledTestnetKeys: labelled,
    extract: { checksumsOk: sumsOk, checksumsTotal: packed.length,
      tamperDetected, jsTestsPass: testPass, jsTestsFail: testFail,
      judgeVerifyPass: verifyPass, labelGate: gateLine,
      proveRegenerated: prove.status === 0 },
    secs: +((Date.now() - t0) / 1000).toFixed(1),
    surface: bundlePlan().surface, allPass: ok };
  writeFileSync(join(LANE,
    "validation/sisir46-reviewer-bundle.json"),
    JSON.stringify(result, null, 2));
  console.log(`reviewer-bundle: ${ok ? "PASS" : "FAIL"} ` +
    `${result.files} files tar ${(tarBytes / 1048576).toFixed(2)}MB ` +
    `sha256 ${tarSha.slice(0, 12)} checksums ${sumsOk}/` +
    `${packed.length} tamper-detected=${tamperDetected} ` +
    `extract tests ${testPass} pass/${testFail} fail ` +
    `judge-verify ${verifyPass} PASS gate[${gateLine}] ` +
    `${result.secs}s`);
  rmSync(stage, { recursive: true, force: true });
  rmSync(extract, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}
