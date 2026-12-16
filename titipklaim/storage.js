// SISIR59: storage must never kill the flow. Before, 16 sites touched
// localStorage/sessionStorage bare — including claim-page boot
// (language read at module top level) and a sessionStorage.removeItem
// AFTER funds locked on-chain but BEFORE the claim link was shown.
// With site data blocked or in a sandboxed iframe without
// allow-same-origin, even reading window.localStorage throws
// SecurityError synchronously: claim page dead before init, or a
// successful lock whose link never appears. Quota-full throws on
// setItem the same way mid-flow.
//
// safeGet/safeSet/safeRemove never throw. A failed write lands in a
// per-area in-memory map so the same-tab flow (wallet secret, pending
// activation, sent history, journal) keeps working; persistence
// across reload is lost in that environment and nothing pretends
// otherwise. A successful real write clears the memory shadow so the
// real store stays authoritative (cross-tab journal reads included).
// removeItem clears BOTH stores, so a cleared pending secret cannot
// resurrect from memory.
export function createStorage(env = {}) {
  const memory = { local: new Map(), session: new Map() };
  const backend = (area) => {
    try {
      return env[area] ?? globalThis[area === "local" ? "localStorage" : "sessionStorage"];
    } catch { return null; } // sandboxed/blocked: getter itself throws
  };
  return {
    get(area, key) {
      if (memory[area].has(key)) return memory[area].get(key);
      try { return backend(area)?.getItem(key) ?? null; }
      catch { return null; }
    },
    set(area, key, value) {
      try {
        const b = backend(area);
        if (!b) throw new Error("storage unavailable");
        b.setItem(key, value);
        memory[area].delete(key);
        return true; // persisted
      } catch {
        memory[area].set(key, value);
        return false; // memory-only for this tab
      }
    },
    remove(area, key) {
      memory[area].delete(key);
      try { backend(area)?.removeItem(key); } catch { /* already gone */ }
    },
  };
}
const store = createStorage();
export const safeGet = (area, key) => store.get(area, key);
export const safeSet = (area, key, value) => store.set(area, key, value);
export const safeRemove = (area, key) => store.remove(area, key);
