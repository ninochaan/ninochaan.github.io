// Destination preflight: the recipient this product is for has NO wallet,
// and on Stellar a fresh G... address does not exist until it holds the
// base reserve (0.5 XLM x (2 + subentries + sponsoring - sponsored)).
// Committing a claim to an unfunded / near-empty destination burns fees
// and fails cryptically, so the claim page checks the destination BEFORE
// commit: missing or low is blocked with a named next action, in the
// recipient's language. Pure logic (Horizon account JSON in, verdict out),
// browser+Node, unit-tested. No secret ever passes through here.
export const BASE_RESERVE_STROOPS = 5_000_000n; // 0.5 XLM
// Headroom above the minimum balance for the commit + reveal Soroban fees.
export const FEE_BUFFER_STROOPS = 500_000n; // 0.05 XLM

// Exact decimal-string -> stroops. Horizon balances are decimal strings;
// floats would round at exactly the boundary this check exists for.
export function xlmToStroopsExact(s) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(s ?? "").trim());
  if (!m) return null;
  return BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0"));
}

export function stroopsToXlm(s) {
  const v = BigInt(s), whole = v / 10_000_000n;
  const frac = String(v % 10_000_000n).padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

export function minBalanceStroops(account) {
  const entries = 2 + count(account?.subentry_count)
    + count(account?.num_sponsoring) - count(account?.num_sponsored);
  return BigInt(Math.max(entries, 0)) * BASE_RESERVE_STROOPS;
}

// account: Horizon GET /accounts/{id} JSON, or null on 404 (not created).
// -> {status: "missing"|"low"|"ready"|"unknown", ...} — unknown (malformed
// payload) is never "ready": a check that cannot read the balance must not
// wave a doomed commit through.
export function classifyDestination(account, feeBuffer = FEE_BUFFER_STROOPS) {
  if (account === null || account === undefined) return { status: "missing" };
  const native = Array.isArray(account.balances)
    ? account.balances.find((b) => b?.asset_type === "native") : null;
  const balance = native ? xlmToStroopsExact(native.balance) : null;
  if (balance === null) return { status: "unknown" };
  const min = minBalanceStroops(account);
  const needed = min + BigInt(feeBuffer);
  const base = {
    balanceStroops: balance, minStroops: min, neededStroops: needed,
    balanceXlm: stroopsToXlm(balance), minXlm: stroopsToXlm(min),
    neededXlm: stroopsToXlm(needed),
  };
  if (balance < needed)
    return { ...base, status: "low", shortfallXlm: stroopsToXlm(needed - balance) };
  return { ...base, status: "ready", availableXlm: stroopsToXlm(balance - min) };
}
