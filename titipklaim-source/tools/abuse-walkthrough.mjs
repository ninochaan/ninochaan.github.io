// SISIR42 adversarial PIN/QR abuse walkthrough (panel DO-FIRST:
// fresh local walkthrough + adversarial PIN/QR cases, offline).
// Deterministic corpus over the SHIPPED pure modules: hostile-host
// pastes must yield fragment-only same-page navigation, truncated /
// oversized / homoglyph blobs must be refused with a next action,
// weak PINs refused, share text must never carry a 6-digit PIN, and
// the legit judge path (paste -> fragment -> share) is timed.
// Labelled offline module replay — not stellar-core, not RPC, not
// live network. Writes ../validation/abuse-walkthrough.json.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseClaimInput, claimFragment, rescueError }
  from "../web/rescue.js";
import { weakPinReason } from "../web/sendguard.js";
import { waClaimText } from "../web/history.js";
import { claimLink } from "../web/i18n.js";

const BLOB = "Ab3-_xY9".repeat(10); // 80-char v1 blob shape
const BLOB2 = "Zq7-_wE4".repeat(10);

export function runAbuseWalkthrough() {
  const t0 = performance.now();
  const cases = [];
  const add = (name, ok, detail) => cases.push({ name, ok: !!ok, detail });

  // Legit judge path, timed end to end.
  const legit = parseClaimInput(
    `Ada titipan: https://titipklaim.example/claim#v.7.${BLOB} ya`);
  add("legit forwarded link parses", legit && legit.claimId === 7);
  add("legit fragment is same-page only",
    claimFragment(legit) === `#v.7.${BLOB}`);
  const share = waClaimText({ amount: "25",
    link: claimLink("https://titipklaim.example/claim", "v", 7, BLOB),
    secondsLeft: 172800 });
  add("share text carries link, never a 6-digit PIN",
    share.includes(`#v.7.${BLOB}`) && !/\b\d{6}\b/.test(share));

  // Hostile host: fragment extracted, host never navigated to.
  const hostile = parseClaimInput(
    `https://evil.example/steal?next=x#v.7.${BLOB}`);
  add("hostile-host paste yields fragment only, host dropped",
    hostile && claimFragment(hostile) === `#v.7.${BLOB}`
    && !claimFragment(hostile).includes("evil"));

  // Malformed / spoofed blobs refused with a next action.
  const refused = [
    ["truncated by 1 char", `#v.7.${BLOB.slice(0, 79)}`],
    ["oversized by 1 char", `#v.7.${BLOB}A`],
    ["homoglyph tail", `#v.7.${BLOB.slice(0, 79)}а`],
    ["claimId overflow", `#v.99999999999.${BLOB}`],
    ["wrong mode letter", `#x.7.${BLOB}`],
    ["empty paste", ""],
    ["plain chat text", "halo, uangnya mana?"],
  ];
  for (const [name, input] of refused)
    add(`refused: ${name}`,
      parseClaimInput(input) === null && rescueError(input).length > 20);

  // Duplicate fragments: first wins, second cannot swap the claim.
  const dup = parseClaimInput(`#v.7.${BLOB} #v.8.${BLOB2}`);
  add("duplicate fragment: first claim wins, no swap",
    dup && dup.claimId === 7 && dup.blob === BLOB);

  // Weak PIN corpus refused; a non-obvious PIN passes the guard.
  for (const pin of ["123456", "111111", "000000", "123123",
                     "654321", "121212"])
    add(`weak PIN refused: ${pin}`, weakPinReason(pin) !== null);
  add("non-obvious PIN passes guard", weakPinReason("739201") === null);
  add("short PIN refused", weakPinReason("2580") !== null);

  const passed = cases.filter((c) => c.ok).length;
  return { surface: "offline module replay, labelled mock — not " +
      "stellar-core, not RPC, not live network",
    sisir: 42, total: cases.length, passed,
    allPass: passed === cases.length,
    walkthroughMs: Math.round((performance.now() - t0) * 100) / 100,
    judgeSteps: ["open claim page", "paste forwarded link",
      "same-page fragment set", "enter PIN sent separately", "claim"],
    cases };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = runAbuseWalkthrough();
  const out = join(dirname(fileURLToPath(import.meta.url)),
    "..", "..", "validation", "abuse-walkthrough.json");
  writeFileSync(out, JSON.stringify(r, null, 1) + "\n");
  for (const c of r.cases)
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}`);
  console.log(`abuse-walkthrough: ${r.passed}/${r.total} ` +
    `in ${r.walkthroughMs}ms (offline, labelled)`);
  process.exit(r.allPass ? 0 : 1);
}
