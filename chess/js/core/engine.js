// Stockfish compiled to WebAssembly, running on the visitor's own processor.
// Each engine is one Web Worker with one thread. Several of them share the positions of a game, which needs no special
// server headers (the multi-threaded build would only run on a cross-origin isolated page).
const ENGINE_URL = new URL('../../engine/stockfish-19-lite-single.js', import.meta.url);
const START_TIMEOUT = 90000; // covers the download on a slow connection

// The browser reports processor threads. Leave some free so the computer stays usable.
export function autoWorkers() {
  const cores = navigator.hardwareConcurrency || 2;
  const lowMemory = navigator.deviceMemory && navigator.deviceMemory <= 4;
  return Math.max(1, Math.min(lowMemory ? 2 : 6, Math.floor(cores / 2)));
}

class Engine {
  constructor(hashMb) {
    this.hashMb = hashMb;
    this.name = '';
    this.worker = null;
    this._onLine = null;
    this._fail = null;
  }

  // Runs `begin` and collects engine output until onLine returns true. Rejects if the engine dies or goes silent.
  _until(onLine, timeoutMs, timeoutMsg, begin) {
    return new Promise((resolve, reject) => {
      const finish = (fn, v) => { clearTimeout(timer); this._onLine = null; this._fail = null; fn(v); };
      const timer = setTimeout(() => finish(reject, new Error(timeoutMsg)), timeoutMs);
      this._fail = (err) => finish(reject, err);
      this._onLine = (line) => { if (onLine(line)) finish(resolve); };
      begin();
    });
  }

  async start() {
    this.worker = new Worker(ENGINE_URL);
    this.worker.onmessage = (e) => {
      for (const line of String(e.data).split('\n')) if (this._onLine) this._onLine(line.trim());
    };
    this.worker.onerror = (e) => {
      const err = new Error('Stockfish stopped working' + (e.message ? ': ' + e.message : '.'));
      if (this._fail) this._fail(err);
    };
    await this._until((l) => { if (l.startsWith('id name ')) this.name = l.slice(8); return l === 'uciok'; },
      START_TIMEOUT, 'Stockfish could not be loaded. Check your connection and try again.', () => this._send('uci'));
    this._send(`setoption name Hash value ${this.hashMb}`);
    await this.newGame();
  }

  _send(cmd) { this.worker.postMessage(cmd); }

  newGame() {
    return this._until((l) => l === 'readyok', 20000, 'Stockfish did not answer in time.', () => { this._send('ucinewgame'); this._send('isready'); });
  }

  // Resolves to [{ multipv, depth, cp, mate, pv }] with scores from the side to move's view.
  async analyse(fen, { depth, movetime, multipv }) {
    const best = new Map();
    await this._until((line) => {
      if (line.startsWith('info ')) { const info = parseInfo(line); if (info) best.set(info.multipv, info); }
      return line.startsWith('bestmove');
    }, movetime + 20000, 'Stockfish did not answer in time.', () => {
      this._send(`setoption name MultiPV value ${multipv}`);
      this._send(`position fen ${fen}`);
      this._send(`go depth ${depth} movetime ${movetime}`);
    });
    return [...best.values()].sort((a, b) => a.multipv - b.multipv);
  }

  stop() { if (this.worker) this.worker.terminate(); this.worker = null; }
}

export class EnginePool {
  constructor({ workers, hashMb }) {
    this.size = workers;
    this.hashMb = hashMb;
    this.name = '';
    this.engines = new Array(workers).fill(null);
  }

  async _start(slot) {
    const engine = new Engine(this.hashMb);
    try { await engine.start(); } catch (e) { engine.stop(); throw e; }
    this.engines[slot] = engine;
    this.name = engine.name;
    return engine;
  }

  // The first engine is started alone, so the others find the program in the browser's cache.
  async start() {
    if (!this.engines[0]) await this._start(0);
    await Promise.all(this.engines.map((e, slot) => e || this._start(slot)));
  }

  async newGame() {
    await this.start();
    await Promise.all(this.engines.map((e) => e.newGame()));
  }

  // One retry on a fresh engine: a worker can be killed by the browser when memory is short.
  async analyse(slot, fen, opts) {
    try {
      return await (this.engines[slot] || await this._start(slot)).analyse(fen, opts);
    } catch (_) {
      if (this.engines[slot]) this.engines[slot].stop();
      this.engines[slot] = null;
      return (await this._start(slot)).analyse(fen, opts);
    }
  }

  stop() { for (const e of this.engines) if (e) e.stop(); this.engines.fill(null); }
}

export function parseInfo(line) {
  const t = line.split(/\s+/);
  if (!t.includes('score') || !t.includes('pv')) return null;
  const info = { multipv: 1, depth: 0, cp: null, mate: null, pv: [] };
  for (let i = 1; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') info.depth = parseInt(t[++i], 10);
    else if (k === 'multipv') info.multipv = parseInt(t[++i], 10);
    else if (k === 'score') {
      const kind = t[++i];
      const val = parseInt(t[++i], 10);
      if (kind === 'cp') info.cp = val; else if (kind === 'mate') info.mate = val;
      if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') return null;
    } else if (k === 'pv') { info.pv = t.slice(i + 1); break; }
  }
  return info.cp === null && info.mate === null ? null : info;
}
