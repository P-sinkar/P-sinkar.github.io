import { Chessground } from '../../vendor/chessground/chessground.js';
import { Chess } from '../../vendor/chess.mjs';
import { toast, saveFile } from '../app.js';
import { APP_NAME } from '../site.js';
import { library } from '../core/library.js';
import { el, clear, CLS, isBad, fmtEval, fmtEvalShort, fmtDate, fmtClock, resultText, pvMoves, uciToSan, legalDests, cssVar } from '../util.js';
import { evalGraph } from '../charts.js';
import { explainMove, keyMoments } from '../coach.js';

const OPTS_KEY = 'chess-analyzer-options';
const OPT_ROWS = [
  ['evalbar', 'Evaluation bar', 'The bar beside the board'],
  ['lines', 'Engine lines', 'The engine’s best lines for the position'],
  ['arrow', 'Suggestion arrow', 'Draws the engine’s favourite move. Off by default, so it does not give the answer away'],
  ['feedback', 'Move feedback', 'Marks best moves, inaccuracies, mistakes and blunders on the board and in the move list'],
];

export async function mount(root, args) {
  const id = args[0];
  let rep;
  try { rep = await library.report(id); } catch (e) {
    root.append(el('div', { class: 'empty' }, el('h2', {}, 'Game not ready'),
      el('p', {}, e.message === 'Game not found' ? 'This game is not analysed yet. If it was just added, give it a minute and check the Games list.' : e.message),
      el('p', {}, el('a', { href: '#/' }, 'Back to games'))));
    return undefined;
  }

  const N = rep.moves.length;
  const P = rep.positions;
  const me = rep.side || null; // 'w' | 'b' | null
  let ply = Math.max(0, Math.min(N, parseInt(args[1], 10) || 0));
  let flipped = me === 'b';
  // display options (the menu under the board); the arrow stays off by default so it does not give the answer away
  const opts = { evalbar: true, lines: true, arrow: false, feedback: true };
  try {
    Object.assign(opts, JSON.parse(localStorage.getItem(OPTS_KEY) || '{}'));
  } catch (_) { /* ignore */ }
  let showBest = false; // "Best": show the position before this move, with the better move drawn
  let trial = null; // an engine line being tried on the board: { base, idx, line, moves, step }; the game stays at `ply`
  let retry = null; // { i, tries, done, revealed, msg, fen, lastMove }

  const meta = rep.meta;
  const nameOf = (c) => (c === 'w' ? meta.white : meta.black);
  const eloOf = (c) => (c === 'w' ? meta.whiteElo : meta.blackElo);
  const sum = rep.summary;
  const oppColor = me ? (me === 'w' ? 'b' : 'w') : null;

  // ---------------------------------------------------------------- board column
  const boardEl = el('div', { class: 'board' });
  const evalbar = el('div', { class: 'evalbar', role: 'img' }, el('div', { class: 'white' }), el('span', { class: 'eb-top' }), el('span', { class: 'eb-bot' }));
  const stripTop = el('div', { class: 'strip' });
  const stripBot = el('div', { class: 'strip' });
  const btn = (label, title, fn) => el('button', { class: 'btn icon-btn', type: 'button', title, 'aria-label': title, onclick: fn }, label);
  const prevBad = el('button', { class: 'btn small', type: 'button', onclick: () => jumpBad(-1) }, '‹ Mistake');
  const nextBad = el('button', { class: 'btn small', type: 'button', onclick: () => jumpBad(1) }, 'Mistake ›');
  const saveOpts = () => { try { localStorage.setItem(OPTS_KEY, JSON.stringify(opts)); } catch (_) { /* ignore */ } };
  const optBoxes = {};
  const menu = el('div', { class: 'opts-menu', id: 'optsMenu', role: 'group', 'aria-label': 'Display options', hidden: true },
    ...OPT_ROWS.map(([k, label, hint]) => {
      const box = el('input', { type: 'checkbox', role: 'switch', onchange: (e) => { opts[k] = e.target.checked; saveOpts(); applyOpts(); draw(); } });
      box.checked = !!opts[k];
      optBoxes[k] = box;
      return el('label', { class: 'check', title: hint }, box, label);
    }));
  const menuBtn = el('button', { class: 'btn icon-btn', type: 'button', id: 'optsBtn', title: 'Display options', 'aria-label': 'Display options', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: () => toggleMenu() }, '⋯');
  const optsWrap = el('span', { class: 'opts-wrap' }, menuBtn, menu);
  function toggleMenu(open) {
    const want = open === undefined ? menu.hidden : open;
    menu.hidden = !want;
    menuBtn.setAttribute('aria-expanded', String(want));
  }
  const controls = el('div', { class: 'controls' },
    btn('«', 'First position (Home)', () => goFirst()), btn('‹', 'Previous move (←)', () => goBy(-1)),
    btn('›', 'Next move (→)', () => goBy(1)), btn('»', 'Last position (End)', () => goLast()),
    btn('⇅', 'Flip board (F)', () => { flipped = !flipped; draw(); }),
    el('span', { class: 'grow' }),
    prevBad, nextBad, optsWrap);
  const stage = el('div', { class: 'stage' }, stripTop, evalbar, el('div', { class: 'board-box' }, boardEl), stripBot, controls);

  // ---------------------------------------------------------------- side column
  const coachBox = el('div', { class: 'coach', 'aria-live': 'polite' });
  const actionsBox = el('div', { class: 'coach-actions' });
  const graphHost = el('div');
  const linesBox = el('div', { class: 'lines' });
  const movesBox = el('div', { class: 'moves', tabindex: '0', role: 'list', 'aria-label': 'Moves' });
  const moveBtns = [];
  for (let i = 0; i < N; i += 2) {
    const row = el('div', { class: 'row', role: 'listitem' }, el('span', { class: 'n' }, i / 2 + 1));
    for (const j of [i, i + 1]) {
      if (j >= N) { row.append(el('span')); continue; }
      const m = rep.moves[j];
      const b = el('button', { class: 'mv cls-' + m.cls, type: 'button', onclick: () => goto(j + 1), title: `${CLS[m.cls].label}${isBad(m.cls) ? ` (−${m.loss}%)` : ''}` },
        m.san, (isBad(m.cls) || m.cls === 'best') ? el('span', { class: 'ann' }, CLS[m.cls].glyph) : null,
        m.clk !== null && m.clk !== undefined ? el('span', { class: 't' }, fmtClock(m.clk)) : null);
      moveBtns[j] = b;
      row.append(b);
    }
    movesBox.append(row);
  }
  const linesWrap = el('details', { class: 'lines-wrap', open: true }, el('summary', {}, 'Engine lines for this position'), linesBox);
  const side = el('div', { class: 'side-col' }, el('div', { class: 'coach-wrap' }, coachBox, actionsBox), movesBox, graphHost, linesWrap);
  const reviewEl = el('div', { class: 'review' }, stage, side);
  root.append(reviewEl);
  function applyOpts() {
    stage.classList.toggle('no-evalbar', !opts.evalbar);
    linesWrap.hidden = !opts.lines;
    reviewEl.classList.toggle('no-feedback', !opts.feedback);
  }
  applyOpts();

  // ---------------------------------------------------------------- board
  const cg = Chessground(boardEl, {
    // not viewOnly: chessground only attaches its mouse handlers when the board is created interactive.
    // Moving is switched on per position (Retry) through movable/selectable/draggable.
    fen: P[ply].fen, orientation: flipped ? 'black' : 'white', coordinates: true,
    movable: { free: false, color: undefined }, selectable: { enabled: false }, draggable: { enabled: false }, premovable: { enabled: false },
    animation: { enabled: true, duration: 140 }, highlight: { lastMove: true, check: true },
    drawable: {
      enabled: false, visible: true,
      brushes: {
        best: { key: 'best', color: cssVar('--accent') || '#2f52d0', opacity: 0.85, lineWidth: 10 },
        better: { key: 'better', color: cssVar('--c-best') || '#1b9e54', opacity: 0.9, lineWidth: 11 },
        played: { key: 'played', color: cssVar('--c-mistake') || '#e07a2f', opacity: 0.7, lineWidth: 7 },
      },
    },
  });
  const graph = evalGraph(graphHost, rep, { onSelect: (i) => goto(i) });
  const ro = new ResizeObserver(() => cg.redrawAll());
  ro.observe(boardEl);

  const turnOf = (i) => P[i].fen.split(' ')[1];
  const sqPair = (uci) => [uci.slice(0, 2), uci.slice(2, 4)];
  const sideName = (c) => (c === 'w' ? 'White' : 'Black');

  const explained = new Map();
  function explain(i) {
    if (!explained.has(i)) {
      let e;
      try { e = explainMove(rep, i); } catch (err) {
        const m = rep.moves[i];
        e = { headline: `${m.san} is ${CLS[m.cls].label.toLowerCase()}`, lines: [], cls: m.cls, mine: me === m.color, canRetry: false, bestUci: m.best, bestSan: m.best ? uciToSan(P[i].fen, m.best) : null, bestText: '', evalLine: P[i + 1].lines[0], moveNo: Math.floor(i / 2) + 1, san: m.san, color: m.color };
      }
      explained.set(i, e);
    }
    return explained.get(i);
  }

  function clockFor(color, upTo) {
    for (let i = upTo - 1; i >= 0; i--) if (rep.moves[i].color === color && rep.moves[i].clk !== null && rep.moves[i].clk !== undefined) return rep.moves[i].clk;
    return null;
  }

  function drawStrip(box, color, viewPly, turn) {
    clear(box);
    const clk = clockFor(color, viewPly);
    box.append(...[
      el('span', { class: 'chip ' + color }),
      el('span', { class: 'name' }, nameOf(color)),
      eloOf(color) ? el('span', { class: 'elo' }, eloOf(color)) : null,
      me === color ? el('span', { class: 'faint', style: { fontSize: '13px' } }, 'you') : null,
      el('span', { class: 'clock' + (turn === color ? ' active' : '') }, clk === null ? '–' : fmtClock(clk))].filter(Boolean));
  }

  // ---------------------------------------------------------------- main redraw
  function draw() {
    // which position is on the board?
    const viewPly = basePly();
    const tried = trial ? trial.moves[trial.step - 1] : null;
    const fen = tried ? tried.fen : retry && retry.fen ? retry.fen : P[viewPly].fen;
    const mv = ply > 0 ? rep.moves[ply - 1] : null;
    let lastMove;
    if (tried) lastMove = sqPair(tried.uci);
    else if (retry) lastMove = retry.lastMove || (retry.i > 0 ? sqPair(rep.moves[retry.i - 1].uci) : undefined);
    else if (showBest) lastMove = ply > 1 ? sqPair(rep.moves[ply - 2].uci) : undefined;
    else lastMove = mv ? sqPair(mv.uci) : undefined;

    let isCheck = false; let turn = 'w';
    try { const c = new Chess(fen); isCheck = c.isCheck(); turn = c.turn(); } catch (_) { /* ignore */ }
    const cfg = { fen, orientation: flipped ? 'black' : 'white', lastMove, check: isCheck ? (turn === 'w' ? 'white' : 'black') : false };
    if (retry && !retry.done && !trial) {
      const d = legalDests(fen);
      Object.assign(cfg, { turnColor: d.turn, selectable: { enabled: true }, draggable: { enabled: true }, movable: { free: false, color: d.turn, dests: d.dests, showDests: true, events: { after: onRetryMove } } });
    } else {
      Object.assign(cfg, { selectable: { enabled: false }, draggable: { enabled: false }, movable: { color: undefined, dests: new Map() } });
    }
    cg.set(cfg);

    const shapes = [];
    const showTop = trial ? trial.line : P[viewPly].lines[0];
    if (trial) {
      const next = trial.moves[trial.step];
      if (opts.arrow && next) { const [x, y] = sqPair(next.uci); shapes.push({ orig: x, dest: y, brush: 'best' }); }
    } else if (retry) {
      if (retry.revealed && showTop.pv.length) { const [x, y] = sqPair(showTop.pv[0]); shapes.push({ orig: x, dest: y, brush: 'better' }); }
    } else if (showBest && mv) {
      const [px, py] = sqPair(mv.uci); shapes.push({ orig: px, dest: py, brush: 'played' });
      if (mv.best) { const [bx, by] = sqPair(mv.best); shapes.push({ orig: bx, dest: by, brush: 'better' }); }
    } else {
      if (opts.arrow && showTop && showTop.pv.length) { const [x, y] = sqPair(showTop.pv[0]); shapes.push({ orig: x, dest: y, brush: 'best' }); }
      if (opts.feedback && mv && (isBad(mv.cls) || mv.cls === 'best')) shapes.push({ orig: mv.uci.slice(2, 4), label: { text: CLS[mv.cls].glyph, fill: cssVar('--c-' + mv.cls) } });
    }
    cg.setAutoShapes(shapes);

    // eval bar (white's share of the bar)
    const win = showTop ? showTop.win : 50;
    evalbar.classList.toggle('flipped', flipped);
    evalbar.querySelector('.white').style.height = win + '%';
    const short = fmtEvalShort(showTop);
    const whiteAhead = win >= 50;
    const labelOnTop = whiteAhead ? flipped : !flipped;
    const tspan = evalbar.querySelector('.eb-top'); const bspan = evalbar.querySelector('.eb-bot');
    tspan.textContent = labelOnTop ? short : '';
    bspan.textContent = labelOnTop ? '' : short;
    tspan.style.color = whiteAhead ? '#1b2638' : '#e8edf3';
    bspan.style.color = whiteAhead ? '#1b2638' : '#e8edf3';
    evalbar.setAttribute('aria-label', `Evaluation ${fmtEval(showTop)}`);

    drawStrip(flipped ? stripTop : stripBot, 'w', viewPly, turn);
    drawStrip(flipped ? stripBot : stripTop, 'b', viewPly, turn);
    graph.setPly(ply);
    drawCoach();
    drawActions();
    drawLines(viewPly);
    moveBtns.forEach((b, i) => { if (b) b.setAttribute('aria-current', String(i + 1 === ply)); });
    const cur = moveBtns[ply - 1];
    if (cur) movesBox.scrollTop = Math.max(0, cur.offsetTop - movesBox.clientHeight / 2 + cur.clientHeight / 2);
    else movesBox.scrollTop = 0;
    const badList = badPlies();
    prevBad.disabled = !badList.some((p) => p < ply);
    nextBad.disabled = !badList.some((p) => p > ply);
    try { history.replaceState(null, '', `#/game/${encodeURIComponent(id)}/${ply}`); } catch (_) { /* ignore */ }
  }

  // ---------------------------------------------------------------- coach
  const glyphOf = (cls) => CLS[cls].glyph || '✓';
  const evalPill = (line) => el('span', { class: 'evalpill' + (line && line.cp < 0 ? ' neg' : ''), title: 'Evaluation from White’s point of view' }, fmtEval(line));
  const avatar = () => el('div', { class: 'coach-av', 'aria-hidden': 'true' }, '♞');

  function bubble({ cls, caption, evalLine, headline, lines, extra }) {
    return [
      el('div', { class: 'coach-row' }, avatar(),
        el('div', { class: 'bubble' + (cls ? ' cls-' + cls : '') },
          el('div', { class: 'cap' }, el('span', {}, caption || ''), evalLine ? evalPill(evalLine) : null),
          el('div', { class: 'headline' }, cls ? el('i', { class: 'badge cls-' + cls }, glyphOf(cls)) : null, el('span', {}, headline)),
          ...(lines || []).map((t) => el('p', {}, t)),
          extra || null)),
    ];
  }

  function captionFor(e) {
    const num = `${e.moveNo}${e.color === 'w' ? '.' : '…'}`;
    if (me) return (e.color === me ? 'Your move' : `${nameOf(e.color)}’s move`) + ' · ' + num;
    return `${sideName(e.color)} · ${num}`;
  }

  function drawCoach() {
    clear(coachBox);
    coachBox.className = 'coach';
    if (trial) { coachBox.append(...trialBubble()); return; }
    if (retry) { coachBox.append(...retryBubble()); return; }
    if (ply === 0) { coachBox.append(...introCard()); return; }
    const e = explain(ply - 1);
    coachBox.classList.add('cls-' + e.cls);
    let extra = null;
    if (showBest && e.bestSan) {
      extra = el('div', { class: 'best-box' },
        el('div', { class: 'k' }, 'Best was'),
        el('div', { class: 'v' }, el('b', {}, e.bestSan), e.bestText ? el('span', { class: 'muted' }, ' · ' + e.bestText) : null),
        el('div', { class: 'k small' }, `The board shows the position before ${e.san}. Green is the better move, orange is what was played.`));
    }
    coachBox.append(...bubble({ cls: e.cls, caption: captionFor(e), evalLine: e.evalLine, headline: e.headline, lines: e.lines, extra }));
    if (ply === N) coachBox.append(endNote());
  }

  function endNote() {
    const parts = [resultText(meta.result)];
    if (meta.termination) parts.push(meta.termination);
    return el('div', { class: 'end-note' }, el('b', {}, 'Game over'), ' · ' + parts.join(' · '));
  }

  // The start-of-game card: accuracy, a one-line verdict and the moments worth looking at.
  function introCard() {
    const cnt = sum.counts[me || 'w'];
    const col = (c) => {
      const cc = sum.counts[c];
      return el('div', { class: 'acc' },
        el('div', { class: 'who' }, el('span', { class: 'chip ' + c }), nameOf(c), me === c ? el('span', { class: 'faint' }, 'you') : null),
        el('div', { class: 'big' }, sum.accuracy[c] === null ? '–' : sum.accuracy[c].toFixed(1)),
        el('div', { class: 'small' }, 'accuracy'),
        el('div', { class: 'tally' }, ...['blunder', 'mistake', 'inaccuracy'].map((k) => el('span', { title: CLS[k].plural }, el('i', { class: `badge cls-${k}` }, CLS[k].glyph), cc[k]))));
    };
    const moments = keyMoments(rep, 5);
    const verdict = (() => {
      if (!me) return 'Step through the game, or jump straight to the big mistakes below.';
      const bad = cnt.blunder + cnt.mistake;
      if (!bad) return 'No mistakes or blunders from you in this game. Step through it to see how the engine rated each move.';
      return `You made ${cnt.blunder ? cnt.blunder + ' blunder' + (cnt.blunder > 1 ? 's' : '') : ''}${cnt.blunder && cnt.mistake ? ' and ' : ''}${cnt.mistake ? cnt.mistake + ' mistake' + (cnt.mistake > 1 ? 's' : '') : ''}. The biggest ones are below.`;
    })();
    const info = [fmtDate(meta.date), meta.timeControl ? describeTc(meta.timeControl) : null, meta.opening || meta.eco || null].filter(Boolean).join(' · ');
    return [
      el('div', { class: 'coach-row' }, avatar(),
        el('div', { class: 'bubble' },
          el('div', { class: 'cap' }, el('span', {}, 'Game review')),
          el('div', { class: 'headline serif' }, el('span', {}, `${meta.white} vs ${meta.black}`)),
          el('p', { class: 'muted' }, info),
          el('p', { class: 'muted' }, `${resultText(meta.result)}${meta.termination ? ' · ' + meta.termination : ''}`, meta.link ? [' · ', el('a', { href: meta.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open on site')] : null),
          el('div', { class: 'acc-row' }, col('w'), col('b')),
          el('p', {}, verdict),
          moments.length ? el('div', { class: 'moments' }, ...moments.map((k) => el('button', { type: 'button', class: 'moment cls-' + k.cls, onclick: () => goto(k.ply) },
            el('i', { class: 'badge cls-' + k.cls }, CLS[k.cls].glyph),
            el('span', { class: 'mn' }, `${k.moveNo}${k.color === 'w' ? '.' : '…'} ${k.san}`),
            el('span', { class: 'ml' }, CLS[k.cls].label),
            el('span', { class: 'loss' }, `−${k.loss}%`)))) : null,
          el('div', { class: 'tools' },
            el('button', { class: 'btn small', type: 'button', onclick: reanalyse }, 'Re-analyse'),
            el('button', { class: 'btn small', type: 'button', onclick: async () => saveFile(id + '.pgn', new Blob([await library.pgn(id)], { type: 'application/x-chess-pgn' })) }, 'Download PGN'),
            el('button', { class: 'btn small danger', type: 'button', onclick: remove }, 'Delete')))),
    ];
  }

  // ---------------------------------------------------------------- trying an engine line
  // The position the engine lines belong to, whatever is on the board right now.
  const basePly = () => (retry ? retry.i : showBest ? Math.max(0, ply - 1) : ply);

  function tryLine(idx, step) {
    const base = basePly();
    const line = P[base].lines[idx];
    const moves = pvMoves(P[base].fen, line.pv);
    if (!moves.length) return;
    trial = { base, idx, line, moves, step: Math.max(1, Math.min(moves.length, step)) };
    drawInPlace();
    // on a narrow screen the board sits above the lines: bring it back into view
    if (stage.getBoundingClientRect().bottom < 200) stage.scrollIntoView({ block: 'start' });
  }

  function stepTrial(dir) {
    const step = trial.step + dir;
    if (step < 1) { endTrial(); return; }
    if (step > trial.moves.length) return;
    trial.step = step;
    drawInPlace();
  }

  function endTrial() { trial = null; drawInPlace(); }

  // Redraw without moving the engine lines under the pointer (the coach card above them changes height),
  // and keep keyboard focus on the move that was pressed.
  function drawInPlace() {
    const hadFocus = linesWrap.contains(document.activeElement);
    const top = linesBox.getBoundingClientRect().top;
    draw();
    side.scrollTop += linesBox.getBoundingClientRect().top - top;
    if (hadFocus) (linesBox.querySelector('[aria-current="true"]') || linesBox.querySelector('button') || linesBox).focus({ preventScroll: true });
  }

  function trialBubble() {
    const { base, idx, line, moves, step } = trial;
    const m = moves[step - 1];
    const from = base ? `after ${Math.ceil(base / 2)}${base % 2 ? '.' : '…'} ${rep.moves[base - 1].san}` : 'from the start';
    const next = moves[step];
    return bubble({
      caption: `Engine line ${idx + 1} · ${from}`,
      evalLine: line,
      headline: m.san,
      lines: [`Move ${step} of ${moves.length} in this line.${next ? '' : ' That is as far as the engine’s saved line goes.'}`, 'These moves were not played in the game.'],
    });
  }

  // ---------------------------------------------------------------- retry
  function retryBubble() {
    const i = retry.i;
    const m = rep.moves[i];
    const e = explain(i);
    const cap = `Retry · ${e.moveNo}${m.color === 'w' ? '.' : '…'}`;
    if (retry.done) {
      return bubble({ cls: 'best', caption: cap, headline: retry.title, lines: retry.lines });
    }
    if (retry.revealed) {
      return bubble({ caption: cap, headline: `Best was ${e.bestSan}`, lines: [e.bestText ? `Main line: ${e.bestText}` : ''].filter(Boolean) });
    }
    if (retry.tries === 0) {
      return bubble({ caption: cap, headline: 'Find a better move', lines: [`In the game you played ${m.san}, which was ${/^[aeiou]/i.test(CLS[m.cls].label) ? 'an' : 'a'} ${CLS[m.cls].label.toLowerCase()}. Drag a piece to try something else.`] });
    }
    return bubble({ cls: 'mistake', caption: cap, headline: retry.title, lines: retry.lines });
  }

  function startRetry() {
    if (ply === 0) return;
    const i = ply - 1;
    if (!explain(i).canRetry) return;
    showBest = false;
    retry = { i, tries: 0, done: false, revealed: false, title: '', lines: [], fen: null, lastMove: null };
    draw();
  }

  function endRetry() { retry = null; showBest = false; draw(); }

  function onRetryMove(from, to) {
    if (!retry || retry.done) return;
    const i = retry.i;
    const played = rep.moves[i];
    const chess = new Chess(P[i].fen);
    const mv = chess.moves({ verbose: true }).find((x) => x.from === from && x.to === to && (!x.promotion || x.promotion === 'q'));
    if (!mv) { draw(); return; }
    const uci = from + to + (mv.promotion || '');
    const mineWin = (w) => (played.color === 'w' ? w : 100 - w);
    const lines = P[i].lines;
    const bestWin = mineWin(lines[0].win);
    const hit = lines.find((l) => l.pv[0] === uci);
    const e = explain(i);
    if (uci === played.best || (hit && bestWin - mineWin(hit.win) <= 4)) {
      const isBest = uci === played.best;
      chess.move({ from, to, promotion: mv.promotion });
      retry.done = true; retry.fen = chess.fen(); retry.lastMove = [from, to];
      retry.title = isBest ? `${mv.san} is the best move` : `${mv.san} is a good alternative`;
      retry.lines = isBest ? ['That is what the engine wanted here. Well done.'] : [`Nearly as good as the engine’s favourite, ${e.bestSan}.`];
      draw();
      return;
    }
    retry.tries++;
    retry.title = uci === played.uci ? `${mv.san} is the move you played` : `${mv.san} is not the answer`;
    retry.lines = [uci === played.uci ? 'That is the one that went wrong. Try something else.' : 'That is not among the engine’s top moves here. Try again, or press Show best.'];
    retry.revealed = false;
    // show the message, then put the pieces back
    drawCoach(); drawActions();
    setTimeout(() => { if (retry && !retry.done) { retry.lastMove = null; draw(); } }, 450);
  }

  // ---------------------------------------------------------------- actions row
  function drawActions() {
    clear(actionsBox);
    const b = (label, fn, opts = {}) => el('button', { class: 'btn' + (opts.primary ? ' primary' : ''), type: 'button', onclick: fn, title: opts.title, 'aria-pressed': opts.pressed === undefined ? null : String(opts.pressed) }, label);
    if (trial) {
      const more = trial.step < trial.moves.length;
      actionsBox.append(b('Back to game', endTrial, { title: 'Return to the game position (Esc)', primary: !more }));
      if (more) actionsBox.append(b('Next in line ▸', () => stepTrial(1), { primary: true, title: 'Next move of this line (→)' }));
      return;
    }
    if (retry) {
      if (retry.done) { actionsBox.append(b('Continue ▸', endRetry, { primary: true })); return; }
      actionsBox.append(b(retry.revealed ? 'Try again' : 'Show best', () => { retry.revealed = !retry.revealed; draw(); }, { title: 'Reveal the engine’s move' }), b('Exit retry', endRetry));
      return;
    }
    if (ply === 0) { actionsBox.append(b('Start review ▸', () => goto(1), { primary: true })); return; }
    const e = explain(ply - 1);
    const m = rep.moves[ply - 1];
    if (e.bestUci && e.bestUci !== m.uci) {
      actionsBox.append(b(showBest ? 'Back to move' : 'Best', () => { showBest = !showBest; draw(); }, { title: 'Show the better move (B)', pressed: showBest }));
    }
    if (e.canRetry) actionsBox.append(b('Retry', startRetry, { title: 'Try to find the better move yourself (R)' }));
    if (ply < N) actionsBox.append(b('Next ▸', () => goto(ply + 1), { primary: true, title: 'Next move (→)' }));
    else actionsBox.append(b('Game summary', () => goto(0), { primary: true }));
  }

  function drawLines(viewPly) {
    clear(linesBox);
    const fen = P[viewPly].fen;
    const lines = P[viewPly].lines;
    if (!lines[0].pv.length) {
      linesBox.append(el('div', { class: 'line' }, el('span', { class: 'ev' }, fmtEval(lines[0])), el('span', { class: 'pv' }, lines[0].mate === 0 ? 'Checkmate' : 'Game over')));
      return;
    }
    lines.forEach((l, idx) => {
      const on = !!trial && trial.idx === idx;
      // each move is a button; a click anywhere else on the row starts the line from its first move
      linesBox.append(el('div', { class: 'line playable' + (on ? ' on' : ''), title: 'Click a move to try this line on the board', onclick: (e) => { if (!e.target.closest('button')) tryLine(idx, 1); } },
        el('span', { class: 'ev' + (l.cp < 0 ? ' neg' : '') }, fmtEval(l)),
        el('span', { class: 'pv' }, pvMoves(fen, l.pv).map((m, k) => [
          el('span', { class: 'pm' }, m.num ? m.num + ' ' : null,
            el('button', { type: 'button', 'aria-current': on && trial.step === k + 1 ? 'true' : null, onclick: () => tryLine(idx, k + 1) }, m.san)), ' ']),
        on ? el('button', { class: 'btn small back', type: 'button', onclick: endTrial }, 'Back to game') : null)));
    });
  }

  function badPlies() {
    const out = [];
    rep.moves.forEach((m, i) => { if ((m.cls === 'mistake' || m.cls === 'blunder') && (!me || m.color === me)) out.push(i + 1); });
    return out;
  }
  function jumpBad(dir) {
    const list = badPlies();
    const target = dir > 0 ? list.find((p) => p > ply) : [...list].reverse().find((p) => p < ply);
    if (target) goto(target);
  }

  function goto(p) {
    ply = Math.max(0, Math.min(N, p));
    showBest = false; retry = null; trial = null;
    draw();
  }
  // The arrows and the keyboard step through an engine line while one is being tried, and through the game otherwise.
  const goBy = (dir) => { if (trial) stepTrial(dir); else goto(ply + dir); };
  const goFirst = () => { if (trial) endTrial(); else goto(0); };
  const goLast = () => { if (trial) stepTrial(trial.moves.length - trial.step); else goto(N); };

  async function reanalyse() {
    try { await library.reanalyse(id); toast('Analysing this game again. Open it from the Games list when it is done.'); } catch (e) { toast(e.message, 'err'); }
  }
  async function remove() {
    if (!window.confirm('Delete this game and its analysis? The original PGN is deleted too.')) return;
    try { await library.remove(id); location.hash = '#/'; } catch (e) { toast(e.message, 'err'); }
  }

  const onKey = (e) => {
    if (e.key === 'Escape' && !menu.hidden) { toggleMenu(false); menuBtn.focus(); return; }
    if (e.key === 'Escape' && trial) { endTrial(); return; }
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft') { goBy(-1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { goBy(1); e.preventDefault(); }
    else if (e.key === 'Home') { goFirst(); e.preventDefault(); }
    else if (e.key === 'End') { goLast(); e.preventDefault(); }
    else if (e.key === 'f' || e.key === 'F') { flipped = !flipped; draw(); }
    else if ((e.key === 'b' || e.key === 'B') && !retry && !trial && ply > 0) { const m = rep.moves[ply - 1]; if (m.best && m.best !== m.uci) { showBest = !showBest; draw(); } }
    else if ((e.key === 'r' || e.key === 'R') && !retry && !trial) startRetry();
  };
  window.addEventListener('keydown', onKey);
  const onDocClick = (e) => { if (!menu.hidden && !optsWrap.contains(e.target)) toggleMenu(false); };
  document.addEventListener('click', onDocClick);
  document.title = `${meta.white} vs ${meta.black} · ${APP_NAME}`;
  draw();

  return () => {
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('click', onDocClick);
    ro.disconnect(); graph.destroy(); cg.destroy();
    document.title = APP_NAME;
  };
}

function describeTc(tc) {
  if (tc.includes('/')) { const d = parseInt(tc.split('/')[1], 10); return d ? `${Math.round(d / 86400)} day/move` : tc; }
  const [base, inc] = tc.split('+').map((x) => parseInt(x, 10));
  if (!Number.isFinite(base)) return tc;
  const min = base / 60;
  return `${Number.isInteger(min) ? min : min.toFixed(1)} min${inc ? ' + ' + inc : ''}`;
}
