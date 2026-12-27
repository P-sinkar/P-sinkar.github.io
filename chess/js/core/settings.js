// Settings live in the visitor's browser with their games.
import { db } from './db.js';

export const DEFAULTS = {
  usernames: [],
  engine: { depth: 14, maxMoveTimeMs: 3000, multiPv: 3, workers: 0, hashMb: 32 }, // workers 0 = automatic
  chesscom: { username: '', months: 3, timeClasses: ['rapid', 'blitz', 'daily'], maxGames: 25 },
};
export const TIME_CLASSES = ['bullet', 'blitz', 'rapid', 'daily'];

const int = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const names = (v) => (Array.isArray(v) ? v : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 10);

export function sanitize(raw) {
  const e = { ...DEFAULTS.engine, ...(raw && raw.engine) };
  const c = { ...DEFAULTS.chesscom, ...(raw && raw.chesscom) };
  return {
    usernames: names(raw && raw.usernames),
    engine: {
      depth: int(e.depth, 8, 30, 14), maxMoveTimeMs: int(e.maxMoveTimeMs, 200, 60000, 3000), multiPv: 3,
      workers: int(e.workers, 0, 32, 0), hashMb: int(e.hashMb, 16, 256, 32),
    },
    chesscom: {
      username: String(c.username || '').trim(), months: int(c.months, 1, 36, 3), maxGames: int(c.maxGames, 0, 1000, 25),
      timeClasses: (Array.isArray(c.timeClasses) ? c.timeClasses : []).filter((t) => TIME_CLASSES.includes(t)),
    },
  };
}

export const loadSettings = async () => sanitize(await db.get('kv', 'settings'));
export async function saveSettings(next) {
  const clean = sanitize(next);
  await db.setKv('settings', clean);
  return clean;
}
