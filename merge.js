// Pure functions for validating and merging data. No DOM or network access.
(function (root) {
  const TOMBSTONE_TTL = 90 * 24 * 60 * 60 * 1000; // deletes are kept for 90 days so they reach every device

  const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
  const nonNeg = v => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 100000) : 0;
  };

  // Returns a clean workout, or null if invalid. Guards against corrupt or malicious files.
  function sanitizeWorkout(w) {
    if (!w || typeof w !== 'object') return null;
    const id = str(w.id, 64);
    if (!id) return null;
    const updatedAt = Number.isFinite(+w.updatedAt) ? +w.updatedAt : 0;
    if (w.deleted === true) return { id, deleted: true, updatedAt };
    const date = str(w.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const exercises = (Array.isArray(w.exercises) ? w.exercises : []).slice(0, 100)
      .map(e => ({
        name: str(e && e.name, 120).trim(),
        sets: (Array.isArray(e && e.sets) ? e.sets : []).slice(0, 100)
          .map(s => ({ reps: Math.round(nonNeg(s && s.reps)), kg: nonNeg(s && s.kg) }))
      }))
      .filter(e => e.name && e.sets.length);
    if (!exercises.length) return null;
    return { id, date, notes: str(w.notes, 5000), exercises, updatedAt };
  }

  function sanitizeState(d) {
    const list = d && Array.isArray(d.workouts) ? d.workouts : null;
    if (!list) return null;
    return { workouts: list.map(sanitizeWorkout).filter(Boolean) };
  }

  // Which of two versions of the same workout wins. Deterministic, so every device ends up identical.
  function newer(a, b) {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
    if (!!a.deleted !== !!b.deleted) return a.deleted ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  }

  function mergeStates(a, b, now = Date.now()) {
    const map = new Map();
    for (const w of [...((a && a.workouts) || []), ...((b && b.workouts) || [])]) {
      const cur = map.get(w.id);
      map.set(w.id, cur ? newer(cur, w) : w);
    }
    const workouts = [...map.values()]
      .filter(w => !(w.deleted && now - w.updatedAt > TOMBSTONE_TTL))
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return { workouts };
  }

  function sameState(a, b) {
    const key = s => JSON.stringify([...s.workouts].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)));
    return key(a) === key(b);
  }

  const api = { sanitizeWorkout, sanitizeState, mergeStates, sameState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GPMerge = api;
})(typeof window !== 'undefined' ? window : globalThis);
