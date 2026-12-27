import { S, subscribe } from '../app.js';
import { library } from '../core/library.js';
import { el, clear, CLS, CLS_ORDER, pct, num1 } from '../util.js';
import { trendChart } from '../charts.js';

const f = { timeClass: '', side: '', days: 0 };

export function mount(root) {
  const filters = el('div', { class: 'filters' });
  const body = el('div', { class: 'dash' });
  const head = el('div', { class: 'page-head' }, el('div', { class: 'grow' }, el('h1', {}, 'Dashboard'), el('p', { class: 'muted', id: 'dsub' })));
  root.append(head, filters, body);
  let chart = null;

  function load() {
    const d = library.dashboard(f);
    drawFilters(d);
    drawBody(d);
  }

  function drawFilters(d) {
    clear(filters);
    const paces = ['', ...new Set(S.games.map((g) => g.timeClass).filter((t) => t && t !== 'unknown'))];
    const seg = (key, opts) => el('div', { class: 'seg', role: 'group' }, ...opts.map(([v, label]) => el('button', {
      type: 'button', 'aria-pressed': String(f[key] === v), text: label, onclick: () => { f[key] = v; load(); },
    })));
    filters.append(...[
      el('span', { class: 'lbl' }, 'Show'),
      seg('days', [[0, 'All time'], [90, 'Last 90 days'], [30, 'Last 30 days']]),
      seg('side', [['', 'Both colours'], ['w', 'As White'], ['b', 'As Black']]),
      paces.length > 2 ? seg('timeClass', paces.map((t) => [t, t ? t[0].toUpperCase() + t.slice(1) : 'Any pace'])) : null].filter(Boolean));
  }

  function drawBody(d) {
    if (chart) { chart.destroy(); chart = null; }
    clear(body);
    head.querySelector('#dsub').textContent = d.total.games ? `${d.total.games} game${d.total.games === 1 ? '' : 's'} as ${d.me.join(', ')}${d.filtered ? ' (filtered)' : ''}` : '';
    if (!d.total.games) {
      body.append(el('div', { class: 'empty' },
        el('h2', {}, d.filtered ? 'No games match these filters' : (S.games.length ? 'Who are you in these games?' : 'Nothing to show yet')),
        el('p', {}, d.filtered ? 'Try a wider range.' : (S.games.length
          ? 'Add your player name (as it appears in the PGN) in Settings so the app can tell your moves from your opponent’s.'
          : 'Analyse a few games first. Import from Chess.com or drop a PGN anywhere on the page.')),
        !d.filtered && S.games.length ? el('p', {}, el('a', { class: 'btn', href: '#/settings' }, 'Open settings')) : null));
      return;
    }

    // ---- hero: accuracy + record
    const t = d.total;
    const decided = t.wins + t.draws + t.losses;
    const seg = (cls, label, n) => (n ? el('div', { class: cls, style: { flex: `${n} 1 0` }, title: `${label}: ${n}` }, decided && (n / decided) > 0.09 ? String(n) : '') : null);
    body.append(el('section', { class: 'hero' },
      el('div', {},
        el('div', { class: 'figure' }, t.avgAccuracy === null ? '–' : t.avgAccuracy.toFixed(1), el('small', {}, '%')),
        el('p', { class: 'cap' }, 'Average accuracy. How close your moves were to the engine’s best, game by game.')),
      el('div', { class: 'record' },
        el('h3', {}, `Record${t.scorePct !== null ? ` · you score ${t.scorePct.toFixed(0)}%` : ''}`),
        el('div', { class: 'stack', role: 'img', 'aria-label': `${t.wins} won, ${t.draws} drawn, ${t.losses} lost` },
          seg('win', 'Won', t.wins), seg('draw', 'Drawn', t.draws), seg('loss', 'Lost', t.losses)),
        el('div', { class: 'stack-legend' },
          el('span', {}, el('i', { style: { background: 'var(--win)' } }), `Won ${t.wins}`),
          el('span', {}, el('i', { style: { background: 'var(--draw)' } }), `Drawn ${t.draws}`),
          el('span', {}, el('i', { style: { background: 'var(--loss)' } }), `Lost ${t.losses}`)))));

    // ---- three quick stats
    const col = (name, c) => el('div', { class: 'stat' }, el('h3', {}, name),
      el('div', { class: 'v' }, c ? num1(c.avgAccuracy) : '–'),
      el('div', { class: 'd' }, c ? `accuracy · ${c.scorePct === null ? '–' : c.scorePct.toFixed(0) + '%'} score over ${c.games} game${c.games === 1 ? '' : 's'}` : 'no games'));
    body.append(el('section', { class: 'trio' },
      col('As White', d.byColor.white), col('As Black', d.byColor.black),
      el('div', { class: 'stat' }, el('h3', {}, 'Per game'),
        el('div', { class: 'v' }, `${num1(d.perGame.blunders)}`, el('small', { class: 'muted', style: { fontSize: '16px', fontWeight: 500 } }, ' blunders')),
        el('div', { class: 'd' }, `${num1(d.perGame.mistakes)} mistakes · ${num1(d.perGame.inaccuracies)} inaccuracies`))));

    // ---- trend + phases
    const trendHost = el('div');
    const maxBad = Math.max(1, ...Object.values(d.phases).map((p) => p.badPer100 || 0));
    const phaseRows = [['opening', 'Opening'], ['middlegame', 'Middlegame'], ['endgame', 'Endgame']].map(([k, label]) => {
      const p = d.phases[k];
      const w = p.badPer100 === null ? 0 : (p.badPer100 / (maxBad * 1.25)) * 100;
      return el('div', { class: 'hbar' },
        el('div', {}, label, el('div', { class: 'sub' }, `${p.moves} moves`)),
        el('div', { class: 'track', title: `${p.badMoves} mistakes or blunders in ${p.moves} moves` },
          el('div', { class: 'fill', style: { width: w + '%' } }),
          el('div', { class: 'val', style: { left: w + '%' } }, p.badPer100 === null ? '–' : p.badPer100.toFixed(1))));
    });
    body.append(el('section', { class: 'two' },
      el('div', { class: 'block' }, el('h2', {}, 'Accuracy over time'),
        el('p', { class: 'desc' }, 'Each dot is one game. Click it to review that game.'), trendHost),
      el('div', { class: 'block' }, el('h2', {}, 'Where you go wrong'),
        el('p', { class: 'desc' }, 'Mistakes and blunders per 100 of your moves, by phase. The longest bar is your weakest phase.'),
        el('div', { class: 'hbars' }, phaseRows))));
    chart = trendChart(trendHost, d.trend, { onSelect: (id) => { location.hash = '#/game/' + id; } });

    // ---- move quality
    const total = CLS_ORDER.reduce((s, k) => s + d.classTotals[k], 0) || 1;
    body.append(el('section', { class: 'block' }, el('h2', {}, 'Quality of your moves'),
      el('p', { class: 'desc' }, 'Every move you played, graded against the engine’s best.'),
      el('div', { class: 'stack', role: 'img', 'aria-label': CLS_ORDER.map((k) => `${d.classTotals[k]} ${CLS[k].plural}`).join(', ') },
        ...CLS_ORDER.map((k) => { const n = d.classTotals[k]; const share = n / total; return n ? el('div', { style: { flex: `${n} 1 0`, background: `var(--c-${k})` }, title: `${CLS[k].label}: ${n}` }, share > 0.06 ? Math.round(share * 100) + '%' : '') : null; })),
      el('div', { class: 'stack-legend' }, ...CLS_ORDER.map((k) => el('span', {}, el('i', { style: { background: `var(--c-${k})` } }), `${CLS[k].label} ${d.classTotals[k]}`)))));

    // ---- openings
    if (d.openings.length) {
      const rows = d.openings.map((o) => el('tr', {},
        el('td', {}, el('b', {}, o.opening), o.flag ? el('span', { class: 'flag', style: { marginLeft: '8px' } }, 'Needs work') : null),
        el('td', { class: 'muted' }, o.color),
        el('td', { class: 'r num' }, o.games),
        el('td', { class: 'r num' }, o.scorePct === null ? '–' : o.scorePct.toFixed(0) + '%'),
        el('td', { class: 'r num' }, num1(o.avgAccuracy)),
        el('td', { class: 'r num' }, o.avgEval20 === null ? '–' : o.avgEval20.toFixed(0) + '%')));
      body.append(el('section', { class: 'block' }, el('h2', {}, 'Openings'),
        el('p', { class: 'desc' }, '“After move 10” is your share of the winning chances once both sides have played ten moves. Below 45% means the opening itself is costing you.'),
        el('div', { class: 'panel', style: { overflowX: 'auto' } }, el('table', { class: 'list' },
          el('thead', {}, el('tr', {}, ...[['Opening', ''], ['Colour', ''], ['Games', 'r'], ['Score', 'r'], ['Accuracy', 'r'], ['After move 10', 'r']].map(([h, c]) => el('th', { class: c }, h)))),
          el('tbody', {}, rows)))));
    }

    body.append(el('section', { class: 'block' },
      el('p', {}, el('a', { class: 'btn primary', href: '#/practice' }, 'Practice your worst positions')),
      el('details', { class: 'data', style: { marginTop: '18px' } }, el('summary', {}, 'How these numbers are worked out'),
        el('div', { class: 'notes' }, el('ul', {},
          el('li', {}, 'Every position is searched by Stockfish. A move’s “loss” is how much of your winning chances it gave away compared with the best move.'),
          el('li', {}, 'Best = the engine’s top move. Excellent ≤ 2% loss, good ≤ 5%, inaccuracy ≤ 10%, mistake ≤ 20%, blunder > 20%.'),
          el('li', {}, 'Accuracy uses Lichess’s published formula, so it is comparable to their numbers but will not match Chess.com’s exactly.'),
          el('li', {}, 'Phases: the first 10 moves are the opening; once little material is left it is the endgame; everything else is the middlegame.'))))));
  }

  const un = subscribe((type) => { if (type === 'games') load(); });
  load();
  return () => { un(); if (chart) chart.destroy(); };
}
