// Building a report from a finished analysis, and rebuilding one from a file (a backup or a folder on the PC).
import { Chess } from '../../vendor/chess.mjs';
import { CLASSES, summarize } from './analyzer.js';
import { parseGame } from './pgn.js';

export const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const UCI = /^[a-h][1-8][a-h][1-8][nbrq]?$/;

export function makeReport(game, res, engine) {
  return {
    v: 1, id: game.id, analyzedAt: new Date().toISOString(), engine,
    headers: game.headers, meta: game.meta, startFen: game.startFen,
    positions: res.positions, moves: res.moves, summary: res.summary,
  };
}

export function entryOf(report) {
  return { id: report.id, ...report.meta, analyzedAt: report.analyzedAt, depth: report.engine && report.engine.depth, summary: report.summary };
}

const num = (v, lo, hi) => { if (typeof v !== 'number' || !(v >= lo && v <= hi)) throw new Error('Bad number in report'); return v; };

function cleanLine(l) {
  return {
    cp: num(l.cp, -20000, 20000), mate: l.mate === null || l.mate === undefined ? null : num(l.mate, -1000, 1000), win: num(l.win, 0, 100),
    pv: (Array.isArray(l.pv) ? l.pv : []).slice(0, 10).filter((u) => UCI.test(u)),
  };
}

// Files can be edited, damaged or written by somebody else. The PGN is parsed again and decides what the game is; from the
// report only engine numbers are taken, each one checked. Returns { game, report }, with report null if it does not fit.
export function restore(pgn, raw, id) {
  const game = parseGame(String(pgn));
  if (SAFE_ID.test(String(id || ''))) game.id = id;
  let report = null;
  try {
    if (raw && Array.isArray(raw.moves) && raw.moves.length === game.moves.length && Array.isArray(raw.positions) && raw.positions.length === game.moves.length + 1) {
      const chess = new Chess(game.startFen || undefined);
      const fens = [chess.fen()];
      const moves = game.moves.map((m, i) => {
        const r = raw.moves[i];
        if (r.uci !== m.uci || !CLASSES.includes(r.cls) || !['opening', 'middlegame', 'endgame'].includes(r.phase)) throw new Error('Report does not match the game');
        const mv = chess.move(m.san);
        fens.push(chess.fen());
        return {
          san: m.san, uci: m.uci, color: mv.color, clk: m.clk === null ? null : Math.round(m.clk * 10) / 10,
          best: UCI.test(r.best || '') ? r.best : null, loss: num(r.loss, 0, 100), cls: r.cls, acc: num(r.acc, 0, 100), phase: r.phase,
        };
      });
      const positions = fens.map((fen, i) => {
        const lines = raw.positions[i].lines.slice(0, 5).map(cleanLine);
        if (!lines.length) throw new Error('Position without analysis');
        return { fen, lines };
      });
      const e = raw.engine || {};
      report = makeReport(game, { positions, moves, summary: summarize(positions, moves) }, { name: String(e.name || 'Stockfish').slice(0, 80), depth: Number(e.depth) || null });
      const when = new Date(raw.analyzedAt);
      if (!Number.isNaN(when.getTime())) report.analyzedAt = when.toISOString();
    }
  } catch (_) { report = null; } // the game is kept and analysed again
  return { game, report };
}
