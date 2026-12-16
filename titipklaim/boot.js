// Boot watchdog (sisir54). Every button handler on index/claim/proof
// lives in an ES module graph (16/12/1 modules). If one import 404s
// or stalls on the static host, the graph never evaluates and the
// page is silently dead -- judge/recipient clicks, nothing happens.
// This dependency-free ES5 classic script is loaded in <head> before
// any module; the module sets window.__tkReady=1 once its handlers
// are wired. If that has not happened 8s after DOMContentLoaded (or
// a script error fires first), show a visible, non-destructive
// banner with a tap-to-reload button. No auto-reload: a slow phone
// that is still legitimately loading must not be bounced.
(function () {
  var shown = false;
  function show() {
    if (shown || window.__tkReady) return;
    shown = true;
    var d = document.createElement("div");
    d.setAttribute("role", "alert");
    d.id = "tk-boot-banner";
    d.style.cssText = "position:fixed;left:12px;right:12px;bottom:12px;" +
      "z-index:9999;background:#7a2d12;color:#fff;padding:14px 16px;" +
      "border-radius:12px;font:15px/1.45 system-ui,sans-serif;" +
      "box-shadow:0 6px 24px rgba(0,0,0,.35)";
    d.innerHTML = "Still loading &mdash; the connection is slow or a " +
      "file failed to load, so buttons may not work yet. " +
      "<button type=\"button\" style=\"margin-left:8px;padding:8px 14px;" +
      "border:0;border-radius:8px;font-weight:700\">Reload</button>";
    d.getElementsByTagName("button")[0].onclick = function () {
      window.location.reload();
    };
    document.body.appendChild(d);
  }
  function arm() { window.setTimeout(show, 8000); }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", arm);
  } else { arm(); }
  // A failed module import surfaces as a window error before ready:
  // do not make the recipient wait out the full timer for that.
  window.addEventListener("error", function () {
    if (!window.__tkReady && document.body) show();
  }, true);
})();
