/** localStorage / sessionStorage that never throw (sandboxed frames may block storage); falls back to memory. */
function safe(get: () => Storage) {
  const mem = new Map<string, string>();
  const s = () => { try { return get(); } catch { return null; } };
  return {
    getItem(k: string): string | null { try { const st = s(); if (st) return st.getItem(k); } catch { /* blocked */ } return mem.get(k) ?? null; },
    setItem(k: string, v: string) { mem.set(k, v); try { s()?.setItem(k, v); } catch { /* blocked */ } },
    removeItem(k: string) { mem.delete(k); try { s()?.removeItem(k); } catch { /* blocked */ } },
  };
}
export const safeLocal = safe(() => localStorage);
export const safeSession = safe(() => sessionStorage);
