import { Chessground } from '../../vendor/chessground/chessground.js';
import { Chess } from '../../vendor/chess.mjs';
import { S } from '../app.js';
import { library } from '../core/library.js';
import { el, clear, CLS, fmtDate, uciToSan, pvToText, legalDests, cssVar } from '../util.js';

const KEY = 'chess-analyzer-practice-solved';
const loadSolved = () => { try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (_) { return new Set(); } };
const saveSolved = (set) => { try { localStorage.setItem(KEY, JSON.stringify([...set])); } catch (_) { /* ignore */ } };

export async function mount(root) {
  const pool = library.practice();
  if (!pool.length) {
    root.append(el('div', { class: 'empty' }, el('h2', {}, 'Nothing to practise yet'),
      el('p', {}, S.games.length ? 'Practice uses the mistakes and blunders from your own games. Make sure your player name is set in Settings, then analyse a few more games.' : 'Analyse some games first. Import from Chess.com or drop a PGN anywhere on the page.'),
      el('p', {}, el('a', { class: 'btn', href: S.games.length ? '#/settings' : '#/' }, S.games.length ? 'Open settings' : 'Go to games'))));
    return undefined;
  }

  const solved = loadSolved();
  let idx = Math.max(0, pool.findIndex((p) => !solved.has(p.key)));
  let item = null; let done = false; let attempts = 0;

  const boardEl = el('div', { class: 'board' });
  const meter = el('div', { class: 'meter' });
  const ctx = el('div', { class: 'ctx' });
  const prompt = el('div', { class: 'prompt' });
  const feedback = el('div', { class: 'feedback info' });
  const hintBtn = el('button', { class: 'btn', type: 'button', onclick: hint }, 'Hint');
  const showBtn = el('button', { class: 'btn', type: 'button', onclick: reveal }, 'Show answer');
  const skipBtn = el('button', { class: 'btn quiet', type: 'button', onclick: () => next() }, 'Skip');
  const nextBtn = el('button', { class: 'btn primary', type: 'button', onclick: () => next() }, 'Next position');
  const gameLink = el('a', { class: 'hint' });
  const side = el('div', { class: 'pz' },
    el('div', {}, el('h1', {}, 'Practice'), meter),
    ctx, prompt, feedback, el('div', { class: 'row' }, hintBtn, showBtn, skipBtn, nextBtn), el('div', {}, gameLink));
  root.append(el('div', { class: 'practice' }, el('div', { class: 'stage' }, el('div', { class: 'board-box' }, boardEl)), side));

  const cg = Chessground(boardEl, {
    coordinates: true, animation: { enabled: true, duration: 150 }, highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: onUserMove } },
    drawable: { enabled: false, visible: true, brushes: { best: { key: 'best', color: cssVar('--accent') || '#2f52d0', opacity: 0.85, lineWidth: 10 } } },
  });
  const ro = new ResizeObserver(() => cg.redrawAll());
  ro.observe(boardEl);

  function setFeedback(kind, title, text) {
    feedback.className = 'feedback ' + kind;
    feedback.replaceChildren(el('b', {}, title), text ? el('span', { class: 'muted' }, text) : null);
  }

  function load() {
    item = pool[idx]; done = false; attempts = 0;
    const { dests, turn, check } = legalDests(item.fen);
    const color = item.side === 'w' ? 'white' : 'black';
    cg.set({ fen: item.fen, orientation: color, turnColor: turn, check: check ? turn : false, lastMove: undefined, movable: { color, dests } });
    cg.setAutoShapes([]);
    const playedSan = item.san;
    meter.textContent = `${solved.size} of ${pool.length} solved · position ${idx + 1} of ${pool.length}`;
    ctx.textContent = `vs ${item.opp} · ${fmtDate(item.date)}${item.opening ? ' · ' + item.opening : ''}`;
    prompt.textContent = `Find a better move for ${color === 'white' ? 'White' : 'Black'}.`;
    setFeedback('info', `In the game you played ${playedSan}`, ` It was a ${CLS[item.cls].label.toLowerCase()} and cost about ${item.loss}% of your winning chances.`);
    nextBtn.style.display = 'none'; hintBtn.disabled = false; showBtn.disabled = false; skipBtn.style.display = '';
    gameLink.textContent = 'Open the game at this move';
    gameLink.href = `#/game/${encodeURIComponent(item.gameId)}/${item.ply + 1}`;
  }

  function finish(msg, title) {
    done = true;
    solved.add(item.key); saveSolved(solved);
    cg.set({ movable: { color: undefined } });
    setFeedback('good', title, msg);
    nextBtn.style.display = ''; hintBtn.disabled = true; showBtn.disabled = true; skipBtn.style.display = 'none';
    meter.textContent = `${solved.size} of ${pool.length} solved · position ${idx + 1} of ${pool.length}`;
    nextBtn.focus();
  }

  function onUserMove(from, to) {
    if (done) return;
    // find the legal move (auto-queen on promotion)
    const chess = new Chess(item.fen);
    const mv = chess.moves({ verbose: true }).find((m) => m.from === from && m.to === to && (!m.promotion || m.promotion === 'q'));
    const uci = from + to + (mv && mv.promotion ? mv.promotion : '');
    const bestWin = item.lines[0].win;
    const hit = item.lines.find((l) => l.uci === uci);
    if (uci === item.best) {
      finish(` ${uciToSan(item.fen, uci)} is the engine’s top choice.`, 'Correct');
    } else if (hit && bestWin - hit.win <= 4) {
      finish(` ${uciToSan(item.fen, uci)} is nearly as good as the engine’s favourite, ${uciToSan(item.fen, item.best)}.`, 'Good alternative');
    } else {
      attempts++;
      const same = uci === item.uci;
      setFeedback('bad', same ? 'That is the move you played' : 'Not quite',
        same ? ` It cost about ${item.loss}%. Try something else.` : ' That is not among the engine’s top moves here. Try again, ask for a hint, or show the answer.');
      setTimeout(() => {
        const { dests, turn } = legalDests(item.fen);
        const color = item.side === 'w' ? 'white' : 'black';
        cg.set({ fen: item.fen, turnColor: turn, lastMove: undefined, movable: { color, dests } });
      }, 350);
    }
  }

  function hint() {
    const a = item.best.slice(0, 2);
    cg.setAutoShapes([{ orig: a, brush: 'best' }]);
    setFeedback('info', 'Hint', ` Look at the piece on ${a}.`);
  }

  function reveal() {
    cg.setAutoShapes([{ orig: item.best.slice(0, 2), dest: item.best.slice(2, 4), brush: 'best' }]);
    const line = pvToText(item.fen, item.lines[0].pv.length ? item.lines[0].pv : [item.best], 6);
    done = true;
    cg.set({ movable: { color: undefined } });
    setFeedback('info', `Best was ${uciToSan(item.fen, item.best)}`, line ? ` Main line: ${line}` : '');
    nextBtn.style.display = ''; hintBtn.disabled = true; showBtn.disabled = true; skipBtn.style.display = 'none';
  }

  function next() {
    const n = pool.length;
    for (let step = 1; step <= n; step++) {
      const j = (idx + step) % n;
      if (!solved.has(pool[j].key)) { idx = j; load(); return; }
    }
    // everything solved: show a finish message
    clear(feedback);
    setFeedback('good', 'All positions solved', ' Analyse more games to refill the list.');
    nextBtn.style.display = 'none';
  }

  load();
  return () => { ro.disconnect(); cg.destroy(); };
}
