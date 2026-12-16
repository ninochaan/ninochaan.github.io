// Claim assets (SISIR7): the escrow contract is token-agnostic, but a
// walletless recipient claiming a classic asset (stablecoin) also needs
// a TRUSTLINE before the SAC transfer can land — and a trustline needs
// its own 0.5 XLM reserve. The activation wallet sponsors both the
// recipient account (2 entries) and the trustline (1 entry) in the same
// tx that creates the wallet, so the recipient still needs no friendbot
// and no XLM of their own. Float math (proven live, claim #16):
// activation must stay >= 1.5 XLM minimum while sponsoring 3 entries
// (itself sponsored), and the recipient must end holding >= 1.5 XLM
// (account + trustline reserve) before the last sponsorship can be
// revoked, so the stablecoin float is 2.6 XLM (2.5 + fee margin) vs
// 1.3 for an XLM claim. Nothing is burned: ~1.5 stays locked as the
// recipient's own reserve, the rest lands spendable with them.
// Pure logic, browser+Node, unit-tested.
import { stroopsToXlm } from "./preflight.js";

export const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
// Test stablecoin: issued on TESTNET by the demo faucet account below.
// Worthless by design (anyone may mint it via the in-page faucet; the
// issuer secret in stellar.js is a labelled testnet faucet key, never
// a mainnet key). On mainnet this slot is USDC and its real issuer.
export const TEST_USD_CODE = "USDX";
export const TEST_USD_ISSUER = "GAKM53B6WDOYSBQALTAN4KS4B54AZASWR7ZAKLU6GF5KE5BDOTK675IZ";
export const TEST_USD_SAC = "CCB5LYEV6UF6G4DHPAYCLTX6K6CZWFKKFEDVW22QDGDWSTA7YJ3BI32G";

export const ASSETS = [
  { code: "XLM", issuer: null, sac: NATIVE_SAC, native: true,
    label: "XLM", floatStroops: 13_000_000n },
  { code: TEST_USD_CODE, issuer: TEST_USD_ISSUER, sac: TEST_USD_SAC, native: false,
    label: "USDX — test stablecoin (testnet faucet, worthless)",
    floatStroops: 26_000_000n },
];
export const assetByCode = (code) =>
  ASSETS.find((a) => a.code === code) ?? null;
// The claim page trusts the chain, not the link: the asset is read from
// the escrow's on-chain token (SAC) address. Unknown SAC = unknown
// asset, named and blocked before commit — never guessed as XLM.
export const assetBySac = (sac) =>
  ASSETS.find((a) => a.sac === sac) ?? null;

// Sender cost for a stablecoin claim: principal in the asset, float in
// XLM. Two balances, shown separately — never summed into one number.
export function planAssetClaim(asset, amountStroops) {
  const amount = BigInt(amountStroops);
  return {
    asset: asset.code, native: asset.native,
    amountXlm: stroopsToXlm(amount), // amount in asset units (7dp both)
    floatStroops: asset.floatStroops,
    floatXlm: stroopsToXlm(asset.floatStroops),
    recipientLockedReserveXlm: asset.native ? "1" : "1.5",
    needsTrustline: !asset.native,
  };
}

// Horizon account JSON -> trustline verdict for a classic asset.
// missing-account (404) and no-trustline are different next actions;
// malformed payloads read unknown, never "has trustline".
export function trustlineStatus(account, asset) {
  if (asset.native) return "native";
  if (account === null || account === undefined) return "missing-account";
  if (!Array.isArray(account.balances)) return "unknown";
  const line = account.balances.find((b) =>
    b?.asset_code === asset.code && b?.asset_issuer === asset.issuer);
  return line ? "has-trustline" : "no-trustline";
}
export function assetBalanceStroops(account, asset) {
  if (!Array.isArray(account?.balances)) return null;
  const line = account.balances.find((b) => asset.native
    ? b?.asset_type === "native"
    : b?.asset_code === asset.code && b?.asset_issuer === asset.issuer);
  if (!line) return null;
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(line.balance ?? ""));
  return m ? BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0")) : null;
}
