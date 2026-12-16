// Device-clock skew correction (SISIR57). Transaction timebounds are
// judged against LEDGER close time, but the SDK's setTimeout(120)
// anchors maxTime to the DEVICE clock: a phone >120s behind real
// time builds every tx already expired (tx_too_late, rebuild loop
// repeats identically), a phone ahead makes reconcile declare
// expiry early. Expiry/refund eligibility was already ledger-based;
// this fixes build-time + reconcile-time. Offset is estimated from
// Horizon's Date response header (server wall-clock at response),
// never ledger close_time (lags a close cadence, past-stamped).
// Pure logic, browser + Node.

// A parseable header absurdly far off (>7d) is garbage, not skew:
// fall back to 0 (today's behaviour) rather than trust it. Within
// that, trust it fully — a manually-set phone clock can be hours
// off (wrong timezone), and Horizon already supplies the account
// sequence we build on, so the header adds no new trust surface.
export const MAX_CLOCK_OFFSET_MS = 7 * 24 * 3600 * 1000;
export const TX_WINDOW_SEC = 120;

export function offsetFromDateHeader(header, deviceNowMs) {
  if (!header) return 0;
  const serverMs = Date.parse(header);
  if (!Number.isFinite(serverMs) || !Number.isFinite(deviceNowMs))
    return 0;
  const offset = serverMs - deviceNowMs;
  return Math.abs(offset) > MAX_CLOCK_OFFSET_MS ? 0 : offset;
}

export const correctedNowSec = (offsetMs, deviceNowMs = Date.now()) =>
  Math.floor((deviceNowMs + (offsetMs || 0)) / 1000);

// Explicit timebounds for every build: minTime 0 (a lower bound near
// now only risks validator-clock rejection; a tx cannot land before
// it is submitted), maxTime = corrected now + window.
export const timeboundsFor = (offsetMs, deviceNowMs = Date.now()) => ({
  minTime: 0,
  maxTime: correctedNowSec(offsetMs, deviceNowMs) + TX_WINDOW_SEC,
});

// Vendored SDK signature is setTimebounds(minTime, maxTime) — two
// numbers, NOT an object (object form crashes in SDK valueOf; the
// sisir38/39 replays caught it at publish freeze, 16 Dec 2026).
export function applyTimebounds(builder, offsetMs, deviceNowMs) {
  const tb = timeboundsFor(offsetMs, deviceNowMs);
  return builder.setTimebounds(tb.minTime, tb.maxTime);
}
