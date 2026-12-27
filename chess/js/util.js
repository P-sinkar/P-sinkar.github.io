import { Chess } from '../vendor/chess.mjs';

// ---------------------------------------------------------------- DOM helpers (never innerHTML with data)
export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs, ...kids) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid) n.append(kid);
  return n;
}

export const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); };
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------------------------------------------------------------- move classes
export const CLS_ORDER = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];
export const CLS = {
  best: { label: 'Best', glyph: '★', plural: 'best moves' },
  excellent: { label: 'Excellent', glyph: '', plural: 'excellent' },
  good: { label: 'Good', glyph: '', plural: 'good' },
  inaccuracy: { label: 'Inaccuracy', glyph: '?!', plural: 'inaccuracies' },
  mistake: { label: 'Mistake', glyph: '?', plural: 'mistakes' },
  blunder: { label: 'Blunder', glyph: '??', plural: 'blunders' },
};
export const isBad = (c) => c === 'inaccuracy' || c === 'mistake' || c === 'blunder';

// ---------------------------------------------------------------- formatting
export function fmtEval(line) {
  if (!line) return '–';
  if (line.mate !== null && line.mate !== undefined) {
    if (line.mate === 0) return '#';
    return (line.mate > 0 ? '+' : '−') + 'M' + Math.abs(line.mate);
  }
  const v = line.cp / 100;
  if (Math.abs(v) < 0.005) return '0.00';
  return (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2);
}

// Compact label for the thin eval bar: "0.3" or "M4" (the bar itself shows who is ahead).
export function fmtEvalShort(line) {
  if (!line) return '';
  if (line.mate !== null && line.mate !== undefined) return line.mate === 0 ? '#' : 'M' + Math.abs(line.mate);
  return (Math.abs(line.cp) / 100).toFixed(1);
}

export function fmtDate(iso) {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtClock(sec) {
  if (sec === null || sec === undefined) return '';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
}

export function resultText(r) { return r === '1/2-1/2' ? '½–½' : r === '1-0' ? '1–0' : r === '0-1' ? '0–1' : r || '*'; }
export const pct = (x, d = 0) => (x === null || x === undefined ? '–' : x.toFixed(d) + '%');
export const num1 = (x) => (x === null || x === undefined ? '–' : x.toFixed(1));

// The engine's UCI line played out from a FEN: one entry per move, with the position it leads to.
// `num` is the move number to print in front of it ("12." or "12…"), or '' when none is needed.
export function pvMoves(fen, pv, max = Infinity) {
  let chess;
  try { chess = new Chess(fen); } catch (_) { return []; }
  let num = parseInt(fen.split(' ')[5], 10) || 1;
  const out = [];
  for (let i = 0; i < Math.min(pv.length, max); i++) {
    const u = pv[i];
    const white = chess.turn() === 'w';
    let mv;
    try { mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch (_) { break; }
    out.push({ san: mv.san, uci: u, fen: chess.fen(), num: white ? num + '.' : i === 0 ? num + '…' : '' });
    if (!white) num++;
  }
  return out;
}

// "12. Nf3 Nc6 13. d4" starting from a FEN, using the engine's UCI line.
export function pvToText(fen, pv, max = 8) {
  return pvMoves(fen, pv, max).map((m) => (m.num ? m.num + ' ' : '') + m.san).join(' ');
}

export function uciToSan(fen, uci) {
  try {
    const c = new Chess(fen);
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  } catch (_) { return uci; }
}

export function legalDests(fen) {
  const chess = new Chess(fen);
  const dests = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    dests.get(m.from).push(m.to);
  }
  return { dests, turn: chess.turn() === 'w' ? 'white' : 'black', check: chess.isCheck() };
}

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
