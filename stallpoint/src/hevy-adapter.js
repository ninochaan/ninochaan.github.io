// Hevy adapter layer — the ONLY place that knows Hevy's wire shapes.
// Engine consumes normalised data; swapping MockHevyClient for HevyClient
// is the whole real-account integration. No secret lives in this file
// (the client id below is public; the secret is backend env only).
//
// Portal facts (owner-created OAuth app "Stallpoint", 14 Dec 2026):
//   authorize https://hevy.com/oauth/authorize
//   token     https://hevy.com/api/token
//   scopes    read-workout, read-routine, modify-routine, read-profile
//             (NO read-exercise, NO read-body-measurement — live code must
//             not call those surfaces; bodyweight is unavailable live and
//             template ids come from workout history only)
//   redirects https://warungpay.43.228.213.52.sslip.io/oauth/callback
//             + localhost:3000 (exact registered string to re-verify in
//             portal before first live attempt — see docs/OAUTH.md)
// Verified 14 Dec 2026 against developers.hevy.com/authentication +
// /rate-limits: authorize takes client_id+redirect_uri+state ONLY (scopes
// are fixed at app creation, shown on consent); token form is
// grant_type+code+client_id+client_secret (no redirect_uri, PKCE not
// documented — off by default, env toggle); token response carries
// user_id/username/profile_pic; refresh tokens are single-use + rotate;
// API base https://api.hevyapp.com, paths below, Bearer, pageSize<=10.
// Routine payload schema is spec-mirrored (third-party) — writes stay
// env-gated off until one approved live write proves it.
(function (root) {
  "use strict";

  const SCOPES = [
    "read-workout", "read-routine", "modify-routine", "read-profile",
  ]; // exactly the scopes granted in the portal — nothing more

  const CONFIG = {
    clientId: "ee6446d03ec73ecf31ab4e39173036be", // public id, env-overridable
    authorizeUrl: "https://hevy.com/oauth/authorize", // portal
    tokenUrl: "https://hevy.com/api/token",           // portal
    redirectAllowlist: [
      "https://warungpay.43.228.213.52.sslip.io/oauth/callback",
      "http://localhost:3000/oauth/callback",
      "http://localhost:3000/",
    ],
    apiBase: "https://api.hevyapp.com", // developers.hevy.com
    docsVerified: true, // contract vs developers.hevy.com, 14 Dec 2026
    apiVerified: false, // panel: only a real live read flips this
    paths: { workouts: "/v1/workouts", routines: "/v1/routines",
             profile: "/v1/user/info" }, // read-profile scope
    maxPageSize: 10, // documented cap (DOSSIER) — cache aggressively
    capabilities: { bodyweight: false, exerciseTemplates: false },
  };

  // ---------- OAuth stub (browser-safe half) ----------
  // The code→token exchange needs the client SECRET and therefore a backend
  // (Cloudflare Worker / Vercel function — NOT the WarungPay VPS, which is
  // destroyed before 30 Dec billing). This stub builds the authorize URL and
  // validates the callback; exchangeCode refuses to run client-side.
  function randomState() {
    const a = new Uint8Array(16);
    (root.crypto || require("node:crypto").webcrypto).getRandomValues(a);
    return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const b64url = (bytes) => {
    let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
    return (typeof btoa !== "undefined" ? btoa(bin)
      : Buffer.from(bytes).toString("base64"))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  function generateCodeVerifier() {
    const a = new Uint8Array(32);
    (root.crypto || require("node:crypto").webcrypto).getRandomValues(a);
    return b64url(a); // 43 chars, RFC 7636 alphabet
  }
  async function codeChallengeS256(verifier) {
    const subtle = (root.crypto || require("node:crypto").webcrypto).subtle;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return b64url(new Uint8Array(digest));
  }
  function buildAuthorizeUrl({ clientId, redirectUri, state, scopes = SCOPES,
      codeChallenge = null, config = CONFIG }) {
    if (!clientId || !redirectUri || !state)
      throw new Error("buildAuthorizeUrl needs clientId, redirectUri, state");
    // The authorization code lands on redirectUri: https only, except
    // loopback for local dev. A javascript:/http: URI here is code theft.
    let ru; try { ru = new URL(redirectUri); } catch { ru = null; }
    const loopback = ru && ["localhost", "127.0.0.1", "[::1]"].includes(ru.hostname);
    if (!ru || !(ru.protocol === "https:" || (ru.protocol === "http:" && loopback)))
      throw new Error("redirectUri must be https (http only for loopback dev)");
    // Exact redirect allowlist: a look-alike callback is code theft, and
    // Hevy only honours byte-exact registered URIs anyway.
    if (Array.isArray(config.redirectAllowlist) && config.redirectAllowlist.length &&
        !config.redirectAllowlist.includes(redirectUri))
      throw new Error("redirectUri not in exact allowlist");
    // Never request a scope the portal did not grant (read-exercise /
    // read-body-measurement are NOT granted to this app).
    const bad = scopes.filter((x) => !SCOPES.includes(x));
    if (bad.length) throw new Error(`scope not granted to this app: ${bad.join(",")}`);
    // Docs-shaped exactly: scopes are fixed at app creation and shown on
    // Hevy's consent screen — no scope/response_type params are sent.
    const q = new URLSearchParams({ client_id: clientId,
      redirect_uri: redirectUri, state });
    if (codeChallenge) {
      q.set("code_challenge", codeChallenge);
      q.set("code_challenge_method", "S256");
    }
    return `${config.authorizeUrl}?${q}`;
  }
  function parseCallback(url, expectedState) {
    const u = new URL(url);
    const err = u.searchParams.get("error");
    // error is attacker-controlled (anyone can link a crafted callback):
    // reflect only a well-formed OAuth error code, never raw markup.
    if (err) throw new Error("OAuth denied/error: " +
      (/^[a-z0-9_.-]{1,64}$/i.test(err) ? err : "unknown_error"));
    if (!expectedState || u.searchParams.get("state") !== expectedState)
      throw new Error("OAuth state mismatch — possible CSRF, abort");
    const code = u.searchParams.get("code");
    if (!code) throw new Error("OAuth callback has no code");
    return { code };
  }
  async function exchangeCode() {
    throw new Error("exchangeCode must run on the backend with the client secret — see docs/OAUTH.md");
  }

  // ---------- Normalisation (tolerant of field-name variants) ----------
  // Messy-account hardening: lbs units convert (never silently read as kg),
  // bodyweight-only sets survive for volume counting, garbage dates drop.
  const LB_TO_KG = 0.45359237;
  const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null) return o[k]; };
  const isLbUnit = (o) => /^(lbs?|pounds?)$/i.test(String(pick(o, ["unit", "weight_unit", "weightUnit"]) || ""));
  // SISIR63: JSON/API string sets. CSV import already read human
  // forms (reps "8 reps"/"8x", weight "60kg"/"132lb", RPE "RPE 8"/
  // "8/10" -- sisir6), but normaliseSet Number()-parsed them: a
  // re-saved/hand-edited JSON set dropped whole, string RPE stripped
  // silently. Mirror BY FIELD (panel: value-shape alone is ambiguous
  // -- "8/10" is RPE only in the rpe field), exact forms only:
  // range "8-10", AMRAP "8+", sets-notation "8x10" stay dropped
  // (never guess a logged value, sisir6 rule).
  // SISIR65: JSON weight-conflict parity. Before (measured): a set
  // {weight_kg:100, weight_lbs:100} normalised to 45.36 kg -- lbs
  // silently won -- and parseLocalImport hardcoded weightConflicts
  // 0, while the CSV path counts >3% kg/lbs disagreement, kg wins,
  // and the UI status text already says "kg used". One resolver:
  // kg side wins when present and usable; lbs is the fallback for
  // absent/zero/unparseable kg (placeholder zero must not erase a
  // real lbs value). Conflict = both sides usable, kg>0, disagree
  // >3% after conversion (same rule as CSV resolveWeightKg).
  // SISIR67: JSON weight_lbs human strings. Before (measured):
  // weight_lbs "220lb" / "220,5" / "220 lbs" Number()-parsed to NaN
  // -- the set silently vanished from a weighted exercise and a
  // kg-vs-lbs conflict (50 kg vs "220lb") counted 0 -- while CSV
  // weight_lbs and JSON weight_kg strings already read suffix +
  // decimal comma (sisir6/63). Mirror kgSideOf by field: bare or
  // lb/pounds suffix = lbs, explicit kg suffix wins as kg (same
  // explicit-unit rule as "132lb" in weight_kg), negative =
  // assistance kept, zero = placeholder (null, kg side decides),
  // absurd string = null (never guessed). Bodyweight measurements
  // ride weightKgOf, so "180lb" bodyweight is fixed by the same leg.
  function lbsKgOf(o) {
    const raw = pick(o, ["weight_lbs", "weightLbs", "lbs"]);
    if (typeof raw === "string") {
      const m = raw.trim().toLowerCase()
        .match(/^(-?\d+(?:[.,]\d+)?)\s*(kgs?|lbs?|pounds?)?$/);
      if (!m) return null;
      const v = Number(m[1].replace(",", "."));
      if (v === 0 || !Number.isFinite(v)) return null;
      return m[2] && /^kgs?$/.test(m[2]) ? v : v * LB_TO_KG;
    }
    const lbs = Number(raw);
    return lbs !== 0 && Number.isFinite(lbs) ? lbs * LB_TO_KG : null;
  }
  function kgSideOf(o) {
    const rawW = pick(o, ["weight_kg", "weightKg", "weight"]);
    if (rawW == null || rawW === "") return 0;
    if (typeof rawW === "string") {
      const t = rawW.trim().toLowerCase();
      if (/^(bw|bodyweight|body weight)$/.test(t)) return 0;
      // SISIR68: BW+-added-load notation ("BW+20kg" weighted pull-up,
      // "BW-10kg" assisted, "BW+44lb"). Measured before: JSON sets
      // vanished whole, CSV sets kept reps with load silently 0 --
      // although the engine reads weightKg as ADDED load for
      // bodyweight lifts (0=BW, negative=assistance). Explicit unit
      // wins; bare number is kg here, lbs in an lbs column (CSV
      // resolver). Bodyweight-measurement paths refuse this form
      // (panel: "BW+80" is not an 80 kg person).
      const bw = t.match(/^(?:bw|bodyweight)\s*([+-])\s*(\d+(?:[.,]\d+)?)\s*(kgs?|lbs?|pounds?)?$/);
      if (bw) {
        const v = Number(bw[2].replace(",", ".")) * (bw[1] === "-" ? -1 : 1);
        if (v === 0) return 0;
        const lb = bw[3] ? /^(lbs?|pounds?)$/.test(bw[3]) : isLbUnit(o);
        return lb ? v * LB_TO_KG : v;
      }
      const m = t.match(/^(-?\d+(?:[.,]\d+)?)\s*(kgs?|lbs?|pounds?)?$/);
      if (!m) return NaN; // absurd stays absurd, not BW
      const v = Number(m[1].replace(",", "."));
      if (v === 0) return 0;
      const lb = m[2] ? /^(lbs?|pounds?)$/.test(m[2]) : isLbUnit(o);
      return lb ? v * LB_TO_KG : v;
    }
    const w = Number(rawW);
    if (w === 0) return 0;
    if (!Number.isFinite(w)) return NaN;
    // Negative weight is assistance (assisted pull-up -20 kg), not
    // garbage: zeroing it made assisted work invisible (v0.24).
    return isLbUnit(o) ? w * LB_TO_KG : w;
  }
  function weightKgOf(o) {
    const kg = kgSideOf(o);
    if (Number.isFinite(kg) && kg !== 0) return kg;
    const lbsKg = lbsKgOf(o);
    if (lbsKg !== null) return lbsKg;
    return kg; // 0 bodyweight / NaN absurd, unchanged semantics
  }
  function weightConflictOf(o) {
    const kg = kgSideOf(o), lbsKg = lbsKgOf(o);
    return Number.isFinite(kg) && kg > 0 && lbsKg !== null
      && Math.abs(lbsKg / kg - 1) > 0.03;
  }
  function repsOf(o) {
    const raw = pick(o, ["reps", "rep_count"]);
    if (typeof raw === "string") {
      const t = raw.trim().toLowerCase();
      const m = t.match(/^(\d+)\s*(?:x|reps?)?$/) || t.match(/^[x\u00D7]\s*(\d+)$/);
      const v = m ? +m[1] : 0;
      return v > 0 && v <= 1000 ? v : 0;
    }
    const v = Number(raw);
    return v > 0 && Number.isFinite(v) && v <= 1000 ? v : 0;
  }
  // SISIR69: RIR (reps-in-reserve) effort notation. Measured before:
  // JSON rpe:"RIR 2" and rir:2 both lost effort silently (counted as
  // unusable RPE), CSV "RIR 2"/"2 RIR" cells dropped, a CSV rir
  // column ignored with no count at all -- an RIR-logging era read as
  // effort-free, so e1RM adjustment/comparability judged it blind.
  // RPE = 10 - RIR (engine's native unit; bare numbers stay RPE,
  // panel). Fractional RIR kept; RIR 0 = RPE 10; RIR >= 10 / negative
  // rejected+counted, never clamped. Precedence: explicit RPE >
  // RIR-labelled rpe string > dedicated rir field; usable sources
  // disagreeing by >0.5 count as effortConflicts (panel: not folded
  // into rpeDropped, which stays "present but unusable").
  const rirToRpe = (v) =>
    Number.isFinite(v) && v >= 0 && v < 10 ? 10 - v : NaN;
  function rirStringRpe(t) {
    const m = t.match(/^rir\s*[:=]?\s*(\d+(?:[.,]\d+)?)$/)
      || t.match(/^(\d+(?:[.,]\d+)?)\s*rir$/);
    return m ? rirToRpe(Number(m[1].replace(",", "."))) : null;
  }
  function effortOf(o) {
    const raw = pick(o, ["rpe"]);
    const rirRaw = pick(o, ["rir", "reps_in_reserve", "repsInReserve"]);
    const present = (raw != null && String(raw).trim() !== "")
      || (rirRaw != null && String(rirRaw).trim() !== "");
    const sources = [];
    if (typeof raw === "string") {
      const t = raw.trim().toLowerCase();
      const rir = rirStringRpe(t);
      if (rir !== null) sources.push(rir);
      else {
        const m = t.match(/^(?:rpe\s*)?@?\s*(\d+(?:[.,]\d+)?)\s*(?:\/\s*10)?$/);
        if (m) sources.push(Number(m[1].replace(",", ".")));
      }
    } else if (raw != null && raw !== "") sources.push(Number(raw));
    if (rirRaw != null && String(rirRaw).trim() !== "") {
      const v = typeof rirRaw === "string"
        ? Number(rirRaw.trim().replace(",", ".")) : Number(rirRaw);
      sources.push(rirToRpe(v));
    }
    const usable = sources.filter((v) => v > 0 && v <= 10);
    return { rpe: usable.length ? usable[0] : NaN, present,
      conflict: usable.length > 1
        && Math.max(...usable) - Math.min(...usable) > 0.5 };
  }
  function rpeOf(o) { return effortOf(o).rpe; }
  // Date.parse rolls 2026-02-30 over to Mar 2 — roundtrip or it is not a day.
  const validDate = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const t = Date.parse(s + "T00:00:00Z");
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
  };
  // v0.27 (sisir13): Hevy exercise types are weight+reps, reps-only,
  // duration (plank/dead hang), distance, weight+distance (carry).
  // duration_seconds / distance_* were discarded, so a plank-only
  // import threw "no usable rows" and carries dropped as "no-reps".
  // SISIR62: human re-save suffixes. Measured before: "90s"/"2 min"/
  // "1m30s"/"90 sec" durations and "500m"/"5km"/"3.1mi" distances all
  // dropped no-reps (7/10 rows) -- weight suffixes were read (sisir6)
  // but duration/distance suffixes were not, so a plank/run history
  // re-saved by a human silently truncated. Explicit unit wins over
  // the column name ("5km" in a meters column is 5000m); a bare number
  // keeps the column's meaning; unknown suffix stays dropped, named.
  const numOf = (t) => Number(String(t).replace(",", "."));
  function durationSecOf(o) {
    const raw = pick(o, ["duration_seconds", "durationSeconds",
      "duration_sec", "durationSec", "duration"]);
    if (raw == null || raw === "") return 0;
    if (typeof raw === "string") {
      const t = raw.trim().toLowerCase();
      if (/^\d+:\d{2}(:\d{2})?$/.test(t)) {
        const parts = t.split(":").map(Number);
        // SISIR62 panel: colon segments were unbounded ("1:99" = 159s,
        // "999:99:99" bypassed every cap). Segments <60, total capped
        // like every other duration form; legit colon forms unchanged.
        if (parts.slice(1).some((x) => x >= 60)) return 0;
        const v = parts.length === 3
          ? parts[0] * 3600 + parts[1] * 60 + parts[2]
          : parts[0] * 60 + parts[1];
        return v > 0 && v <= 86400 ? v : 0;
      }
      const seg = t.match(/^(?:(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|hour|hours|jam))?\s*(?:(\d+(?:[.,]\d+)?)\s*(?:m|min|mins|minute|minutes|menit))?\s*(?:(\d+(?:[.,]\d+)?)\s*(?:s|sec|secs|second|seconds|detik))?$/);
      if (seg && (seg[1] || seg[2] || seg[3])) {
        const v = (seg[1] ? numOf(seg[1]) * 3600 : 0) +
          (seg[2] ? numOf(seg[2]) * 60 : 0) + (seg[3] ? numOf(seg[3]) : 0);
        return v > 0 && v <= 86400 ? v : 0;
      }
    }
    const v = Number(raw);
    return Number.isFinite(v) && v > 0 && v <= 86400 ? v : 0;
  }
  function distanceMOf(o) {
    // Each field: explicit suffix (km/mi/m) overrides the field unit;
    // bare numbers keep it. First usable field wins, as before.
    const fields = [
      [pick(o, ["distance_km", "distanceKm"]), 1000],
      [pick(o, ["distance_miles", "distanceMiles"]), 1609.344],
      [pick(o, ["distance_meters", "distanceMeters",
        "distance_metres", "distance_m", "distance"]), 1]];
    for (const [raw, mult] of fields) {
      if (raw == null || raw === "") continue;
      let v = Number(raw), m = mult;
      if (typeof raw === "string") {
        const t = raw.trim().toLowerCase();
        const suf = t.match(/^(\d+(?:[.,]\d+)?)\s*(km|kilometers?|kilometres?|mi|miles?|m|meters?|metres?)$/);
        if (suf) { v = numOf(suf[1]);
          m = suf[2].startsWith("k") ? 1000
            : suf[2].startsWith("mi") ? 1609.344 : 1; }
        else if (!/^\d+(?:[.,]\d+)?$/.test(t)) continue;
        else v = numOf(t);
      }
      const out = v * m;
      // SISIR62 panel: one cap for one physical quantity -- bare
      // distance_km=500 previously slipped past the 200km meters cap
      // while "500km" dropped; same value, two outcomes. Unified.
      if (Number.isFinite(out) && out > 0 && out <= 200000) return out;
    }
    return 0;
  }
  // SISIR66: JSON warmup-type parity. CSV excludes+counts every
  // warmup spelling (warmup/warm_up/Warm Up/warm-up/warm up set, strip
  // non-letters + startsWith), but JSON matched only exact
  // warmup/warm_up -- measured: type "warm-up"/"warm up" 40kgx10 was
  // kept as a HARD set, warmupsExcluded 0, polluting volume/e1RM.
  // One predicate, same rule as CSV, used by set + counting paths.
  const isWarmupType = (raw) =>
    String(raw || "normal").toLowerCase().replace(/[^a-z]/g, "").startsWith("warmup");
  function normaliseSet(s) {
    const type = String(pick(s, ["type", "set_type", "setType"]) || "normal").toLowerCase();
    if (isWarmupType(type)) return null; // warmups are not hard sets
    const reps = repsOf(s);
    const durationSec = durationSecOf(s), distanceM = distanceMOf(s);
    // A set must carry SOME signal; Infinity/absurd reps ("1e999", a
    // sync glitch) must not reach the engine as a real set.
    if (!reps && !durationSec && !distanceM) return null;
    const weightKg = weightKgOf(s);
    if (!Number.isFinite(weightKg) || weightKg > 1000 || weightKg < -200)
      return null;
    const rpe = rpeOf(s);
    // weightKg 0 = bodyweight set (pull-up). Kept here; normaliseWorkout
    // drops zero-weight placeholders inside otherwise-weighted exercises.
    // RPE outside (0,10] is a typo (11, 80, -1), not effort data: strip it
    // rather than let it distort the e1RM estimate downstream.
    // v0.25: preserve dropset/failure semantics (engine excludes
    // dropsets from e1RM/volume, failure = known effort RPE10).
    const t = type.replace(/[^a-z]/g, "");
    const setType = t.startsWith("drop") ? "dropset"
      : t.startsWith("fail") ? "failure" : null;
    return { weightKg, reps, ...(rpe > 0 && rpe <= 10 ? { rpe } : {}),
      ...(durationSec ? { durationSec } : {}),
      ...(distanceM ? { distanceM: +distanceM.toFixed(2) } : {}),
      ...(setType ? { setType } : {}) };
  }
  // SISIR64: optional stats sink {rpeDropped, warmupsExcluded},
  // filled ONLY from sets/exercises that survive into the returned
  // workout (panel: survival-gated, no double-count with dropped
  // workouts / duplicate blocks / zero placeholders).
  // SISIR76: JSON explicit set index. CSV sisir75 drops same
  // start_time+exercise+set_index payload conflicts; JSON ignored
  // index entirely (measured: Bench [{index:0,60x8},{index:0,100x8}]
  // both kept, dropped 0 -- false top-set masks stall). Panel agy
  // Carbon panel-sisir76: explicit index only (absent/null =
  // positional, identical sets stay legit); string digit accepted;
  // -1/1.5/conflicting aliases = invalid-set-index drop, never
  // positional fallback (Number(null)===0 coercion trap named).
  function explicitSetIndex(rawSet) {
    if (!rawSet || typeof rawSet !== "object") return { index: null };
    const vals = ["index", "set_index", "setIndex"]
      .map((k) => rawSet[k]).filter((v) => v != null && v !== "");
    if (!vals.length) return { index: null };
    const parsed = vals.map((v) => typeof v === "string" && /^\d+$/.test(v.trim())
      ? Number(v.trim())
      : Number.isInteger(v) && v >= 0 ? v : NaN);
    if (parsed.some((v) => Number.isNaN(v))
        || new Set(parsed).size > 1) return { invalid: true };
    return { index: parsed[0] };
  }
  function normaliseWorkout(w, stats = null, shared = null) {
    if (!w || typeof w !== "object") return { date: "", exercises: [] };
    const setMeta = new Map(); // normalised set -> {rpeDropped}
    const warmupsByExercise = new Map();
    const date = String(pick(w, ["start_time", "startTime", "date", "created_at"]) || "").slice(0, 10);
    // Caps: a hostile/corrupt payload must not freeze the browser tab.
    const exercises = (Array.isArray(w.exercises) ? w.exercises.slice(0, 100) : []).map((ex) => {
      if (!ex || typeof ex !== "object") return null;
      let warmups = 0;
      let sets = (Array.isArray(ex.sets) ? ex.sets.slice(0, 100) : []).map((rawSet) => {
        const t = String(pick(rawSet, ["type", "set_type", "setType"]) || "normal").toLowerCase();
        if (isWarmupType(t)) warmups++;
        const norm = normaliseSet(rawSet);
        if (norm) {
          const eff = stats ? effortOf(rawSet) : null;
          setMeta.set(norm, { ...explicitSetIndex(rawSet),
            rpeDropped: !!eff && eff.present
              && !(eff.rpe > 0 && eff.rpe <= 10),
            effortConflict: !!eff && eff.conflict,
            weightConflict: !!stats && weightConflictOf(rawSet) });
        }
        return norm;
      }).filter(Boolean);
      // Drop zero placeholders only; assisted (negative) backoff sets
      // inside a weighted exercise are real work and stay.
      if (sets.some((s) => s.weightKg !== 0))
        sets = sets.filter((s) => s.weightKg !== 0 ||
          s.durationSec > 0 || s.distanceM > 0);
      const ssRaw = pick(ex, ["superset_id", "supersets_id", "supersetId", "supersetID"]);
      const exNotes = pick(ex, ["notes", "exercise_notes", "exerciseNotes", "note"]);
      const exercise = {
        // v0.28 (sisir14): notes are measurement context (pain,
        // deload, variant, equipment) — discarding them read a
        // paused era as a stall. Capped; engine categorises, raw
        // text never reaches card/JSON exports.
        ...(typeof exNotes === "string" && exNotes.trim()
          ? { notes: exNotes.trim().slice(0, 500) } : {}),
        // v0.26: superset context is measurement context (engine
        // prices the offset); discarding it read context steps as
        // strength steps. null = field present, solo session.
        supersetId: ssRaw == null || ssRaw === "" || ssRaw === 0 ? null : String(ssRaw),
        name: pick(ex, ["title", "name"]) || "Unknown exercise",
        muscle: pick(ex, ["muscle_group", "muscleGroup", "primary_muscle_group", "muscle"]) || "Other",
        templateId: pick(ex, ["exercise_template_id", "exerciseTemplateId", "template_id"]) || null,
        sets,
      };
      // Warmup-only exercise vanishes from exercises[]; its warmups
      // still count (caller discards local stats if workout drops).
      if (stats && !sets.length) stats.warmupsExcluded += warmups;
      else warmupsByExercise.set(exercise, warmups);
      return exercise;
    }).filter((ex) => ex && ex.sets.length);
    // SISIR76 group resolution across blocks of this workout
    // (panel: cross-block same exercise+index is the CSV key).
    // Warmups already excluded by normaliseSet, so a warmup index 0
    // never conflicts with working index 0. Identical payload ->
    // keep 1, duplicatesRemoved; differing -> drop whole group
    // set-conflict (A,A,B drops 3, no duplicate leak, sisir75 rule).
    {
      const groups = new Map(), remove = new Set();
      const dropNamed = (reason, n) => { if (stats) {
        stats.droppedReasons = stats.droppedReasons || {};
        stats.droppedReasons[reason] =
          (stats.droppedReasons[reason] || 0) + n; } };
      for (const ex of exercises) for (const set of ex.sets) {
        const meta = setMeta.get(set) || {};
        if (meta.invalid) { remove.add(set); dropNamed("invalid-set-index", 1); }
        else if (meta.index != null) {
          const k = `${String(ex.name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${ex.templateId || ""}|${meta.index}`;
          if (shared) {
            // SISIR76 restart: defer to normaliseWorkouts so the key
            // also spans workout objects sharing one raw start_time
            // (panel: cross-object parity with CSV; measured leak:
            // two workouts same start, Bench index0 60 vs 100, both
            // kept). Raw start in key keeps AM/PM two-a-day legit.
            shared.entries.push({ ex, set, key: `${shared.rawStart}|${k}`,
              rpeDropped: !!meta.rpeDropped,
              effortConflict: !!meta.effortConflict,
              weightConflict: !!meta.weightConflict });
          } else {
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(set);
          }
        }
      }
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        if (new Set(g.map((x) => JSON.stringify(x))).size === 1) {
          g.slice(1).forEach((x) => remove.add(x));
          if (stats) stats.duplicatesRemoved =
            (stats.duplicatesRemoved || 0) + g.length - 1;
        } else { g.forEach((x) => remove.add(x));
          dropNamed("set-conflict", g.length); }
      }
      if (remove.size) for (let i = exercises.length - 1; i >= 0; i--) {
        exercises[i].sets = exercises[i].sets.filter((x) => !remove.has(x));
        if (!exercises[i].sets.length) {
          if (stats) stats.warmupsExcluded +=
            warmupsByExercise.get(exercises[i]) || 0;
          exercises.splice(i, 1);
        }
      }
    }
    // A sync-duplicated exercise block (identical name/template + sets)
    // must not double-count volume. Same exercise with DIFFERENT sets is
    // a real top-set/backoff split and stays.
    const seenEx = new Set();
    const desc = pick(w, ["description", "notes", "note"]);
    const out = { date,
      ...(typeof desc === "string" && desc.trim()
        ? { description: desc.trim().slice(0, 500) } : {}),
      exercises: exercises.filter((ex) => {
      const k = JSON.stringify(ex);
      if (seenEx.has(k)) return false;
      seenEx.add(k); return true;
    }) };
    if (stats) for (const ex of out.exercises) {
      stats.warmupsExcluded += warmupsByExercise.get(ex) || 0;
      for (const set of ex.sets) {
        if (setMeta.get(set)?.rpeDropped) stats.rpeDropped++;
        if (setMeta.get(set)?.effortConflict) stats.effortConflicts++;
        if (setMeta.get(set)?.weightConflict) stats.weightConflicts++;
      }
    }
    return out;
  }
  function normaliseWorkouts(payload, opts = {}, stats = null) {
    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload?.workouts) ? payload.workouts
      : Array.isArray(payload?.data) ? payload.data : [];
    // Exact sync duplicates (same id, or byte-identical normalised workout)
    // must not double-count volume. AM/PM splits differ in content and
    // survive; the engine merges them into one session per lift.
    const seen = new Set(), out = [], candidates = [];
    for (const raw of list) {
      // SISIR64: per-workout stats merge only if the workout survives
      // (panel: survival before set classification).
      const local = stats ? { rpeDropped: 0, warmupsExcluded: 0, weightConflicts: 0, effortConflicts: 0, droppedReasons: {}, duplicatesRemoved: 0 } : null;
      const shared = { rawStart: String(pick(raw,
        ["start_time", "startTime", "date", "created_at"]) || ""),
        entries: [] };
      const w = normaliseWorkout(raw, local, shared);
      const dropReason = !validDate(w.date) ? "bad-date"
        : !w.exercises.length ? "no-usable" : null;
      if (dropReason) {
        if (stats) stats.droppedReasons[dropReason] =
          (stats.droppedReasons[dropReason] || 0) + 1;
        continue;
      }
      // Future-dated workouts (clock/sync errors) would fake a PR and a
      // trend. One day of timezone grace; beyond that, drop when the
      // caller tells us what "today" is.
      if (opts.asOf && w.date > new Date(Date.parse(opts.asOf + "T00:00:00Z") + 86400000)
          .toISOString().slice(0, 10)) {
        if (stats) stats.droppedReasons["future-date"] =
          (stats.droppedReasons["future-date"] || 0) + 1;
        continue;
      }
      const id = pick(raw, ["id", "workout_id", "workoutId"]);
      // Panel agy Carbon panel-sisir77: blank-string id is no-id
      // (else every un-ID'd workout collides in one group); id 0
      // is a real id; boolean/object id is no-id.
      const hasId = id != null && typeof id !== "boolean"
        && typeof id !== "object" && String(id).trim() !== "";
      const key = hasId ? `id:${String(id).trim()}`
        : `json:${JSON.stringify(w)}`;
      // SISIR77: same-id content conflict. Measured before: two
      // objects id "w1" Bench 100x8 then 60x8 kept the FIRST,
      // duplicatesRemoved=1, corrected 60 silently lost, false
      // top-set 100 retained masking a stall (id 123 vs "123"
      // collide the same way). First-wins guesses which version is
      // real -- same rule as set-conflict sisir75/76: identical
      // normalised content dedupes, differing content drops the
      // whole id group named workout-id-conflict (A,A,B drops 3,
      // no duplicate leak). No-id workouts keep byte-identical
      // dedupe (identical by construction). Panel: conflict
      // equality on lift payload only (date + exercises/sets);
      // metadata-only edits (description/notes/superset) dedupe.
      if (!hasId && seen.has(key)) {
        if (stats) stats.duplicatesRemoved++; continue;
      }
      seen.add(key);
      candidates.push({ w, local, shared,
        idKey: hasId ? key : null,
        content: JSON.stringify({ date: w.date,
          exercises: w.exercises.map((e) => ({ name: e.name,
            muscle: e.muscle, templateId: e.templateId,
            sets: e.sets })) }) });
    }
    {
      const byId = new Map();
      for (const c of candidates) {
        if (!c.idKey) continue;
        if (!byId.has(c.idKey)) byId.set(c.idKey, []);
        byId.get(c.idKey).push(c);
      }
      for (const g of byId.values()) {
        if (g.length < 2) continue;
        if (new Set(g.map((c) => c.content)).size === 1) {
          g.slice(1).forEach((c) => { c.dead = true; });
          if (stats) stats.duplicatesRemoved =
            (stats.duplicatesRemoved || 0) + g.length - 1;
        } else {
          g.forEach((c) => { c.dead = true; });
          if (stats) { stats.droppedReasons = stats.droppedReasons || {};
            stats.droppedReasons["workout-id-conflict"] =
              (stats.droppedReasons["workout-id-conflict"] || 0) + g.length; }
        }
      }
      for (let i = candidates.length - 1; i >= 0; i--)
        if (candidates[i].dead) candidates.splice(i, 1);
    }
    // SISIR76 restart: explicit-index group resolution across ALL
    // surviving workout objects (key = raw start_time + canonical
    // exercise + template + index, CSV sisir75 parity). Identical
    // payload keeps first, duplicatesRemoved; differing drops the
    // whole group set-conflict (A,A,B drops 3, no duplicate leak).
    {
      const groups = new Map();
      for (const c of candidates) for (const e of c.shared.entries) {
        e.candidate = c;
        if (!groups.has(e.key)) groups.set(e.key, []);
        groups.get(e.key).push(e);
      }
      const removeEntry = (e) => {
        e.ex.sets = e.ex.sets.filter((x) => x !== e.set);
        if (e.candidate.local) {
          if (e.rpeDropped) e.candidate.local.rpeDropped =
            Math.max(0, e.candidate.local.rpeDropped - 1);
          if (e.effortConflict) e.candidate.local.effortConflicts =
            Math.max(0, e.candidate.local.effortConflicts - 1);
          if (e.weightConflict) e.candidate.local.weightConflicts =
            Math.max(0, e.candidate.local.weightConflicts - 1);
        }
      };
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        if (new Set(g.map((e) => JSON.stringify(e.set))).size === 1) {
          g.slice(1).forEach(removeEntry);
          if (stats) stats.duplicatesRemoved =
            (stats.duplicatesRemoved || 0) + g.length - 1;
        } else {
          g.forEach(removeEntry);
          if (stats) { stats.droppedReasons = stats.droppedReasons || {};
            stats.droppedReasons["set-conflict"] =
              (stats.droppedReasons["set-conflict"] || 0) + g.length; }
        }
      }
    }
    for (const { w, local } of candidates) {
      w.exercises = w.exercises.filter((ex) => ex.sets.length);
      if (!w.exercises.length) continue; // emptied by set-conflict
      out.push(w);
      if (stats) { stats.rpeDropped += local.rpeDropped;
        stats.warmupsExcluded += local.warmupsExcluded;
        stats.effortConflicts += local.effortConflicts;
        stats.weightConflicts += local.weightConflicts;
        stats.duplicatesRemoved += local.duplicatesRemoved || 0;
        for (const [r, n] of Object.entries(local.droppedReasons || {}))
          stats.droppedReasons[r] = (stats.droppedReasons[r] || 0) + n; }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }
  function normaliseBodyweight(payload, stats = null) {
    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload?.body_measurements) ? payload.body_measurements
      : Array.isArray(payload?.data) ? payload.data : [];
    const byDate = new Map();
    for (const m of list) {
      const date = String(pick(m, ["date", "created_at", "measured_at"]) || "").slice(0, 10);
      // SISIR68 panel edge: BW+-form is added load, never a person.
      const rawBw = pick(m, ["weight_kg", "weightKg", "weight"]);
      if (typeof rawBw === "string" && /^\s*(?:bw|bodyweight)\s*[+-]/i.test(rawBw)) continue;
      const kg = weightKgOf(m);
      if (!validDate(date) || !(kg > 0) || !Number.isFinite(kg) || kg > 1000) continue;
      if (stats && weightConflictOf(m)) stats.weightConflicts++;
      byDate.set(date, [...(byDate.get(date) || []), kg]);
    }
    // Same-day duplicates (re-weighs, sync dupes) collapse to the median.
    return [...byDate.entries()].map(([date, kgs]) => {
      const s = [...kgs].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
      return { date, kg: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2 };
    }).sort((a, b) => a.date.localeCompare(b.date));
  }

  // Routine payload from a proposal + the changes the USER approved.
  // Approval gate is enforced here, not just in the UI: no approved change
  // ids → no payload. Template ids must be resolved from read-exercise at
  // integration time; null marks "resolve before sending".
  function buildRoutinePayload(proposal, approvedChangeIds, liftName, templateId = null) {
    if (!proposal) throw new Error("no proposal to write");
    const approved = proposal.changes.filter((c) => (approvedChangeIds || []).includes(c.id));
    if (!approved.length) throw new Error("approval gate: user approved no changes — refusing write-back");
    const w1 = proposal.weeks[0];
    // Approval is semantic, not decorative: load sets are written ONLY
    // if a load-bearing change (split/volume/return-ramp) was approved.
    // Approving only "energy" writes notes, never an unapproved routine.
    const ids = approved.map((c) => c.id);
    const loadApproved = ids.some((i) => ["split", "volume", "return-ramp"].includes(i));
    return {
      routine: {
        title: `Stallpoint — ${liftName} next block`,
        folder_id: null, // default "My Routines" folder (spec)
        notes: approved.map((c) => `• ${c.label}`).join("\n"),
        exercises: loadApproved ? [{
          exercise_template_id: templateId, // null = unresolved, write refused
          // no title: exercise title is read-only in the spec; sending it
          // back is the classic round-trip 400
          sets: [
            ...(ids.includes("split") || ids.includes("return-ramp")
              ? Array.from({ length: w1.heavy.sets }, () =>
                  ({ type: "normal", weight_kg: w1.heavy.loadKg, reps: 5 })) : []),
            ...(ids.includes("split") || ids.includes("volume")
              ? Array.from({ length: w1.volumeDay.sets }, () =>
                  ({ type: "normal", weight_kg: w1.volumeDay.loadKg, reps: 10 })) : []),
          ],
        }] : [],
      },
      _approvedChangeIds: approved.map((c) => c.id),
    };
  }

  // Resolve a lift name to a Hevy exercise template id from the
  // read-exercise list. Exact normalised match, or a UNIQUE token-subset
  // match ("bench press" ⊂ "Barbell Bench Press"); ambiguous or absent
  // returns null — guessing a template would write the wrong exercise
  // into the user's routine, which is worse than asking.
  const normTitle = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function resolveTemplateId(templates, liftName) {
    const want = normTitle(liftName);
    if (!want || !Array.isArray(templates)) return null;
    const rows = templates.map((t) => ({ id: pick(t, ["id", "exercise_template_id", "template_id"]),
      title: normTitle(pick(t, ["title", "name"])) })).filter((t) => t.id != null && t.title);
    const exact = rows.filter((t) => t.title === want);
    if (exact.length === 1) return exact[0].id;
    if (exact.length > 1) return null;
    const wantTokens = new Set(want.split(" "));
    const subset = rows.filter((t) => {
      const toks = new Set(t.title.split(" "));
      return [...wantTokens].every((x) => toks.has(x));
    });
    return subset.length === 1 ? subset[0].id : null;
  }

  // ---------- Local import (gap #10) ----------
  // Try your own history without OAuth: CSV or JSON parsed entirely on
  // this device — no upload, no eval, bounded size/rows/fields/depth.
  // Imported names are data, never markup (UI escapes; formula-leading
  // characters are stripped here so a later spreadsheet export is inert).
  // SISIR57: caps sized for real histories — 4 workouts/wk x 5 lifts
  // x 4 sets = 80 rows/wk, so 20k rows/2MB refused a 5-year export
  // outright. Engine exact-output optimisations (quickselect median,
  // top-2 criterion, prefix-sum onset, LOO no-op skip) cut 10yr
  // analyse 11.7s -> ~3.7s VM, gating this raise to 60k rows / 6MB
  // (~14 years at that rate, still bounded against hostile files).
  const MAX_IMPORT_BYTES = 6_000_000, MAX_IMPORT_ROWS = 60000, MAX_FIELD = 200;
  const cleanName = (v) => String(v == null ? "" : v).slice(0, MAX_FIELD)
    .replace(/^[=+@\t\r-]+/, "").trim();
  function jsonDepth(v, depth = 0) {
    if (depth > 8) return depth;
    if (Array.isArray(v)) return Math.max(depth, ...v.slice(0, 50).map((x) => jsonDepth(x, depth + 1)), depth);
    if (v && typeof v === "object")
      return Math.max(depth, ...Object.values(v).slice(0, 50).map((x) => jsonDepth(x, depth + 1)), depth);
    return depth;
  }
  function parseLocalImport(text, filename = "", opts = {}) {
    const str = String(text == null ? "" : text);
    if (str.length > MAX_IMPORT_BYTES)
      throw new Error("import file too large (6 MB max) — trim the export and retry");
    const trimmed = str.replace(/^\uFEFF/, "").trim();
    if (!trimmed) throw new Error("import file is empty");
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      let data;
      try { data = JSON.parse(trimmed); } catch { throw new Error("import JSON did not parse"); }
      if (jsonDepth(data) > 8) throw new Error("import JSON nested too deeply");
      // SISIR64: JSON provenance parity. Before: dropped/duplicates/
      // rpeDropped hardcoded 0 -- 6 workouts in (dup + bad-date +
      // future + no-usable + 2 unusable RPE) reported a perfect
      // import. CSV already counted all of these; same field names
      // so the existing UI status text fires unchanged.
      const stats = { droppedReasons: {}, duplicatesRemoved: 0,
        rpeDropped: 0, warmupsExcluded: 0, weightConflicts: 0,
        effortConflicts: 0 };
      const workouts = normaliseWorkouts(data, opts, stats);
      const bodyweight = normaliseBodyweight(data, stats);
      if (!workouts.length) throw new Error("no usable workouts found in that JSON");
      return { workouts, bodyweight, format: "json",
        dropped: Object.values(stats.droppedReasons)
          .reduce((a, b) => a + b, 0),
        droppedReasons: stats.droppedReasons,
        duplicatesRemoved: stats.duplicatesRemoved,
        warmupsExcluded: stats.warmupsExcluded,
        weightConflicts: stats.weightConflicts, rpeDropped: stats.rpeDropped,
        effortConflicts: stats.effortConflicts };
    }
    // CSV: header row naming date,exercise,weight,reps (muscle/rpe/unit
    // optional). One row per set; rows group into date+exercise blocks.
    // The REAL Hevy export (Settings → Export & Import Data) is:
    // title,start_time,end_time,description,exercise_title,superset_id,
    // exercise_notes,set_index,set_type,weight_kg|weight_lbs,reps,
    // distance_*,duration_seconds,rpe — title is the WORKOUT name,
    // start_time is locale-shaped ("5 Jan 2026, 17:00" / US
    // "Jan 5, 2026, 5:00 PM"), set_type marks warmups, and there is NO
    // muscle column. v0.17 parsed zero rows of it (sisir4): exercise
    // column must prefer exercise_title over title, dates must parse
    // the locale shapes, warmups are not hard sets, and muscle is
    // inferred from the exercise name — counted, never silent.
    // v0.20 (sisir6) messy-CSV stress: a human re-saving that export
    // breaks it three ways — EU Excel writes semicolons + decimal
    // commas, notes contain quoted newlines (a line-split parser
    // shreds the record), slash dates are locale-ambiguous. Rules:
    // real record parser, delimiter sniffed from the header, decimal
    // commas and unit suffixes read as numbers, DMY/MDY inferred at
    // FILE level (a 25/01 anywhere proves DMY) and never guessed when
    // the file proves neither — those rows drop with the reason named.
    // Exact sync duplicates (same start_time + exercise + set_index +
    // set) dedupe; identical sets with different set_index are legit
    // training and stay. Future-dated rows drop (one day TZ grace).
    // Every drop carries a reason; the UI shows the breakdown.
    // SISIR60: month names are locale-shaped too. English-only MONTHS
    // dropped Indonesian Mei/Agustus/Oktober/Desember and German dotted
    // "5. Mai 2026" as bad-date (measured 6/14 rows) — history silently
    // truncated, autopsy judging a partial log as whole. Aliases below
    // are collision-checked: every token maps to the same month in
    // every locale that uses it (mai/mei=May, agu/ago/aou=Aug,
    // okt/out=Oct, des/dez/dic=Dec, ene=Jan, abr/avr=Apr, fev=Feb,
    // mrt/mrz/maa=Mar, set=Sep). Full names resolve by 3-letter prefix
    // inside the anchored day..year slot; juin/juil (FR Jun/Jul) are
    // the one prefix collision, resolved by 4-letter lookup first.
    const MONTHS = { jan: 1, ene: 1, feb: 2, fev: 2, mar: 3, mrt: 3,
      mrz: 3, maa: 3, apr: 4, abr: 4, avr: 4, may: 5, mai: 5, mei: 5,
      jun: 6, juin: 6, jul: 7, juil: 7, aug: 8, agu: 8, ago: 8, aou: 8,
      sep: 9, set: 9, oct: 10, okt: 10, out: 10, nov: 11, dec: 12,
      des: 12, dez: 12, dic: 12 };
    const monthOf = (token) => {
      const t = String(token || "").toLowerCase()
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return MONTHS[t.slice(0, 4)] ?? MONTHS[t.slice(0, 3)] ?? null;
    };
    const asOf = opts.asOf && validDate(opts.asOf) ? opts.asOf
      : new Date().toISOString().slice(0, 10);
    const futureLimit = new Date(Date.parse(asOf + "T00:00:00Z") + 86400000)
      .toISOString().slice(0, 10);
    // Delimiter sniff on the header line (outside quotes): the header
    // names contain none of these, so the most frequent is the sep.
    const headerLine = trimmed.split(/\r?\n/, 1)[0];
    const counts = { ",": 0, ";": 0, "\t": 0 };
    for (const c of headerLine) if (c in counts) counts[c]++;
    const delimiter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    // Record parser: quoted fields may contain the delimiter, escaped
    // quotes and newlines. Bounded by MAX_IMPORT_ROWS/MAX_FIELD.
    const parseRecords = (src) => {
      const records = []; let cells = [], cur = "", quoted = false;
      const pushCell = () => { cells.push(cur.trim().slice(0, MAX_FIELD)); cur = ""; };
      const pushRecord = () => { pushCell();
        if (cells.some((c) => c !== "")) records.push(cells); cells = []; };
      for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (quoted) {
          if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; }
          else if (c === '"') quoted = false;
          else cur += c;
        } else if (c === '"' && cur.trim() === "") { quoted = true; cur = ""; }
        else if (c === delimiter) pushCell();
        else if (c === "\n") pushRecord();
        else if (c !== "\r") cur += c;
        if (records.length > MAX_IMPORT_ROWS + 1)
          throw new Error(`import has too many rows (${MAX_IMPORT_ROWS} max)`);
      }
      if (cur !== "" || cells.length) pushRecord();
      return records;
    };
    const records = parseRecords(trimmed);
    if (records.length < 2) throw new Error("unrecognised import format — expected CSV or JSON");
    const header = records[0].map((h) => h.toLowerCase().replace(/[^a-z]/g, ""));
    // Priority order matters: exercise_title must beat title wherever
    // each sits in the header (findIndex over the header would not).
    const col = (...names) => { for (const n of names) {
      const i = header.indexOf(n); if (i >= 0) return i; } return -1; };
    const ci = { date: col("date", "starttime", "day"),
      // exercise_title BEFORE title: in a Hevy export title is the
      // workout name ("Push Day"), not the lift.
      exercise: col("exercisetitle", "exercise", "exercisename", "name", "title"),
      muscle: col("muscle", "musclegroup", "primarymusclegroup"),
      weight: col("weightkg", "weight", "kg", "weightlbs", "lbs"),
      // v0.23 (sisir9): an export can carry BOTH weight_kg and
      // weight_lbs with only the account's unit filled — picking the
      // kg column blindly parsed zero rows of a lb account's file.
      weightKg: col("weightkg", "kg"), weightLbs: col("weightlbs", "lbs"),
      reps: col("reps", "repcount"), rpe: col("rpe"),
      rir: col("rir", "repsinreserve"),
      setType: col("settype", "type"), setIndex: col("setindex"),
      superset: col("supersetid", "supersetsid"),
      duration: col("durationseconds", "durationsec", "duration"),
      distanceM: col("distancemeters", "distancemetres", "distancem",
        "distance"),
      distanceKm: col("distancekm"), distanceMiles: col("distancemiles"),
      unit: col("unit", "weightunit"),
      // v0.28: real-export notes columns, previously discarded.
      description: col("description", "workoutnotes"),
      exNotes: col("exercisenotes", "notes", "note") };
    // File-level DMY/MDY proof from numeric slash/dot dates.
    let numericOrder = null;
    if (ci.date >= 0) {
      let dmyProof = false, mdyProof = false;
      for (const cells of records.slice(1)) {
        const m = String(cells[ci.date] || "").trim()
          .match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/);
        if (!m) continue;
        if (+m[1] > 12) dmyProof = true;
        if (+m[2] > 12) mdyProof = true;
      }
      numericOrder = dmyProof && !mdyProof ? "DMY"
        : mdyProof && !dmyProof ? "MDY" : null; // conflict/none = ambiguous
    }
    // Returns {date} or {reason}: "bad-date" | "ambiguous-date" | "future-date".
    const parseImportDate = (raw) => {
      let s = String(raw || "").trim();
      let out = null;
      const iso = s.slice(0, 10);
      if (validDate(iso)) out = iso;
      // SISIR61: human re-save shapes dropped 7/8 as bad-date (measured):
      // weekday-prefixed long dates (Excel/Sheets "Monday, January 5,
      // 2026", ID "Senin, 5 Januari 2026"), ordinals ("5th Jan 2026",
      // "Jan 5th, 2026"), year-first slashes ("2026/01/05"), hyphen
      // DMY/MDY. Weekday name is redundant with the date itself, so it
      // is stripped, never cross-checked/guessed; ordinal suffix is
      // decoration on an explicit day number. 2-digit years stay
      // refused (century would be a guess).
      if (!out) s = s.replace(/^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|senin|selasa|rabu|kamis|jumat|sabtu|minggu|sen|sel|rab|kam|jum|sab|min)\.?,?\s+/i, "");
      if (!out) {
        const y = s.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?![\d])/);
        if (y) out = `${y[1]}-${String(+y[2]).padStart(2, "0")}-${String(+y[3]).padStart(2, "0")}`;
      }
      if (!out) {
        // 5 Jan 2026 / 5 Januari 2026 / 5. Mai 2026 / 5 févr. 2026 —
        // optional dots are load-bearing (panel), not polish.
        let m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\.?\s+([A-Za-z\u00C0-\u00FF]{3,})\.?\s+(\d{4})/i);
        if (!m) { const u = s.match(/^([A-Za-z\u00C0-\u00FF]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i); // Jan 5, 2026 / Mei 5, 2026
          if (u) m = [u[0], u[2], u[1], u[3]]; }
        if (m && monthOf(m[2]))
          out = `${m[3]}-${String(monthOf(m[2])).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`;
      }
      if (!out) {
        const n = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/);
        if (n) {
          if (!numericOrder) return { reason: "ambiguous-date" };
          const [d, mo] = numericOrder === "DMY" ? [+n[1], +n[2]] : [+n[2], +n[1]];
          out = `${n[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        }
      }
      if (!out || !validDate(out)) return { reason: "bad-date" }; // 31 Feb is not a day
      if (out > futureLimit) return { reason: "future-date" };
      return { date: out };
    };
    // Numbers as humans write them: "100,5" (decimal comma), "1.000,5"
    // (EU thousands), "1,000.5" (US thousands), "100 kg" / "220 lb".
    const parseNumber = (raw) => {
      let s = String(raw == null ? "" : raw).trim().toLowerCase();
      let unitLb = false, unitKg = false;
      // SISIR68: CSV BW+-added-load, same form as JSON kgSideOf.
      // bw=true lets the resolver apply column-unit semantics to a
      // bare number and lets measurements refuse the form.
      const bwM = s.match(/^(?:bw|bodyweight)\s*([+-])\s*(\d+(?:[.,]\d+)?)\s*(kgs?|lbs?|pounds?)?$/);
      if (bwM) {
        const v = Number(bwM[2].replace(",", ".")) * (bwM[1] === "-" ? -1 : 1);
        return { value: v, bw: true,
          unitLb: !!bwM[3] && /^(lbs?|pounds?)$/.test(bwM[3]),
          unitKg: !!bwM[3] && /^kgs?$/.test(bwM[3]) };
      }
      if (/^(bw|bodyweight|body weight)$/.test(s))
        return { value: 0, bw: true, unitLb, unitKg };
      const unit = s.match(/\s*(kgs?|lbs?|pounds?)$/);
      if (unit) { unitLb = /^(lbs?|pounds?)$/.test(unit[1]);
        unitKg = /^kgs?$/.test(unit[1]);
        s = s.slice(0, unit.index).trim(); }
      if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
      else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
      else if (/^-?\d+,\d+$/.test(s)) s = s.replace(",", ".");
      return { value: s === "" ? NaN : Number(s), unitLb, unitKg };
    };
    // Hevy's export has no muscle column; without inference every lift
    // lands in "Other" and muscle-volume diagnosis compares a lift
    // against the whole body. Common-name mapping only; unknown stays
    // "Other" and the inference count is reported to the user.
    const inferMuscle = (name) => {
      const n = String(name).toLowerCase();
      if (/bench|chest|pec|fly|push ?up|dip/.test(n)) return "Chest";
      if (/squat|leg press|leg extension|leg curl|hamstring|calf|glute|hip thrust|lunge|hack/.test(n)) return "Legs";
      if (/deadlift|row|pull ?up|chin ?up|lat |pulldown|back extension|shrug|dead hang/.test(n)) return "Back";
      if (/overhead|shoulder|lateral raise|face pull|arnold|upright/.test(n)) return "Shoulders";
      if (/curl|tricep|pushdown|skull/.test(n)) return "Arms";
      if (/crunch|plank|ab |abs|core/.test(n)) return "Core";
      if (/carry|sled|farmer/.test(n)) return "Back";
      return "Other";
    };
    // Per-row weight resolution (v0.23): dual kg+lbs columns fall
    // back to whichever is filled; both filled and disagreeing by
    // >3% after conversion is a counted conflict (kg wins, named in
    // the import status — never silently averaged).
    let weightConflicts = 0, rpeDropped = 0, effortConflicts = 0;
    const resolveWeightKg = (cells) => {
      if (ci.weightKg >= 0 && ci.weightLbs >= 0) {
        const k = parseNumber(cells[ci.weightKg]);
        const l = parseNumber(cells[ci.weightLbs]);
        const kgVal = Number.isFinite(k.value)
          ? (k.unitLb ? k.value * LB_TO_KG : k.value) : NaN;
        const lbVal = Number.isFinite(l.value)
          ? (l.unitKg ? l.value : l.value * LB_TO_KG) : NaN;
        if (Number.isFinite(kgVal) && Number.isFinite(lbVal)) {
          // SISIR68: bare "BW" (0) in one column is a placeholder,
          // not a veto over a real added load in the other.
          if (kgVal === 0 && lbVal !== 0) return lbVal;
          if (lbVal === 0 && kgVal !== 0) return kgVal;
          if (kgVal > 0 && Math.abs(lbVal / kgVal - 1) > 0.03)
            weightConflicts++;
          return kgVal;
        }
        return Number.isFinite(kgVal) ? kgVal : lbVal;
      }
      const { value, unitLb, unitKg } = parseNumber(cells[ci.weight]);
      const headerLb = /lbs/.test(header[ci.weight]);
      const unitColLb = ci.unit >= 0 &&
        /^(lbs?|pounds?)$/i.test(cells[ci.unit] || "");
      // Explicit kg suffix beats an lbs header/unit column (SISIR67).
      return !unitKg && (headerLb || unitLb || unitColLb)
        ? value * LB_TO_KG : value;
    };
    // RPE as humans write it: "8", "8.5", "@8", "8/10", "RPE 8".
    // Present-but-unusable (11, 0, "hard") is counted, not silent.
    // SISIR69: RIR-labelled cells ("RIR 2" / "2 RIR") convert
    // RPE = 10 - RIR, same rule as JSON effortOf.
    const parseRpe = (raw) => {
      const s = String(raw == null ? "" : raw).trim().toLowerCase();
      if (!s) return { value: NaN, present: false };
      const rir = rirStringRpe(s);
      if (rir !== null) return { value: rir, present: true };
      const m = s.match(/^(?:rpe\s*)?@?\s*(\d+(?:[.,]\d+)?)\s*(?:\/\s*10)?$/);
      return { value: m ? parseFloat(m[1].replace(",", ".")) : NaN,
        present: true };
    };
    // Reps with unambiguous suffixes: "5x"/"5 reps" is 5. A range
    // ("5-6") stays a dropped row with a named reason (sisir6 rule:
    // never guess a logged value).
    const parseReps = (raw) => {
      const s = String(raw == null ? "" : raw).trim().toLowerCase();
      const m = s.match(/^(\d+)\s*(?:x|reps?)?$/) || s.match(/^[x\u00D7]\s*(\d+)$/);
      if (m) return +m[1];
      // SISIR74: integer-valued float export "10.0" is 10; fractional
      // "10.5" reps is not a logged set (was kept as 10.5 reps).
      const f = s.match(/^(\d+)[.,]0+$/);
      return f ? +f[1] : NaN;
    };
    const reasons = {};
    const drop = (reason) => { reasons[reason] = (reasons[reason] || 0) + 1; };
    const droppedTotal = () => Object.values(reasons).reduce((a, b) => a + b, 0);
    // Hevy's second export file: measurement_data.csv (date,weight_kg,
    // fat_percent,…) — bodyweight only, no exercises. It is the one
    // route to the bodyweight cause without the ungranted OAuth scope.
    if (ci.exercise < 0 && ci.reps < 0 && ci.date >= 0 && ci.weight >= 0) {
      const byDate = new Map(); let duplicatesRemoved = 0;
      for (const cells of records.slice(1)) {
        const { date, reason } = parseImportDate(cells[ci.date]);
        // SISIR68 panel edge: BW+-form in measurements is added
        // load notation, not a bodyweight reading -- drop named.
        const rawMeas = [ci.weightKg, ci.weightLbs, ci.weight]
          .filter((i) => i >= 0).map((i) => cells[i]).join(" ");
        if (/(?:bw|bodyweight)\s*[+-]/i.test(rawMeas)) { drop("bad-weight"); continue; }
        const kg = resolveWeightKg(cells);
        if (!date) { drop(reason); continue; }
        if (!(kg > 20) || kg > 500) { drop("bad-weight"); continue; }
        if (byDate.has(date)) duplicatesRemoved++;
        byDate.set(date, [...(byDate.get(date) || []), +kg.toFixed(2)]);
      }
      // Same-day re-weighs/sync dupes collapse to the median (as the
      // JSON path already did), counted — never two points one day.
      const bodyweight = [...byDate.entries()].map(([date, kgs]) => {
        const sorted = [...kgs].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
        return { date, kg: sorted.length % 2 ? sorted[mid]
          : +((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2) };
      }).sort((a, b) => a.date.localeCompare(b.date));
      if (!bodyweight.length) throw new Error("no usable rows found in that CSV");
      return { workouts: [], bodyweight, format: "csv-measurements",
        dropped: droppedTotal(), droppedReasons: reasons, duplicatesRemoved,
        delimiter, warmupsExcluded: 0, muscleInferred: 0,
        weightConflicts, rpeDropped, effortConflicts };
    }
    if (ci.date < 0 || ci.exercise < 0 ||
        (ci.reps < 0 && ci.duration < 0 && ci.distanceM < 0 &&
         ci.distanceKm < 0))
      throw new Error("CSV needs date, exercise, and reps/duration/distance columns");
    const byDay = new Map(); let warmupsExcluded = 0, duplicatesRemoved = 0;
    const muscleInferredNames = new Set(), seenRows = new Map();
    for (const cells of records.slice(1)) {
      const setType = ci.setType >= 0 ? String(cells[ci.setType] || "").toLowerCase() : "";
      // "warmup" / "warm_up" / "Warm Up" / "warm-up" / "warm up set"
      // are one thing; counted as hard sets they inflate volume.
      if (setType.replace(/[^a-z]/g, "").startsWith("warmup"))
        { warmupsExcluded++; continue; }
      const { date, reason } = parseImportDate(cells[ci.date]);
      const name = cleanName(cells[ci.exercise]);
      let weightKg = ci.weight >= 0 ? resolveWeightKg(cells) : 0;
      const reps = ci.reps >= 0 ? parseReps(cells[ci.reps]) : 0;
      const durationSec = ci.duration >= 0
        ? durationSecOf({ duration_seconds: cells[ci.duration] }) : 0;
      const distanceM = distanceMOf({
        distance_meters: ci.distanceM >= 0 ? cells[ci.distanceM] : null,
        distance_km: ci.distanceKm >= 0 ? cells[ci.distanceKm] : null,
        distance_miles: ci.distanceMiles >= 0
          ? cells[ci.distanceMiles] : null });
      const rpeParsed = ci.rpe >= 0 ? parseRpe(cells[ci.rpe])
        : { value: NaN, present: false };
      // SISIR69: dedicated rir column is the fallback source; blank
      // cell is absent, never RIR 0 (panel). Explicit RPE wins,
      // disagreement >0.5 counts as effortConflicts.
      const rirCell = ci.rir >= 0 ? String(cells[ci.rir] || "").trim() : "";
      const rirRpe = rirCell
        ? rirToRpe(Number(rirCell.replace(",", "."))) : NaN;
      let rpe = rpeParsed.value;
      if (!(rpe > 0 && rpe <= 10) && rirRpe > 0 && rirRpe <= 10) rpe = rirRpe;
      else if (rpe > 0 && rpe <= 10 && rirRpe > 0 && rirRpe <= 10
          && Math.abs(rpe - rirRpe) > 0.5) effortConflicts++;
      if ((rpeParsed.present || rirCell) && !(rpe > 0 && rpe <= 10))
        rpeDropped++;
      if (!date) { drop(reason); continue; }
      if (!name) { drop("no-exercise"); continue; }
      // SISIR74 (agy-work leg02 + panel Carbon panel-sisir74):
      // compound reps "10+2" rest-pause dropped as generic no-reps
      // and compound weight "2x17.5" silently became weightKg 0
      // (manufactured stall). Both now drop with a NAMED reason;
      // never summed/guessed (10+2 != straight 12 for e1RM, 2x17.5
      // per-hand vs total is ambiguous). Empty weight (metric/BW
      // set) and empty reps with duration/distance stay valid.
      const rawReps = ci.reps >= 0 ? String(cells[ci.reps] || "").trim() : "";
      if (!((reps > 0 && reps <= 1000) || durationSec > 0 ||
            distanceM > 0)) {
        drop(rawReps ? "bad-reps" : "no-reps"); continue; }
      const rawWeight = [ci.weightKg, ci.weightLbs, ci.weight]
        .filter((i) => i >= 0)
        .map((i) => String(cells[i] || "").trim()).filter(Boolean);
      if (!Number.isFinite(weightKg) && rawWeight.length)
        { drop("bad-weight"); continue; }
      if (!Number.isFinite(weightKg)) weightKg = 0; // metric set, no load logged
      if (weightKg < -200 || weightKg > 1000)
        { drop("bad-weight"); continue; } // negative = assistance, kept
      // Sync duplicate: identical start_time + exercise + set_index +
      // set. Without set_index identical rows are legit sets — kept.
      // SISIR75: same start_time+exercise+set_index with a DIFFERENT
      // payload (60 vs 100) kept BOTH before (sync/edit conflict,
      // false top-set masks stall). Panel Carbon High+Medium
      // panel-sisir75: option A (keep first) rejected - row order
      // does not prove which is the edit; drop the whole conflict
      // group named set-conflict, order-independent. Key carries raw
      // start_time (clock included) so two-a-day stays distinct;
      // date-only exports cannot separate sessions (named hole).
      let pendingGroup = null;
      if (ci.setIndex >= 0 && String(cells[ci.setIndex] || "").trim() !== "") {
        const key = [cells[ci.date], name,
          String(cells[ci.setIndex]).trim()].join("\u0000");
        const payload = JSON.stringify([setType, weightKg, reps,
          durationSec, distanceM, rpe > 0 && rpe <= 10 ? rpe : 0]);
        const g = seenRows.get(key);
        if (!g) {
          pendingGroup = { payload, setObj: null, exObj: null,
            dup: 0, n: 1, conflict: false };
          seenRows.set(key, pendingGroup);
        } else if (g.conflict) { drop("set-conflict"); continue; }
        else if (g.payload === payload) {
          g.dup++; g.n++; duplicatesRemoved++; continue;
        } else {
          g.conflict = true; duplicatesRemoved -= g.dup;
          if (g.setObj && g.exObj) {
            const ix = g.exObj.sets.indexOf(g.setObj);
            if (ix >= 0) g.exObj.sets.splice(ix, 1);
          }
          for (let k = 0; k < g.n + 1; k++) drop("set-conflict");
          continue;
        }
      }
      if (!byDay.has(date)) byDay.set(date, new Map());
      const day = byDay.get(date);
      if (ci.description >= 0) {
        const desc = String(cells[ci.description] || "").trim().slice(0, 500);
        if (desc && !day._description) day._description = desc;
        else if (desc && day._description && !day._description.includes(desc))
          day._description = (day._description + " " + desc).slice(0, 500);
      }
      if (!day.has(name)) {
        let muscle = cleanName(ci.muscle >= 0 ? cells[ci.muscle] : "");
        if (!muscle) { muscle = inferMuscle(name); if (muscle !== "Other") muscleInferredNames.add(name); }
        day.set(name, { name, muscle, templateId: null, supersetId: null, sets: [] });
      }
      const ex = day.get(name);
      if (ci.exNotes >= 0) {
        const nt = String(cells[ci.exNotes] || "").trim().slice(0, 500);
        // Notes repeat on every set row of the block; keep each
        // distinct note once, never one copy per set.
        if (nt && !(ex.notes || "").includes(nt))
          ex.notes = ex.notes ? (ex.notes + " " + nt).slice(0, 500) : nt;
      }
      // v0.26: superset_id per row; any tagged row tags the block
      // (AM solo + PM superset same day merges in the engine anyway).
      if (ci.superset >= 0) {
        const ss = String(cells[ci.superset] || "").trim();
        if (ss && ss !== "0") ex.supersetId = ss;
      }
      if (ex.sets.length >= 100) { drop("set-cap"); continue; }
      const tNorm = setType.replace(/[^a-z]/g, "");
      const csvSetType = tNorm.startsWith("drop") ? "dropset"
        : tNorm.startsWith("fail") ? "failure" : null;
      const setObj = { weightKg, reps: reps > 0 ? reps : 0,
        ...(rpe > 0 && rpe <= 10 ? { rpe } : {}),
        ...(durationSec ? { durationSec } : {}),
        ...(distanceM ? { distanceM: +distanceM.toFixed(2) } : {}),
        ...(csvSetType ? { setType: csvSetType } : {}) };
      ex.sets.push(setObj);
      if (pendingGroup) { pendingGroup.setObj = setObj; pendingGroup.exObj = ex; }
    }
    const workouts = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, day]) => ({ date,
        ...(day._description ? { description: day._description } : {}),
        exercises: [...day.values()].filter((e) => e.sets.length) }));
    if (!workouts.length) throw new Error("no usable rows found in that CSV");
    return { workouts, bodyweight: [], format: "csv", dropped: droppedTotal(),
      droppedReasons: reasons, duplicatesRemoved, delimiter,
      warmupsExcluded, muscleInferred: muscleInferredNames.size,
      weightConflicts, rpeDropped, effortConflicts };
  }


  // SISIR58: second workout import merges, never replaces. Before,
  // public/app.js assigned localImport.workouts = parsed.workouts, so
  // split exports (by year/device) silently lost the first file.
  // Identity = canonical date+exercises+sets: exact re-import dedupes;
  // same date with different content is kept BOTH (partial overlap can
  // double-count shared sets) but counted as dateConflicts so the UI
  // warns instead of silently inflating volume.
  function mergeLocalWorkouts(existing, incoming) {
    const canon = (w) => JSON.stringify([w.date,
      (w.exercises || []).map((e) => [e.name,
        (e.sets || []).map((x) => [x.weightKg, x.reps,
          x.durationSec || 0, x.distanceM || 0, x.rpe || 0])])]);
    const seen = new Set(), byDate = new Map(), out = [];
    let added = 0, duplicates = 0, dateConflicts = 0;
    for (const w of existing || []) {
      const k = canon(w); if (seen.has(k)) continue;
      seen.add(k); out.push(w);
      byDate.set(w.date, (byDate.get(w.date) || 0) + 1);
    }
    for (const w of incoming || []) {
      const k = canon(w);
      if (seen.has(k)) { duplicates++; continue; }
      seen.add(k); out.push(w); added++;
      if (byDate.get(w.date)) dateConflicts++;
      byDate.set(w.date, (byDate.get(w.date) || 0) + 1);
    }
    out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return { workouts: out, added, duplicates, dateConflicts };
  }


  // SISIR59: decode import BYTES, not file.text() (UTF-8-only). A Hevy
  // export re-saved in Excel as "Unicode text" is UTF-16LE+BOM and
  // tab-delimited; via text() it reached the parser as replacement
  // chars + NULs and died "no usable rows found" (measured). An .xlsx
  // upload died "unrecognised import format" with no next step.
  // Sniff: zip/OLE2 magic -> named refusal (save as CSV); UTF-16LE/BE
  // BOM -> decode; no BOM but NULs parked on one byte parity (ASCII
  // UTF-16) -> decode that parity; otherwise UTF-8 (BOM stripped by
  // the parser). Byte cap is the caller's; decoded text still faces
  // parseLocalImport's own size/row caps.
  function decodeImportBytes(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (b.length > MAX_IMPORT_BYTES)
      throw new Error("import file too large (6 MB max) — trim the export and retry");
    const magic = (sig) => sig.every((v, i) => b[i] === v);
    if (magic([0x50, 0x4b, 0x03, 0x04]) || magic([0x50, 0x4b, 0x05, 0x06]) ||
        magic([0xd0, 0xcf, 0x11, 0xe0]))
      throw new Error("that is an Excel workbook (.xlsx/.xls), not a CSV — " +
        "in Excel use Save As → CSV (or export CSV from Hevy) and retry");
    const dec = (label, buf) => new TextDecoder(label).decode(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return dec("utf-16le", b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return dec("utf-16be", b.subarray(2));
    // BOM-less UTF-16: ASCII text parks NULs on odd bytes (LE) or even
    // bytes (BE). Require a strong one-sided signal in the first 1KB
    // so binary garbage / UTF-8 with a stray NUL is not "decoded".
    const n = Math.min(b.length, 1024);
    let oddNul = 0, evenNul = 0, pairs = 0;
    for (let i = 0; i + 1 < n; i += 2) {
      pairs++;
      if (b[i + 1] === 0 && b[i] !== 0) oddNul++;
      if (b[i] === 0 && b[i + 1] !== 0) evenNul++;
    }
    if (pairs >= 16 && oddNul / pairs > 0.3 && evenNul === 0)
      return dec("utf-16le", b);
    if (pairs >= 16 && evenNul / pairs > 0.3 && oddNul === 0)
      return dec("utf-16be", b);
    return dec("utf-8", b);
  }

  // ---------- Clients ----------
  class MockHevyClient {
    constructor(athlete) { this.athlete = athlete; this.writes = []; this.mode = "mock"; }
    async getAthleteData() {
      return { workouts: this.athlete.workouts, bodyweight: this.athlete.bodyweight };
    }
    async createRoutine(payload) {
      if (!payload || !payload._approvedChangeIds || !payload._approvedChangeIds.length)
        throw new Error("approval gate: mock refuses unapproved write-back");
      this.writes.push(payload);
      return { ok: true, mocked: true, routineId: `mock-${this.writes.length}` };
    }
  }

  class HevyClient {
    // fetchFn + getAccessToken injected: token custody stays with the backend
    // session, never in localStorage, never in this repo.
    constructor({ fetchFn, getAccessToken, config = CONFIG, sleep, maxRetries = 2, maxPages = 200, cacheTtlMs = 300000, now = () => Date.now() }) {
      if (!fetchFn || !getAccessToken) throw new Error("HevyClient needs fetchFn + getAccessToken");
      // The bearer token rides every request: plaintext apiBase = token leak.
      let api; try { api = new URL(config.apiBase); } catch { api = null; }
      if (!api || !(api.protocol === "https:" ||
          (api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname))))
        throw new Error("HevyClient apiBase must be https (http only for loopback dev)");
      Object.assign(this, { fetchFn, getAccessToken, config, mode: "live", maxRetries, maxPages, cacheTtlMs, now, _cache: null,
        sleep: sleep || ((ms) => new Promise((r) => setTimeout(r, ms))) });
    }
    async #get(path, params = {}) {
      const q = new URLSearchParams(params);
      // GETs retry on 429/5xx (Retry-After honoured, capped). POSTs never
      // retry: a duplicated routine is worse than a failed write.
      for (let attempt = 0; ; attempt++) {
        const res = await this.fetchFn(`${this.config.apiBase}${path}?${q}`, {
          headers: { Authorization: `Bearer ${await this.getAccessToken()}` },
        });
        if (res.ok) return res.json();
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= this.maxRetries) {
          const err = new Error(res.status === 401
            ? "Hevy session expired (401) — reconnect the account; not retried"
            : `Hevy GET ${path} → ${res.status}`);
          err.status = res.status;
          err.code = res.status === 401 ? "unauthorized" : "http-error";
          throw err;
        }
        const ra = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
        await this.sleep(Math.min(5000, ra > 0 ? ra * 1000 : 250 * 2 ** attempt));
      }
    }
    async #paginate(path, key) {
      const out = []; let page = 1;
      for (;;) {
        const data = await this.#get(path, { page, pageSize: this.config.maxPageSize });
        const items = Array.isArray(data) ? data : data[key] || data.data || [];
        out.push(...items);
        const pageCount = data.page_count ?? data.pageCount;
        if (!items.length || items.length < this.config.maxPageSize ||
            (pageCount && page >= pageCount)) break;
        if (++page > this.maxPages)
          throw new Error(`Hevy pagination exceeded ${this.maxPages} pages on ${path} — refusing an unbounded crawl`);
      }
      return out;
    }
    // pageSize caps at 10, so a full history is many requests: cache the
    // normalised result (default 5 min) and share one in-flight fetch.
    // A routine write invalidates — the next read must see our own change.
    async getAthleteData({ force = false } = {}) {
      if (!force && this._cache && this.now() - this._cache.at < this.cacheTtlMs)
        return this._cache.promise;
      const promise = (async () => {
        // read-body-measurement is NOT granted: never call it live.
        // bodyweight [] means UNAVAILABLE (capability flag), not stable.
        const workouts = await this.#paginate(this.config.paths.workouts, "workouts");
        return { workouts: normaliseWorkouts(workouts,
            { asOf: new Date(this.now()).toISOString().slice(0, 10) }),
          bodyweight: [],
          capabilities: { bodyweight: false, exerciseTemplates: false } };
      })();
      this._cache = { at: this.now(), promise };
      promise.catch(() => { if (this._cache && this._cache.promise === promise) this._cache = null; });
      return promise;
    }
    async createRoutine(payload) {
      if (!payload || !payload._approvedChangeIds || !payload._approvedChangeIds.length)
        throw new Error("approval gate: refusing unapproved write-back");
      // No read-exercise scope: a template id must come from the user's
      // own workout history. Null here = unresolved — refuse, never guess.
      const exs = payload.routine && payload.routine.exercises || [];
      if (exs.some((e) => e.exercise_template_id == null)) {
        const err = new Error("exercise template id unresolved (no read-exercise scope) — refusing write");
        err.code = "template-unresolved"; throw err;
      }
      const { _approvedChangeIds, ...body } = payload;
      const res = await this.fetchFn(`${this.config.apiBase}${this.config.paths.routines}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await this.getAccessToken()}`,
                   "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = new Error(res.status === 401
          ? "Hevy session expired (401) — reconnect the account; write not retried"
          : `Hevy POST routines → ${res.status}`);
        err.status = res.status;
        err.code = res.status === 401 ? "unauthorized" : "http-error";
        throw err;
      }
      this._cache = null;
      return res.json();
    }
  }

  const api = { SCOPES, CONFIG, randomState, generateCodeVerifier, codeChallengeS256,
    buildAuthorizeUrl, parseCallback, exchangeCode,
    normaliseSet, normaliseWorkout, normaliseWorkouts, normaliseBodyweight,
    buildRoutinePayload, resolveTemplateId, parseLocalImport, mergeLocalWorkouts, decodeImportBytes, MockHevyClient, HevyClient };
  if (typeof module !== "undefined") module.exports = api; else root.HevyAdapter = api;
})(typeof window !== "undefined" ? window : globalThis);
