import { el, svg, clear, CLS, fmtEval, fmtDate, cssVar, isBad } from './util.js';

let uid = 0;

// ------------------------------------------------------------------------------------------
// Evaluation graph: White's winning chances over the game. Fill above the midline = White ahead
// (pale), below = Black ahead (dark). Dots mark mistakes and blunders. Click or tap to jump.
// ------------------------------------------────────────────────────────────────────────────
export function evalGraph(host, rep, { onSelect }) {
  const id = 'eg' + (++uid);
  const N = rep.positions.length;
  const wins = rep.positions.map((p) => p.lines[0].win);
  const H = 150; const padX = 6; const padT = 10; const padB = 10;
  let W = 400; let cur = 0; let hover = null;
  const tip = el('div', { class: 'tip' });
  const legend = el('div', { class: 'legend' },
    el('span', {}, el('i', { class: 'badge cls-mistake', style: { width: '10px', minWidth: '10px', height: '10px', padding: 0 } }), 'Mistake'),
    el('span', {}, el('i', { class: 'badge cls-blunder', style: { width: '10px', minWidth: '10px', height: '10px', padding: 0 } }), 'Blunder'),
    el('span', { class: 'faint' }, 'Above the middle line White is ahead, below it Black is ahead'));
  host.classList.add('graph-wrap');
  clear(host);
  const holder = el('div', { class: 'plot' });
  host.append(holder, legend, tip);

  const x = (i) => padX + (N === 1 ? 0 : (i / (N - 1)) * (W - padX * 2));
  const y = (win) => padT + ((100 - win) / 100) * (H - padT - padB);

  function draw() {
    clear(holder);
    const mid = y(50);
    const pts = wins.map((w, i) => `${x(i).toFixed(1)},${y(w).toFixed(1)}`);
    const line = 'M' + pts.join(' L');
    const area = `M${x(0).toFixed(1)},${mid} L${pts.join(' L')} L${x(N - 1).toFixed(1)},${mid} Z`;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Evaluation graph. Use the move list or arrow keys to step through the game.' });
    s.append(
      svg('defs', {},
        svg('clipPath', { id: id + 'a' }, svg('rect', { x: 0, y: 0, width: W, height: mid })),
        svg('clipPath', { id: id + 'b' }, svg('rect', { x: 0, y: mid, width: W, height: H - mid }))),
      svg('path', { d: area, 'clip-path': `url(#${id}a)`, style: 'fill: var(--graph-hi)' }),
      svg('path', { d: area, 'clip-path': `url(#${id}b)`, style: 'fill: var(--graph-lo)' }),
      svg('line', { x1: padX, x2: W - padX, y1: mid, y2: mid, style: 'stroke: var(--line-strong)', 'stroke-width': 1 }),
      svg('path', { d: line, fill: 'none', style: 'stroke: var(--ink)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    // mistakes and blunders
    rep.moves.forEach((m, i) => {
      if (m.cls !== 'mistake' && m.cls !== 'blunder') return;
      s.append(svg('circle', { cx: x(i + 1), cy: y(wins[i + 1]), r: 4.5, fill: cssVar('--c-' + m.cls), style: 'stroke: var(--panel)', 'stroke-width': 2 }));
    });
    // current ply
    s.append(
      svg('line', { x1: x(cur), x2: x(cur), y1: 2, y2: H - 2, style: 'stroke: var(--accent)', 'stroke-width': 1.5 }),
      svg('circle', { cx: x(cur), cy: y(wins[cur]), r: 5, style: 'fill: var(--accent); stroke: var(--panel)', 'stroke-width': 2 }));
    if (hover !== null && hover !== cur) {
      s.append(svg('line', { x1: x(hover), x2: x(hover), y1: 2, y2: H - 2, style: 'stroke: var(--ink-3)', 'stroke-width': 1 }));
    }
    s.addEventListener('pointermove', onMove);
    s.addEventListener('pointerleave', () => { hover = null; tip.classList.remove('on'); draw(); });
    s.addEventListener('click', (e) => { const i = idxAt(e, s); onSelect(i); });
    holder.append(s);
  }

  function idxAt(e, s) {
    const r = s.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(N - 1, Math.round(((px - padX) / (W - padX * 2)) * (N - 1))));
  }

  function onMove(e) {
    const i = idxAt(e, e.currentTarget);
    if (i === hover) return;
    hover = i;
    const m = i > 0 ? rep.moves[i - 1] : null;
    const num = m ? Math.ceil(i / 2) + (m.color === 'w' ? '.' : '…') : '';
    tip.replaceChildren(
      el('b', {}, fmtEval(rep.positions[i].lines[0])),
      el('span', { class: 'k' }, m ? `${num} ${m.san}${m.cls !== 'best' && isBad(m.cls) ? ' · ' + CLS[m.cls].label : ''}` : 'Start position'));
    const tx = Math.max(60, Math.min(W - 60, x(i)));
    tip.style.left = tx + 'px';
    tip.style.top = (y(wins[i]) - 4) + 'px';
    tip.classList.add('on');
    draw();
  }

  const ro = new ResizeObserver(() => {
    const w = Math.floor(holder.clientWidth || host.clientWidth);
    if (w && w !== W) { W = w; draw(); }
  });
  W = Math.floor(host.clientWidth) || 400;
  draw();
  ro.observe(host);

  return {
    setPly(p) { cur = p; draw(); },
    destroy() { ro.disconnect(); },
  };
}

// ------------------------------------------------------------------------------------------
// Accuracy trend: one dot per game plus a rolling average line.
// ------------------------------------------------------------------------------------------
export function trendChart(host, points, { onSelect, windowSize = 10 } = {}) {
  clear(host);
  host.classList.add('graph-wrap');
  if (points.length < 2) {
    host.append(el('p', { class: 'muted' }, points.length ? 'Analyse at least two games to see a trend.' : 'No analysed games yet.'));
    return { destroy() {} };
  }
  const roll = points.map((_, i) => {
    const slice = points.slice(Math.max(0, i - windowSize + 1), i + 1);
    return slice.reduce((s, p) => s + p.acc, 0) / slice.length;
  });
  const H = 230; const padL = 38; const padR = 54; const padT = 14; const padB = 28;
  let W = 600; let hover = null;
  const lo = Math.max(0, Math.floor((Math.min(...points.map((p) => p.acc)) - 4) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...points.map((p) => p.acc)) + 2) / 10) * 10);
  const tip = el('div', { class: 'tip' });
  const holder = el('div', { class: 'plot' });
  const legend = el('div', { class: 'legend' },
    el('span', {}, svg('svg', { width: 14, height: 14 }, svg('circle', { cx: 7, cy: 7, r: 4, style: 'fill: var(--ink-3)' })), 'Each game'),
    el('span', {}, svg('svg', { width: 18, height: 14 }, svg('line', { x1: 1, x2: 17, y1: 7, y2: 7, style: 'stroke: var(--series-1)', 'stroke-width': 2, 'stroke-linecap': 'round' })), `${windowSize}-game average`));
  const table = el('details', { class: 'data' }, el('summary', {}, 'Show as table'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Date', 'Opponent', 'Result', 'Accuracy'].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...[...points].reverse().map((p) => el('tr', {}, el('td', {}, fmtDate(p.date)), el('td', {}, p.opp || ''), el('td', {}, p.outcome || '–'), el('td', { class: 'num' }, p.acc.toFixed(1)))))));
  host.append(holder, legend, table, tip);

  const x = (i) => padL + (i / (points.length - 1)) * (W - padL - padR);
  const y = (v) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);

  function draw() {
    clear(holder);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Accuracy per game with a rolling average' });
    const step = hi - lo > 40 ? 20 : 10;
    for (let v = lo; v <= hi; v += step) {
      s.append(
        svg('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), style: 'stroke: var(--line)', 'stroke-width': 1 }),
        svg('text', { x: padL - 8, y: y(v) + 4, 'text-anchor': 'end', style: 'fill: var(--ink-2)', 'font-size': 11, text: String(v) }));
    }
    s.append(svg('text', { x: padL, y: H - 8, style: 'fill: var(--ink-2)', 'font-size': 11, text: fmtDate(points[0].date) }),
      svg('text', { x: W - padR, y: H - 8, 'text-anchor': 'end', style: 'fill: var(--ink-2)', 'font-size': 11, text: fmtDate(points[points.length - 1].date) }));
    points.forEach((p, i) => s.append(svg('circle', { cx: x(i), cy: y(p.acc), r: 4, style: 'fill: var(--ink-3); stroke: var(--panel); opacity: 0.8', 'stroke-width': 2 })));
    s.append(svg('path', { d: 'M' + roll.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' L'), fill: 'none', style: 'stroke: var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = points.length - 1;
    s.append(
      svg('circle', { cx: x(last), cy: y(roll[last]), r: 5, style: 'fill: var(--series-1); stroke: var(--panel)', 'stroke-width': 2 }),
      svg('text', { x: x(last) + 10, y: y(roll[last]) + 4, style: 'fill: var(--ink)', 'font-size': 13, 'font-weight': 700, text: roll[last].toFixed(1) }));
    if (hover !== null) {
      s.append(svg('line', { x1: x(hover), x2: x(hover), y1: padT, y2: H - padB, style: 'stroke: var(--ink-3)', 'stroke-width': 1 }),
        svg('circle', { cx: x(hover), cy: y(points[hover].acc), r: 5, style: 'fill: var(--ink); stroke: var(--panel)', 'stroke-width': 2 }));
    }
    const at = (e) => {
      const r = s.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      return Math.max(0, Math.min(points.length - 1, Math.round(((px - padL) / (W - padL - padR)) * (points.length - 1))));
    };
    s.addEventListener('pointermove', (e) => {
      const i = at(e);
      if (i === hover) return;
      hover = i;
      const p = points[i];
      tip.replaceChildren(el('b', {}, p.acc.toFixed(1) + '%'), el('span', { class: 'k' }, `${fmtDate(p.date)} · vs ${p.opp || '?'}${p.outcome ? ' · ' + p.outcome : ''}`));
      tip.style.left = Math.max(80, Math.min(W - 80, x(i))) + 'px';
      tip.style.top = (y(p.acc) - 10) + 'px';
      tip.classList.add('on');
      draw();
    });
    s.addEventListener('pointerleave', () => { hover = null; tip.classList.remove('on'); draw(); });
    s.addEventListener('click', (e) => { if (onSelect) onSelect(points[at(e)].id); });
    holder.append(s);
  }

  const ro = new ResizeObserver(() => { const w = Math.floor(host.clientWidth); if (w && w !== W) { W = w; draw(); } });
  W = Math.floor(host.clientWidth) || 600;
  draw();
  ro.observe(host);
  return { destroy() { ro.disconnect(); } };
}
