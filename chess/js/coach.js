// Plain-English commentary for a move, built from the analysis that is already saved with the game.
// No engine is needed at this point: everything comes from the stored best lines, plus a little chess.js to
// replay them and count material. The wording is deliberately cautious: it only states what the engine's
// own line shows (a piece that gets captured, a mate, a swing in winning chances).
import { Chess } from '../vendor/chess.mjs';
import { CLS, isBad, pvToText } from './util.js';

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const a = (type) => 'a ' + NAME[type];
const sum = (types) => types.reduce((s, t) => s + VAL[t], 0);
function listOf(types) {
  const parts = types.map(a);
  if (parts.length <= 1) return parts[0] || 'nothing';
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

function material(chess) {
  let s = 0;
  for (const row of chess.board()) for (const sq of row) if (sq) s += (sq.color === 'w' ? 1 : -1) * VAL[sq.type];
  return s;
}

// Replay up to `max` plies of an engine line (UCI) from a position.
function simulate(fen, pv, max) {
  const chess = new Chess(fen);
  const plies = [];
  for (let k = 0; k < Math.min((pv || []).length, max); k++) {
    const u = pv[k];
    let mv;
    try { mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch (_) { break; }
    plies.push({
      san: mv.san, uci: u, color: mv.color, piece: mv.piece, captured: mv.captured || null, to: mv.to,
      castle: mv.flags.includes('k') || mv.flags.includes('q'), check: chess.isCheck(), mate: chess.isCheckmate(),
    });
  }
  return { plies, mat: material(chess) };
}

const favours = (mate, color) => mate !== null && mate !== undefined && mate !== 0 && (mate > 0) === (color === 'w');
const against = (mate, color) => mate !== null && mate !== undefined && mate !== 0 && (mate > 0) !== (color === 'w');

// Who is "you" in the sentence? The player whose games these are, when we know it.
function voice(rep, color) {
  const me = rep.side || null;
  const other = color === 'w' ? 'b' : 'w';
  const nm = (c) => (c === 'w' ? 'White' : 'Black');
  if (me && me === color) return { mine: true, pos: 'your', side: 'you', other: 'your opponent' };
  if (me && me !== color) return { mine: false, pos: 'their', side: 'your opponent', other: 'you' };
  return { mine: false, pos: nm(color) + '’s', side: nm(color), other: nm(other) };
}

const HEAD = {
  best: (s) => `${s} is the best move`,
  excellent: (s) => `${s} is excellent`,
  good: (s) => `${s} is good`,
  inaccuracy: (s) => `${s} is an inaccuracy`,
  mistake: (s) => `${s} is a mistake`,
  blunder: (s) => `${s} is a blunder`,
};

/**
 * @param rep  the saved report of a game (positions, moves, side, summary)
 * @param i    index of the move (0 = White's first move)
 * @returns {{headline, lines: string[], cls, tone, mine, canRetry, bestUci, bestSan, bestText, evalLine, moveNo, san, color}}
 */
export function explainMove(rep, i) {
  const m = rep.moves[i];
  const P = rep.positions;
  const before = P[i].lines;
  const after = P[i + 1].lines;
  const color = m.color;
  const s = color === 'w' ? 1 : -1;
  const v = voice(rep, color);
  const mine = (w) => (color === 'w' ? w : 100 - w);
  const wb = mine(before[0].win);
  const wa = mine(after[0].win);
  const out = {
    headline: (HEAD[m.cls] || HEAD.good)(m.san), lines: [], cls: m.cls, tone: m.cls, mine: v.mine,
    canRetry: v.mine && isBad(m.cls) && !!m.best, bestUci: m.best || null, bestSan: null, bestText: '',
    evalLine: after[0], moveNo: Math.floor(i / 2) + 1, san: m.san, color,
  };

  let chess;
  try { chess = new Chess(P[i].fen); } catch (_) { return out; }
  const legalCount = chess.moves().length;
  if (m.best) {
    try {
      const bm = chess.move({ from: m.best.slice(0, 2), to: m.best.slice(2, 4), promotion: m.best[4] });
      out.bestSan = bm.san;
    } catch (_) { out.bestSan = m.best; }
  }
  out.bestText = before[0].pv && before[0].pv.length ? pvToText(P[i].fen, before[0].pv, 8) : '';

  let playedCap = null;
  try { playedCap = new Chess(P[i].fen).move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] }).captured || null; } catch (_) { /* ignore */ }
  const base = material(new Chess(P[i].fen));
  const playedSim = simulate(P[i + 1].fen, after[0].pv, 4);
  const bestSim = simulate(P[i].fen, before[0].pv, 4);
  const playedSwing = (playedSim.mat - base) * s;
  const bestSwing = (bestSim.mat - base) * s;
  const gap = bestSwing - playedSwing;
  const lost = playedSim.plies.filter((p) => p.color !== color && p.captured).map((p) => p.captured);
  const won = playedSim.plies.filter((p) => p.color === color && p.captured).map((p) => p.captured);
  const reply = playedSim.plies[0] || null;
  const bestFirst = bestSim.plies[0] || null;
  // Taking a piece straight back is a recapture, not a gain.
  const prev = i > 0 ? rep.moves[i - 1] : null;
  const recaptureOf = (ply0) => !!(ply0 && ply0.captured && prev && prev.san.includes('x') && prev.uci.slice(2, 4) === ply0.to);

  // A material story only explains the move when it is a big part of what went wrong.
  const materialDecisive = gap >= 1 && (playedSwing <= -2 || (playedSwing <= -1 && m.loss < 20));
  const gainDecisive = gap >= 1 && (bestSwing >= 2 || (bestSwing >= 1 && m.loss < 25))
    && !(playedCap && bestSim.plies[0] && bestSim.plies[0].captured && VAL[playedCap] >= VAL[bestSim.plies[0].captured]);
  const bestIsRecapture = recaptureOf(bestFirst);
  const otherPos = v.mine ? 'your opponent’s' : (rep.side ? 'your' : (color === 'w' ? 'Black’s' : 'White’s'));

  // ---------------------------------------------------------------- moves that were not the best
  if (isBad(m.cls)) {
    const st = [];
    let mentionedBest = false;
    if (against(after[0].mate, color)) {
      const n = Math.abs(after[0].mate);
      st.push(n === 1 && reply ? `${reply.san} would be checkmate.` : `It allows ${v.other} to force checkmate in ${n}.`);
    } else if (favours(before[0].mate, color) && !favours(after[0].mate, color)) {
      const n = Math.abs(before[0].mate);
      st.push(n === 1 ? `${out.bestSan} was checkmate.` : `There was a forced checkmate in ${n}, starting with ${out.bestSan}.`);
      mentionedBest = true;
    } else if (materialDecisive && reply) {
      if (reply.captured && reply.color !== color) {
        const recap = playedSim.plies[1];
        const recaptured = recap && recap.color === color && recap.captured && recap.to === reply.to;
        if (!recaptured && VAL[reply.captured] >= 1) st.push(`${v.pos[0].toUpperCase() + v.pos.slice(1)} ${NAME[reply.captured]} on ${reply.to} is left hanging: ${reply.san} wins it.`);
        else st.push(`After ${reply.san}, the exchanges go against ${v.side}: ${listOf(lost)} lost, ${won.length ? 'only ' + listOf(won) : 'nothing'} won back.`);
      } else if (lost.length) {
        const fall = playedSim.plies.find((p) => p.color !== color && p.captured);
        st.push(`It runs into ${reply.san}, and ${v.pos} ${NAME[fall.captured]} on ${fall.to} falls within a couple of moves.`);
      }
    } else if (gainDecisive && bestFirst) {
      const recap = bestSim.plies[1];
      const free = bestFirst.captured && !bestIsRecapture && !(recap && recap.color !== color && recap.captured && recap.to === bestFirst.to);
      if (bestFirst.captured && free) st.push(`It misses ${out.bestSan}, which wins a free ${NAME[bestFirst.captured]}.`);
      else st.push(`It misses ${out.bestSan}, which comes out about ${gap} point${gap === 1 ? '' : 's'} of material ahead.`);
      mentionedBest = true;
    }
    if (!st.length) {
      const drop = wb - wa;
      if (wb >= 65 && wa >= 65) st.push('It lets part of the advantage slip.');
      else if (wb >= 65 && wa >= 45) st.push(drop >= 25 ? 'It throws away most of the advantage.' : 'It gives up a good part of the advantage.');
      else if (wb >= 65) st.push(wa < 15 ? `It throws away a winning position, and it is now close to lost for ${v.side}.` : 'It throws away a winning position.');
      else if (wa < 15) st.push(`The position is now close to lost for ${v.side}.`);
      else if (wb >= 55 && wa < 45) st.push(`It gives ${v.other} the upper hand.`);
      else if (wb < 45) st.push('It makes a difficult position harder.');
      else st.push(`It gives ${v.other} an edge.`);
    }
    if (!mentionedBest && !materialDecisive && reply && m.loss >= 10 && against(after[0].mate, color) === false) {
      st.push(`${otherPos[0].toUpperCase() + otherPos.slice(1)} best reply is ${reply.san}.`);
    }
    if (!mentionedBest && out.bestSan && m.best !== m.uci) {
      const degree = m.cls === 'inaccuracy' ? 'a little stronger' : m.cls === 'mistake' ? 'better' : 'much better';
      let why = '';
      if (bestFirst && bestFirst.mate) why = ' It is checkmate.';
      else if (bestFirst && bestFirst.castle) why = ' It gets the king to safety.';
      else if (bestFirst && bestFirst.captured) why = ` It takes the ${NAME[bestFirst.captured]} on ${bestFirst.to}${bestFirst.check ? ' with check' : ''}.`;
      else if (bestFirst && bestFirst.check) why = ' It gives check.';
      st.push(`${out.bestSan} was ${degree}.${why}`);
    }
    out.lines = st;
    return out;
  }

  // ---------------------------------------------------------------- moves that were fine
  const st = [];
  if (m.cls === 'best') {
    const second = before[1];
    const only = second && wb - mine(second.win) >= 15;
    if (m.san.endsWith('#')) { out.headline = `${m.san} is checkmate`; st.push('The game ends here.'); }
    else if (legalCount === 1) { out.headline = `${m.san} is forced`; st.push('It was the only legal move.'); }
    else if (favours(before[0].mate, color)) {
      let n = Math.abs(before[0].mate);
      if (favours(after[0].mate, color)) n = Math.min(n, Math.abs(after[0].mate) + 1);
      st.push(`It leads to a forced checkmate in ${n}.`);
    }
    else if (only) {
      out.headline = `${m.san} is the only good move`;
      st.push(wb >= 60 ? `Every other move lets ${v.pos} advantage slip.` : wb >= 35 ? 'Every other move makes things worse.' : `It is the only move that keeps ${v.side} in the game.`);
    } else if (bestFirst && bestFirst.captured && bestIsRecapture) {
      st.push(`It takes the ${NAME[bestFirst.captured]} back on ${bestFirst.to}.`);
    } else if (bestFirst && bestFirst.captured && bestSwing >= 1) {
      const recap = bestSim.plies[1];
      const free = !(recap && recap.color !== color && recap.captured && recap.to === bestFirst.to);
      st.push(free ? `It wins a free ${NAME[bestFirst.captured]}.` : `It wins material: about ${bestSwing} point${bestSwing === 1 ? '' : 's'} within a few moves.`);
    } else if (bestFirst && bestFirst.castle) st.push(`Castling brings ${v.pos} king to safety.`);
    else if (bestFirst && bestFirst.check) st.push('It gives check and keeps the initiative.');
    else st.push('The engine’s top choice.');
  } else {
    const diff = m.loss;
    if (out.bestSan && m.best !== m.uci && diff >= 1) st.push(`${out.bestSan} was a touch stronger.`);
    else st.push('Close to the engine’s top choice.');
  }
  out.lines = st;
  return out;
}

/** The key moments of a game, worst first: your own mistakes and blunders (or both sides when "you" is unknown). */
export function keyMoments(rep, limit = 5) {
  const out = [];
  rep.moves.forEach((m, i) => {
    if (m.cls !== 'mistake' && m.cls !== 'blunder') return;
    if (rep.side && m.color !== rep.side) return;
    out.push({ ply: i + 1, san: m.san, cls: m.cls, loss: m.loss, color: m.color, moveNo: Math.floor(i / 2) + 1 });
  });
  out.sort((x, y) => y.loss - x.loss);
  return out.slice(0, limit).sort((x, y) => x.ply - y.ply);
}

export const clsLabel = (c) => (CLS[c] ? CLS[c].label : c);
