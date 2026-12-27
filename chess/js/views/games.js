import { S, subscribe, toast } from '../app.js';
import { library } from '../core/library.js';
import { SAMPLE_PGN } from '../sample.js';
import { el, clear, fmtDate, num1, resultText } from '../util.js';

const filter = { q: '', result: 'all', side: 'all', tc: 'all' };

// ---------------------------------------------------------------- sorting
// `first` is the direction of the first click on a header (1 = ascending); a second click turns it round.
// A value of null means "nothing to compare" and stays at the bottom in both directions.
const SORT_KEY = 'chess-analyzer-games-sort';
const RESULT_RANK = { win: 0, draw: 1, loss: 2 };
const text = (s) => (s ? String(s).toLowerCase() : null);
const COLS = {
  date: { label: 'Date', first: -1, value: (g) => g.date || null },
  opponent: { label: 'Opponent', first: 1, value: (g) => text(g.side === 'w' ? g.black : g.white) },
  result: { label: 'Result', first: 1, value: (g) => RESULT_RANK[g.outcome] ?? null },
  accuracy: { label: 'Accuracy', cls: 'r', first: -1, value: (g) => (g.side ? g.accuracy[g.side] : g.accuracy.w) ?? null },
  // blunders decide, then mistakes, then inaccuracies
  errors: { label: 'Errors', first: -1, value: (g) => { const c = g.side && g.counts[g.side]; return c ? c.blunder * 1e6 + c.mistake * 1e3 + c.inaccuracy : null; } },
  opening: { label: 'Opening', first: 1, value: (g) => text(g.opening || g.eco) },
  moves: { label: 'Moves', cls: 'r', first: -1, value: (g) => Math.ceil(g.plies / 2) },
};
const sort = { key: 'date', dir: -1 };
try {
  const saved = JSON.parse(localStorage.getItem(SORT_KEY) || 'null');
  if (saved && Object.hasOwn(COLS, saved.key) && (saved.dir === 1 || saved.dir === -1)) Object.assign(sort, { key: saved.key, dir: saved.dir });
} catch (_) { /* ignore */ }

function setSort(key) {
  sort.dir = sort.key === key ? -sort.dir : COLS[key].first;
  sort.key = key;
  try { localStorage.setItem(SORT_KEY, JSON.stringify(sort)); } catch (_) { /* ignore */ }
}

// The library lists the games newest first, and sorting is stable, so ties stay newest first.
function sorted(list) {
  const { value } = COLS[sort.key];
  return list.map((g) => ({ g, v: value(g) })).sort((a, b) => {
    if (a.v === null || b.v === null) return (a.v === null) - (b.v === null);
    return sort.dir * (typeof a.v === 'string' ? a.v.localeCompare(b.v) : a.v - b.v);
  }).map((x) => x.g);
}

function seg(options, key, onChange) {
  const wrap = el('div', { class: 'seg', role: 'group' });
  for (const [val, label] of options) {
    wrap.append(el('button', {
      type: 'button', 'aria-pressed': String(filter[key] === val), text: label,
      onclick: () => { filter[key] = val; onChange(); },
    }));
  }
  return wrap;
}

async function addSample(e) {
  e.target.disabled = true;
  try { await library.addPgn(SAMPLE_PGN); } catch (err) { toast(err.message, 'err'); }
}

function emptyState() {
  return el('div', { class: 'welcome' },
    el('h1', {}, 'See where your chess games turned'),
    el('p', { class: 'lead' }, 'Stockfish checks every move and shows your mistakes, the better move, and the patterns across your games. It runs on your own computer, inside this page.'),
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', onclick: () => document.querySelector('#btnSync').click() }, 'Import from Chess.com'),
      el('button', { class: 'btn', type: 'button', onclick: () => document.querySelector('#btnAdd').click() }, 'Add a PGN file'),
      el('button', { class: 'btn', type: 'button', onclick: addSample }, 'Try a sample game')),
    el('dl', { class: 'facts' },
      el('div', {}, el('dt', {}, 'No account'), el('dd', {}, 'Your Chess.com username is enough. Games from Lichess and other sites work as PGN files, which you can drop anywhere on this page.')),
      el('div', {}, el('dt', {}, 'Games stay with you'), el('dd', {}, 'They are saved in this browser, not on our server. ', el('a', { href: '#/settings' }, 'Settings'), ' has a backup file and, in Chrome and Edge, saving to a folder on your PC.')),
      el('div', {}, el('dt', {}, 'Your computer does the work'), el('dd', {}, 'Keep this page open while games are analysed. If you close it, the rest continue next time.'))));
}

const firstGames = () => el('div', { class: 'empty' }, el('h2', {}, 'Analysing your first games…'),
  el('p', {}, 'They will appear here one by one. The bar at the top shows progress. Keep this page open.'));
const engineProblem = () => el('div', { class: 'empty' }, el('h2', {}, 'Stockfish did not start'), el('p', {}, library.engine.error),
  el('p', {}, el('button', { class: 'btn primary', type: 'button', onclick: () => library.checkEngine().catch(() => {}) }, 'Try again')));

function tableFor(list, hasMe, onSort) {
  const head = el('tr', {}, ...Object.entries(COLS).map(([key, col]) => {
    const on = sort.key === key;
    return el('th', { class: col.cls, 'aria-sort': on ? (sort.dir > 0 ? 'ascending' : 'descending') : null },
      el('button', { type: 'button', class: 'sort' + (on ? ' on' : ''), 'data-sort': key, onclick: () => onSort(key) },
        key === 'opponent' && !hasMe ? 'Players' : col.label, el('span', { class: 'dir', 'aria-hidden': 'true' }, on && sort.dir > 0 ? '▲' : '▼')));
  }));
  const rows = list.map((g) => {
    const me = g.side;
    const opp = me === 'w' ? g.black : g.white;
    const oppElo = me === 'w' ? g.blackElo : g.whiteElo;
    const myAcc = me ? g.accuracy[me] : null;
    const cnt = me ? g.counts[me] : null;
    const resCls = g.outcome || 'none';
    const resLabel = g.outcome === 'win' ? 'Won' : g.outcome === 'loss' ? 'Lost' : g.outcome === 'draw' ? 'Drawn' : resultText(g.result);
    const nameCell = me
      ? el('div', { class: 'opp' }, el('span', { class: 'chip ' + me, title: me === 'w' ? 'You played White' : 'You played Black' }),
        el('div', {}, el('a', { href: '#/game/' + g.id, onclick: (e) => e.stopPropagation() }, el('b', {}, opp)), oppElo ? el('span', { class: 'faint' }, ' ' + oppElo) : null))
      : el('div', {}, el('a', { href: '#/game/' + g.id, onclick: (e) => e.stopPropagation() }, el('b', {}, g.white)), ' vs ', el('b', {}, g.black));
    return el('tr', { class: 'click', onclick: () => { location.hash = '#/game/' + g.id; } },
      el('td', { class: 'muted' }, fmtDate(g.date)),
      el('td', {}, nameCell),
      el('td', {}, el('span', { class: 'res ' + resCls }, resLabel)),
      el('td', { class: 'r num' }, me ? num1(myAcc) : `${num1(g.accuracy.w)} / ${num1(g.accuracy.b)}`),
      el('td', {}, cnt ? el('span', { class: 'mini-counts', title: 'Blunders, mistakes, inaccuracies' },
        ...[['blunder', cnt.blunder], ['mistake', cnt.mistake], ['inaccuracy', cnt.inaccuracy]].map(([k, v]) => el('span', {}, el('i', { style: { background: `var(--c-${k})` } }), v))) : el('span', { class: 'faint' }, '–')),
      el('td', { class: 'muted' }, g.opening || g.eco || '–'),
      el('td', { class: 'r num muted' }, Math.ceil(g.plies / 2)));
  });
  return el('div', { class: 'panel', style: { overflowX: 'auto' } }, el('table', { class: 'list' }, el('thead', {}, head), el('tbody', {}, rows)));
}

export function mount(root) {
  const holder = el('div');
  const render = () => {
    clear(holder);
    const all = S.games;
    head.hidden = !all.length;
    if (!all.length) { holder.append(library.engine.state === 'failed' ? engineProblem() : library.current || library.pending.length ? firstGames() : emptyState()); return; }
    const hasMe = all.some((g) => g.side);
    const q = filter.q.trim().toLowerCase();
    const list = all.filter((g) => {
      if (filter.result !== 'all' && g.outcome !== filter.result) return false;
      if (filter.side !== 'all' && g.side !== filter.side) return false;
      if (filter.tc !== 'all' && g.timeClass !== filter.tc) return false;
      if (q && !`${g.white} ${g.black} ${g.opening} ${g.eco}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const tcs = [...new Set(all.map((g) => g.timeClass))].filter((t) => t && t !== 'unknown');
    const tb = el('div', { class: 'toolbar' },
      el('input', { type: 'search', placeholder: 'Search opponent or opening', value: filter.q, 'aria-label': 'Search games', style: { width: '240px' }, oninput: (e) => { filter.q = e.target.value; const pos = e.target.selectionStart; render(); const i = holder.querySelector('input[type=search]'); i.focus(); i.setSelectionRange(pos, pos); } }),
      hasMe ? seg([['all', 'All'], ['win', 'Won'], ['draw', 'Drawn'], ['loss', 'Lost']], 'result', render) : null,
      hasMe ? seg([['all', 'Any colour'], ['w', 'White'], ['b', 'Black']], 'side', render) : null,
      tcs.length > 1 ? seg([['all', 'Any pace'], ...tcs.map((t) => [t, t[0].toUpperCase() + t.slice(1)])], 'tc', render) : null);
    holder.append(tb);
    if (!hasMe) holder.append(el('p', { class: 'hint', style: { marginBottom: '10px' } }, 'Tell the app which player is you (Settings → Your player names) to see results and accuracy from your side.'));
    holder.append(list.length ? tableFor(sorted(list), hasMe, (key) => { setSort(key); render(); holder.querySelector(`[data-sort="${key}"]`).focus({ preventScroll: true }); }) : el('p', { class: 'muted', style: { padding: '24px 0' } }, 'No games match these filters.'));
  };
  const head = el('div', { class: 'page-head' }, el('div', { class: 'grow' }, el('h1', {}, 'Games'), el('p', { class: 'muted', id: 'gcount' })));
  root.append(head, holder);
  const count = () => { head.querySelector('#gcount').textContent = S.games.length ? `${S.games.length} analysed game${S.games.length === 1 ? '' : 's'}` : ''; };
  render(); count();
  return subscribe((type) => { if (type === 'games' || ((type === 'queue' || type === 'engine') && !S.games.length)) { render(); count(); } });
}
