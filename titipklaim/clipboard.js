// SISIR58: copy/share must never die silently. Before, 5 sites called
// navigator.clipboard.writeText bare: on non-secure contexts, iframes
// without clipboard-write permission, or older browsers the object is
// undefined (sync TypeError) or rejects unhandled — the click did
// nothing visible, including for the wallet/backup secret and the
// claim link itself. copyText never throws: async clipboard first,
// legacy textarea+execCommand fallback (removed in finally, focus and
// prior selection restored), result tells the caller what to show.
export async function copyText(text, env = {}) {
  const nav = env.navigator ?? globalThis.navigator;
  const doc = env.document ?? globalThis.document;
  if (nav?.clipboard?.writeText) {
    try { await nav.clipboard.writeText(text); return { ok: true, method: "clipboard" }; }
    catch { /* fall through to legacy path */ }
  }
  if (!doc?.createElement || !doc.body) return { ok: false, method: "none" };
  const prevFocus = doc.activeElement;
  const sel = doc.getSelection?.();
  const ranges = [];
  if (sel) for (let i = 0; i < sel.rangeCount; i++) ranges.push(sel.getRangeAt(i));
  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed"; ta.style.opacity = "0";
  doc.body.appendChild(ta);
  try {
    ta.select(); ta.setSelectionRange?.(0, text.length);
    const ok = doc.execCommand?.("copy") === true;
    return { ok, method: ok ? "execCommand" : "none" };
  } catch { return { ok: false, method: "none" }; }
  finally {
    ta.remove();
    if (sel) { sel.removeAllRanges(); for (const r of ranges) sel.addRange(r); }
    prevFocus?.focus?.();
  }
}
// Button feedback: label flips to Copied / manual-copy hint, then back.
export async function copyWithFeedback(btn, text, env) {
  const r = await copyText(text, env);
  if (btn) {
    const orig = btn.dataset.label ?? btn.textContent;
    btn.dataset.label = orig;
    btn.textContent = r.ok ? "Copied ✓" : "Copy failed — select & copy manually";
    setTimeout(() => { btn.textContent = orig; }, 2500);
  }
  return r;
}
// Share: user cancel (AbortError) is not an error; other failures and
// missing share fall back to copy so the link still moves.
export async function shareOrCopy(data, btn, env = {}) {
  const nav = env.navigator ?? globalThis.navigator;
  if (nav?.share) {
    try { await nav.share(data); return { ok: true, method: "share" }; }
    catch (e) {
      if (e?.name === "AbortError") return { ok: false, method: "cancelled" };
    }
  }
  return copyWithFeedback(btn, data.url, env);
}
