// Turns a parsed game + engines into a full analysis.
import { Chess } from '../../vendor/chess.mjs';

const PIECE_VALUE = { n: 3, b: 3, r: 5, q: 9 };
const CLASSES = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round1 = (x) => Math.round(x * 10) / 10;

// Expected score (0-100) for White from a centipawn value. Modern Stockfish reports "normalised" centipawns
// (+100 is roughly a 50% chance to win outright), so Lichess' human-calibrated curve (0.00368 per old centipawn)
// is rescaled to about 0.006 per normalised centipawn. Result: +1.0 ~ 65%, +3.0 ~ 86%, which tracks how
// real players score from those positions far better than the engine's own draw-heavy WDL model.
const WIN_K = 0.006;
function winFromCp(cp) {
  return 50 + 50 * (2 / (1 + Math.exp(-WIN_K * cp)) - 1);
}

function nonPawnMaterial(chess) {
  let total = 0;
  for (const row of chess.board()) for (const sq of row) if (sq && PIECE_VALUE[sq.type]) total += PIECE_VALUE[sq.type];
  return total;
}

function phaseOf(ply, material) {
  if (material <= 24) return 'endgame';
  if (ply < 20) return 'opening';
  return 'middlegame';
}

function classify(loss, isBest) {
  if (isBest) return 'best';
  if (loss <= 2) return 'excellent';
  if (loss <= 5) return 'good';
  if (loss <= 10) return 'inaccuracy';
  if (loss <= 20) return 'mistake';
  return 'blunder';
}

function moveAccuracy(loss) {
  return clamp(103.1668 * Math.exp(-0.04354 * loss) - 3.1669, 0, 100);
}

function stdev(a) {
  const m = a.reduce((s, x) => s + x, 0) / a.length;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
}

// Lichess-style game accuracy: volatility-weighted mean blended with the harmonic mean.
function gameAccuracy(winsWhite, moves, color) {
  const size = clamp(Math.floor(winsWhite.length / 10), 2, 8);
  const windows = [];
  const head = winsWhite.slice(0, size);
  for (let i = 0; i < Math.max(0, Math.min(winsWhite.length, size) - 2); i++) windows.push(head);
  for (let i = 0; i + size <= winsWhite.length; i++) windows.push(winsWhite.slice(i, i + size));
  const weights = windows.map((w) => clamp(stdev(w), 0.5, 12));
  let wSum = 0; let accSum = 0; let invSum = 0; let n = 0;
  moves.forEach((m, i) => {
    if (m.color !== color) return;
    const w = weights[i] || 1;
    wSum += w; accSum += m.acc * w;
    invSum += 1 / Math.max(m.acc, 1);
    n++;
  });
  if (!n) return null;
  return round1((accSum / wSum + n / invSum) / 2);
}

function emptyCounts() { return { best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 }; }

function stmToWhite(info, turn) {
  const sign = turn === 'w' ? 1 : -1;
  let winStm;
  if (info.mate !== null) winStm = info.mate > 0 ? 100 : 0;
  else winStm = winFromCp(info.cp);
  const cpStm = info.mate !== null ? Math.sign(info.mate) * (10000 - Math.min(Math.abs(info.mate), 9999)) : info.cp;
  return {
    cp: cpStm * sign,
    mate: info.mate !== null ? info.mate * sign : null,
    win: round1(turn === 'w' ? winStm : 100 - winStm),
    pv: info.pv.slice(0, 10),
  };
}

function terminalLine(kind, turn) {
  if (kind === 'checkmate') { // side to move has been mated
    const whiteWins = turn === 'b';
    return { cp: whiteWins ? 10000 : -10000, mate: 0, win: whiteWins ? 100 : 0, pv: [] };
  }
  return { cp: 0, mate: null, win: 50, pv: [] };
}

function cacheKey(fen, depth, multipv) {
  return fen.split(' ').slice(0, 4).join(' ') + '|' + depth + '|' + multipv;
}

/**
 * @param game    result of pgn.parseGame
 * @param pool    EnginePool; its engines share the positions of the game
 * @param opts    { depth, maxMoveTimeMs, multiPv }
 * @param cache   { get(key), set(key, value) }, both async, for opening positions
 * @param hooks   { onProgress(done, total), beforePosition() }; beforePosition may wait (pause) or throw (cancel)
 */
async function analyzeGame(game, pool, opts, cache, { onProgress, beforePosition }) {
  const chess = new Chess(game.startFen || undefined);
  const nodes = []; // one per position
  const moves = [];

  const snap = (ply) => {
    const legal = chess.moves().length;
    let terminal = null;
    if (chess.isCheckmate()) terminal = 'checkmate';
    else if (chess.isStalemate()) terminal = 'stalemate';
    else if (chess.isInsufficientMaterial()) terminal = 'insufficient';
    return { fen: chess.fen(), turn: chess.turn(), legal, terminal, material: nonPawnMaterial(chess), ply };
  };
  nodes.push(snap(0));
  game.moves.forEach((m, i) => {
    const mv = chess.move(m.san);
    moves.push({ san: mv.san, uci: m.uci, color: mv.color, clk: m.clk === null || m.clk === undefined ? null : Math.round(m.clk * 10) / 10 });
    nodes.push(snap(i + 1));
  });

  await pool.newGame();
  // Positions that repeat inside the game are searched once.
  const jobs = new Map();
  nodes.forEach((nd) => {
    const key = nd.terminal ? 'end' + nd.ply : cacheKey(nd.fen, opts.depth, opts.multiPv);
    if (!jobs.has(key)) jobs.set(key, { key, nd, plies: [] });
    jobs.get(key).plies.push(nd.ply);
  });
  const todo = [...jobs.values()];
  const positions = new Array(nodes.length);
  let done = 0;
  let stopped = false;

  async function linesFor(slot, { key, nd }) {
    if (nd.terminal) return [terminalLine(nd.terminal, nd.turn)];
    const cacheable = nd.ply <= 30;
    const known = cacheable && await cache.get(key);
    if (known) return known;
    const found = await pool.analyse(slot, nd.fen, { depth: opts.depth, movetime: opts.maxMoveTimeMs, multipv: Math.min(opts.multiPv, nd.legal) });
    if (!found.length) throw new Error('Stockfish returned no analysis for ' + nd.fen);
    const lines = found.map((l) => stmToWhite(l, nd.turn));
    if (cacheable) await cache.set(key, lines);
    return lines;
  }
  async function runEngine(slot) {
    try {
      while (todo.length && !stopped) {
        await beforePosition();
        const job = todo.shift();
        if (!job) return;
        const lines = await linesFor(slot, job);
        for (const ply of job.plies) positions[ply] = { fen: nodes[ply].fen, lines };
        done += job.plies.length;
        onProgress(done, nodes.length);
      }
    } catch (e) { stopped = true; throw e; }
  }
  const runs = await Promise.allSettled(Array.from({ length: pool.size }, (_, slot) => runEngine(slot)));
  const failed = runs.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;

  // Per-move judgement.
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const white = m.color === 'w';
    const mine = (w) => (white ? w : 100 - w);
    const before = positions[i].lines;
    const bestUci = before[0].pv[0] || null;
    const winBefore = mine(before[0].win);
    const played = before.find((l) => l.pv[0] === m.uci);
    const winAfter = played ? mine(played.win) : mine(positions[i + 1].lines[0].win);
    const isBest = !!bestUci && bestUci === m.uci;
    const loss = isBest ? 0 : Math.max(0, winBefore - winAfter);
    m.best = bestUci;
    m.loss = round1(loss);
    m.cls = classify(loss, isBest || nodes[i].legal === 1);
    m.acc = round1(moveAccuracy(loss));
    m.phase = phaseOf(i, nodes[i].material);
  }

  const summary = summarize(positions, moves);
  return { positions, moves, summary };
}

function summarize(positions, moves) {
  const winsWhite = positions.map((p) => p.lines[0].win);
  const accuracy = { w: gameAccuracy(winsWhite, moves, 'w'), b: gameAccuracy(winsWhite, moves, 'b') };
  const counts = { w: emptyCounts(), b: emptyCounts() };
  const phases = {
    w: { opening: { n: 0, loss: 0, bad: 0 }, middlegame: { n: 0, loss: 0, bad: 0 }, endgame: { n: 0, loss: 0, bad: 0 } },
    b: { opening: { n: 0, loss: 0, bad: 0 }, middlegame: { n: 0, loss: 0, bad: 0 }, endgame: { n: 0, loss: 0, bad: 0 } },
  };
  const keys = { w: [], b: [] };
  moves.forEach((m, i) => {
    counts[m.color][m.cls]++;
    const ph = phases[m.color][m.phase];
    ph.n++; ph.loss += m.loss; if (m.cls === 'mistake' || m.cls === 'blunder') ph.bad++;
    if ((m.cls === 'mistake' || m.cls === 'blunder') && m.best) {
      const white = m.color === 'w';
      keys[m.color].push({
        ply: i,
        fen: positions[i].fen,
        san: m.san,
        uci: m.uci,
        cls: m.cls,
        loss: m.loss,
        best: m.best,
        lines: positions[i].lines.map((l) => ({ uci: l.pv[0], win: round1(white ? l.win : 100 - l.win), pv: l.pv.slice(0, 6) })),
        phase: m.phase,
      });
    }
  });
  for (const c of ['w', 'b']) {
    keys[c].sort((a, b) => b.loss - a.loss);
    keys[c] = keys[c].slice(0, 6);
    for (const p of Object.values(phases[c])) p.loss = round1(p.loss);
  }
  const at20 = positions[Math.min(20, positions.length - 1)];
  return {
    plies: moves.length,
    accuracy,
    counts,
    phases,
    keyMoves: keys,
    winAt20: at20 ? at20.lines[0].win : null,
    finalWin: positions[positions.length - 1].lines[0].win,
  };
}

export { analyzeGame, summarize, CLASSES };
