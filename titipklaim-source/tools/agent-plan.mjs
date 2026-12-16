#!/usr/bin/env node
// Agent CLI: propose a TitipKlaim distribution, get a policy-checked JSON
// plan back. Dry-run only — this tool cannot fund anything and holds no
// keys or claim codes. A human approves by funding the plan in the web UI.
//
//   node tools/agent-plan.mjs recipients.csv --balance 100 --budget-cap 60
//   cat recipients.csv | node tools/agent-plan.mjs - --expiry-hours 48
// Exit 0 = plan ok, 2 = policy violations (JSON still printed), 1 = usage.
import { readFileSync } from "node:fs";
import { buildAgentPlan } from "../web/agent.js";

const args = process.argv.slice(2);
const opts = {};
let file = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--balance") opts.balanceXlm = args[++i];
  else if (a === "--budget-cap") opts.budgetCapXlm = args[++i];
  else if (a === "--per-envelope-cap") opts.perEnvelopeCapXlm = args[++i];
  else if (a === "--expiry-hours") opts.expiryHours = Number(args[++i]);
  else if (!a.startsWith("--") && file === null) file = a;
  else { console.error(`unknown argument: ${a}`); process.exit(1); }
}
if (file === null) {
  console.error("usage: agent-plan.mjs <recipients.csv|-> [--balance XLM] [--budget-cap XLM] [--per-envelope-cap XLM] [--expiry-hours N]");
  process.exit(1);
}
const text = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
const plan = buildAgentPlan(text, opts);
console.log(JSON.stringify(plan, null, 2));
process.exit(plan.ok ? 0 : 2);
