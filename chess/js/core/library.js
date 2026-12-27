// Everything the pages need: the game library, the analysis queue and the Chess.com sync. All of it runs in this browser.
import { db } from './db.js';
import { parseAll, parseGame } from './pgn.js';
import { analyzeGame } from './analyzer.js';
import { EnginePool, autoWorkers } from './engine.js';
import { fetchRecentGames } from './chesscom.js';
import { loadSettings, saveSettings } from './settings.js';
import { makeReport, entryOf, restore } from './report.js';
import { Folder } from './folder.js';
import * as stats from './stats.js';

const BACKUP_FORMAT = 'chess-analyzer-backup';

class Library {
  constructor() {
    this.index = new Map(); // id -> summary of an analysed game
    this.games = new Map(); // id -> { fp, date } of every stored game
    this.byFp = new Map(); // fingerprint -> id, so the same game under another id is recognised
    this.synced = { ids: new Set(), fps: new Set() }; // games a sync must not add again, deleted ones included
    this.settings = null;
    this.engine = { state: 'idle', name: '', error: '' }; // idle | starting | ready | failed
    this.pool = null;
    this.pending = [];
    this.current = null;
    this.paused = false;
    this.syncing = false;
    this.elsewhere = false; // another tab is doing the analysis
    this._cancelled = new Set();
    this._resume = null;
    this._pumping = false;
    this._subs = new Set();
    this.folder = new Folder(() => this._emit('folder'));
    this.tabs = 'BroadcastChannel' in window ? new BroadcastChannel('chess-analyzer') : null;
  }

  on(fn) { this._subs.add(fn); return () => this._subs.delete(fn); }
  _emit(type, data) { for (const fn of [...this._subs]) { try { fn(type, data); } catch (e) { console.error(e); } } }

  async open() {
    this.settings = await loadSettings();
    const synced = await db.get('kv', 'synced');
    if (synced) this.synced = { ids: new Set(synced.ids), fps: new Set(synced.fps) };
    await this._readIndex();
    try { await this.folder.restore(); } catch (e) { console.warn('Folder could not be restored', e); }
    if (this.tabs) {
      this.tabs.onmessage = async (e) => {
        if (e.data === 'settings') { this.settings = await loadSettings(); this._emit('settings'); return; }
        await this._readIndex();
        this.pending = this.pending.filter((g) => this.games.has(g.id) && (g.force || !this.index.has(g.id)));
        this._emit('games');
        this._emit('queue');
        await this._queueUnfinished(); // so the work still gets done if the tab that added the games is closed
      };
    }
    await this._queueUnfinished();
    if (this.folder.state === 'connected') this._syncFolder().catch(() => {});
  }

  async _readIndex() {
    const [entries, games] = await Promise.all([db.all('index'), db.all('games')]);
    this.index = new Map(entries.map((e) => [e.id, e]));
    this.games.clear(); this.byFp.clear();
    for (const g of games) this._know(g);
  }
  _know({ id, fp, date }) { this.games.set(id, { fp, date }); if (!this.byFp.has(fp)) this.byFp.set(fp, id); }
  _tellTabs(what = 'games') { if (this.tabs) this.tabs.postMessage(what); }

  // Games added earlier whose analysis never finished, for example because the page was closed.
  async _queueUnfinished() {
    const ids = [...this.games].filter(([id]) => !this.index.has(id) && !this.isQueued(id)).sort((a, b) => (b[1].date || '').localeCompare(a[1].date || ''));
    for (const [id] of ids) {
      const g = await db.get('games', id);
      if (g) this.pending.push({ ...parseGame(g.pgn), id });
    }
    if (ids.length) { this._emit('queue'); this._pump(); }
  }

  // ---------------------------------------------------------------- reading
  names() { return stats.resolveMe([...this.index.values()], this._usernames()).names; }
  _usernames() { return [...this.settings.usernames, this.settings.chesscom.username].filter(Boolean); }

  list() {
    const names = this.names();
    return [...this.index.values()].map((e) => {
      const side = stats.mySide(e, names);
      return { ...e, plies: e.summary.plies, accuracy: e.summary.accuracy, counts: e.summary.counts, side, outcome: side ? stats.outcome(e.result, side) : null };
    }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }
  async report(id) {
    const rep = await db.get('reports', id);
    if (!rep) throw new Error('Game not found');
    return { ...rep, side: stats.mySide(rep.meta, this.names()) };
  }
  async pgn(id) { const g = await db.get('games', id); if (!g) throw new Error('Game not found'); return g.pgn; }
  dashboard(filter) { return stats.dashboard([...this.index.values()], this._usernames(), filter); }
  practice() { return stats.practicePool([...this.index.values()], this._usernames()); }
  get workers() { return this.settings.engine.workers || autoWorkers(); }

  // ---------------------------------------------------------------- adding and removing
  isQueued(id) { return (this.current && this.current.id === id) || this.pending.some((g) => g.id === id); }
  _isKnown(game) { return this.games.has(game.id) || this.byFp.has(game.fp); }

  async addPgn(text) {
    const { games, errors } = parseAll(text);
    return { ...await this._add(games), invalid: errors.length };
  }
  async _add(games) {
    const fresh = [];
    for (const g of games) if (!this._isKnown(g)) { this._know({ id: g.id, fp: g.fp, date: g.meta.date }); fresh.push(g); }
    if (fresh.length) {
      try { await db.putGames(fresh.map(gameRecord)); } catch (e) { await this._readIndex(); throw storageError(e); }
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); // ask the browser not to clear it
      this.pending.push(...fresh);
      this._emit('queue');
      this._tellTabs();
      for (const g of fresh) this._toFolder(g.id, 'write');
      this._pump();
    }
    return { added: fresh.length, duplicates: games.length - fresh.length };
  }

  async remove(id) {
    this.pending = this.pending.filter((g) => g.id !== id);
    if (this.current && this.current.id === id) { this._cancelled.add(id); this._wake(); }
    const known = this.games.get(id);
    await this._remember([{ id, fp: known && known.fp }]); // a deleted game must not come back with the next sync
    await db.removeGame(id);
    this.index.delete(id);
    this.games.delete(id);
    if (known && this.byFp.get(known.fp) === id) this.byFp.delete(known.fp);
    this._toFolder(id, 'remove');
    this._tellTabs();
    this._emit('games');
    this._emit('queue');
  }

  async reanalyse(id) {
    if (this.isQueued(id)) return;
    this.pending.unshift({ ...parseGame(await this.pgn(id)), id, force: true });
    this._emit('queue');
    this._pump();
  }

  async clearAll() {
    this.pending = [];
    if (this.current) { this._cancelled.add(this.current.id); this._wake(); }
    await this.folder.forget(); // files in the visitor's folder are theirs: they stay
    await db.clear(['games', 'reports', 'index', 'cache']);
    await db.setKv('synced', undefined);
    this.synced = { ids: new Set(), fps: new Set() };
    this.index.clear(); this.games.clear(); this.byFp.clear();
    this._tellTabs();
    this._emit('games');
    this._emit('queue');
  }

  async saveSettings(patch) {
    this.settings = await saveSettings({ ...this.settings, ...patch, engine: { ...this.settings.engine, ...patch.engine }, chesscom: { ...this.settings.chesscom, ...patch.chesscom } });
    this._tellTabs('settings');
    this._emit('settings');
  }

  // ---------------------------------------------------------------- analysis
  setPaused(on) { this.paused = on; if (!on) { this._wake(); this._pump(); } this._emit('queue'); }
  _wake() { if (this._resume) { this._resume(); this._resume = null; } }
  _pausePoint() { return new Promise((resolve) => { const before = this._resume; this._resume = () => { if (before) before(); resolve(); }; }); }

  async _enginePool() {
    const { hashMb } = this.settings.engine;
    if (this.pool && (this.pool.size !== this.workers || this.pool.hashMb !== hashMb)) { this.pool.stop(); this.pool = null; }
    if (!this.pool) this.pool = new EnginePool({ workers: this.workers, hashMb });
    if (this.engine.state !== 'ready') this._setEngine('starting');
    try { await this.pool.start(); } catch (e) { this.pool.stop(); this.pool = null; this._setEngine('failed', e.message); throw e; }
    this._setEngine('ready');
    return this.pool;
  }
  _setEngine(state, error = '') { this.engine = { state, error, name: this.pool ? this.pool.name : '' }; this._emit('engine'); }
  // Starts the engines if needed; used by "Check engine" and by "Try again" after a failure.
  async checkEngine() { await this._enginePool(); this._pump(); }

  // One game at a time, in one tab at a time: tabs share the library, so two of them would do the same work twice.
  async _pump() {
    if (this._pumping || this.paused || !this.pending.length) return;
    this._pumping = true;
    try {
      if (navigator.locks) {
        const free = await navigator.locks.request('chess-analyzer-analysis', { ifAvailable: true }, async (lock) => { if (lock) await this._drain(); return !!lock; });
        if (!free) {
          this.elsewhere = true; this._emit('queue');
          await navigator.locks.request('chess-analyzer-analysis', async () => { this.elsewhere = false; await this._drain(); });
        }
      } else await this._drain();
    } finally { this._pumping = false; this._emit('queue'); }
  }

  async _drain() {
    while (this.pending.length && !this.paused) {
      let pool;
      try { pool = await this._enginePool(); } catch (_) { return; } // the games stay queued; the status shows the problem
      const game = this.pending.shift();
      if (!game) return;
      if (!game.force && await db.get('index', game.id)) continue; // finished in another tab
      this.current = { id: game.id, white: game.meta.white, black: game.meta.black, done: 0, total: game.moves.length + 1 };
      this._emit('queue');
      try {
        await this._analyse(game, pool);
      } catch (e) {
        if (!this._cancelled.has(game.id)) { console.error('Analysis failed for', game.id, e); this._emit('failed', { id: game.id, message: e.message }); }
      } finally {
        this._cancelled.delete(game.id);
        this.current = null;
        this._emit('queue');
      }
    }
  }

  async _analyse(game, pool) {
    const cfg = this.settings.engine;
    const started = Date.now();
    const check = () => { if (this._cancelled.has(game.id)) throw new Error('cancelled'); };
    const cache = { get: (k) => db.get('cache', k), set: (k, v) => db.setCache(k, v).catch(() => {}) };
    const res = await analyzeGame(game, pool, cfg, cache, {
      onProgress: (done, total) => { if (this.current) { Object.assign(this.current, { done, total }); this._emit('progress', { id: game.id, done, total }); } },
      beforePosition: async () => { check(); while (this.paused) { await this._pausePoint(); check(); } },
    });
    check();
    const report = makeReport(game, res, { name: pool.name, depth: cfg.depth, multiPv: cfg.multiPv, workers: pool.size, seconds: Math.round((Date.now() - started) / 100) / 10 });
    try { await db.putReport(report, entryOf(report)); } catch (e) { throw storageError(e); }
    if (this._cancelled.has(game.id)) { await db.removeGame(game.id); return; } // deleted while it was being saved
    this.index.set(report.id, entryOf(report));
    this._toFolder(report.id, 'write');
    this._tellTabs();
    this._emit('games');
    this._emit('done', { id: game.id });
  }

  // ---------------------------------------------------------------- Chess.com
  async _remember(items) {
    for (const { id, fp } of items) { if (id) this.synced.ids.add(id); if (fp) this.synced.fps.add(fp); }
    await db.setKv('synced', { ids: [...this.synced.ids], fps: [...this.synced.fps] });
  }

  async syncChesscom(options, onProgress) {
    if (this.syncing) throw new Error('A sync is already running.');
    this.syncing = true;
    try {
      await this.saveSettings({ chesscom: options });
      const opts = this.settings.chesscom;
      if (!opts.timeClasses.length) throw new Error('Pick at least one time control.');
      const res = await fetchRecentGames({
        ...opts, onProgress,
        isKnownId: (id) => this.games.has(id) || this.synced.ids.has(id),
        isKnown: (id, g) => this.games.has(id) || this.synced.ids.has(id) || this.byFp.has(g.fp) || this.synced.fps.has(g.fp),
      });
      const { added } = await this._add(res.games);
      await this._remember(res.games);
      return { added, known: res.known };
    } finally { this.syncing = false; }
  }

  // ---------------------------------------------------------------- the visitor's PC: folder and backup file
  async _load(id) {
    const [g, report] = await Promise.all([db.get('games', id), db.get('reports', id)]);
    return { pgn: g && g.pgn, report };
  }
  _toFolder(id, kind) { this.folder.changed(id, kind, (x) => this._load(x)); }
  async _syncFolder() {
    const res = await this.folder.sync({
      ids: () => [...this.games.keys()].map((id) => [id, this.index.has(id)]),
      load: (id) => this._load(id),
      add: (pgn, report, id) => this._restoreOne(pgn, report, id),
    });
    if (res.read) await this._afterRestore();
    return res;
  }
  async chooseFolder() { await this.folder.choose(); return this._syncFolder(); }
  async reconnectFolder() { return await this.folder.reconnect() ? this._syncFolder() : null; }

  async _restoreOne(pgn, raw, id) {
    let r;
    try { r = restore(pgn, raw, id); } catch (_) { return false; }
    const { game, report } = r;
    if (this._isKnown(game)) return false;
    try {
      await db.putGames([gameRecord(game)]);
      if (report) await db.putReport(report, entryOf(report));
    } catch (e) { throw storageError(e); }
    this._know({ id: game.id, fp: game.fp, date: game.meta.date });
    if (report) this.index.set(game.id, entryOf(report));
    return true;
  }
  async _afterRestore() {
    this._tellTabs();
    this._emit('games');
    await this._queueUnfinished();
  }

  // Built game by game, so a big library does not need one giant string in memory.
  async backup() {
    const parts = [`{"format":"${BACKUP_FORMAT}","version":1,"usernames":${JSON.stringify(this._usernames())},"games":[`];
    let first = true;
    for (const id of this.games.keys()) {
      const { pgn, report } = await this._load(id);
      if (!pgn) continue;
      parts.push(new Blob([(first ? '\n' : ',\n') + JSON.stringify({ id, pgn, report: report || null })]));
      first = false;
    }
    parts.push('\n]}\n');
    return new Blob(parts, { type: 'application/json' });
  }
  async restoreBackup(text) {
    let data;
    try { data = JSON.parse(text); } catch (_) { throw new Error('This is not a backup file from this app.'); }
    if (!data || data.format !== BACKUP_FORMAT || !Array.isArray(data.games)) throw new Error('This is not a backup file from this app.');
    let added = 0;
    const ids = [];
    for (const g of data.games) if (g && await this._restoreOne(g.pgn, g.report, g.id)) { added++; ids.push(g.id); }
    if (!this._usernames().length && Array.isArray(data.usernames)) await this.saveSettings({ usernames: data.usernames });
    if (added) await this._afterRestore();
    for (const id of ids) if (this.games.has(id)) this._toFolder(id, 'write');
    return { added, duplicates: data.games.length - added };
  }
  async usage() {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    return { bytes: (await navigator.storage.estimate()).usage || 0, kept: navigator.storage.persisted ? await navigator.storage.persisted() : false };
  }
}

const gameRecord = (g) => ({ id: g.id, fp: g.fp, date: g.meta.date, pgn: g.pgn });
const storageError = (e) => (e && e.name === 'QuotaExceededError' ? new Error('Your browser has no room left for more games. Delete some games or free up disk space.') : e);

export const library = new Library();
