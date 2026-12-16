// QR rendering for the claim link. Encoder: vendored qrcode-generator 1.4.4
// (Kazuhiko Arase, MIT — see vendor/qrcode.js), loaded ON DEMAND by
// loadQrEncoder() below (sisir55: it used to be a synchronous <head>
// script — 56,694B blocking first paint for a post-lock nicety, and a
// vendor 404 made qrSvg throw inside showResult BEFORE the claim link
// was rendered, stranding a locked escrow with nothing to share).
// The QR is generated locally; the claim link (which carries the
// PIN-encrypted secret) never leaves the device — no external QR service.
export function qrSvg(text, { ec = "M", margin = 2 } = {}) {
  const make = globalThis.qrcode;
  if (typeof make !== "function") throw new Error("QR encoder not loaded");
  const qr = make(0, ec); // typeNumber 0 = auto-size
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount(), size = n + margin * 2;
  let path = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code for the claim link"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#10201a"/></svg>`;
}

// Non-throwing render for share surfaces: the link/code are the product,
// the QR is decoration. Missing/stalled/throwing encoder -> visible
// fallback text, never an exception into showResult/renderVouchers.
export function qrSvgSafe(text, opts) {
  try { return qrSvg(text, opts); }
  catch {
    return '<p class="small">QR unavailable — share the link and code ' +
      'below instead.</p>';
  }
}

let encoderPromise = null;
// Lazy-load the vendored encoder; resolves true/false, never rejects,
// and never blocks the caller from showing the link first. A failed
// load clears the cached promise so a later share attempt retries
// (non-destructive fallback: an encoder that arrives late upgrades
// the fallback to a real QR via the caller's .then).
export function loadQrEncoder(doc = globalThis.document) {
  if (typeof globalThis.qrcode === "function") return Promise.resolve(true);
  if (!doc || typeof doc.createElement !== "function")
    return Promise.resolve(false);
  if (encoderPromise) return encoderPromise;
  encoderPromise = new Promise((resolve) => {
    const done = (ok) => { if (!ok) encoderPromise = null; resolve(ok); };
    const el = doc.createElement("script");
    el.src = new URL("./vendor/qrcode.js", import.meta.url).href;
    el.onload = () => done(typeof globalThis.qrcode === "function");
    el.onerror = () => done(false);
    setTimeout(() => done(typeof globalThis.qrcode === "function"), 8000);
    (doc.head || doc.documentElement).appendChild(el);
  });
  return encoderPromise;
}
