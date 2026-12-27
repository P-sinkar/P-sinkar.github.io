import { library } from './core/library.js';
import { el, clear } from './util.js';

export const S = { games: [] };
export const subscribe = (fn) => library.on(fn);

const $ = (sel) => document.querySelector(sel);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function toast(msg, kind) {
  const t = el('div', { class: 'toast' + (kind === 'err' ? ' err' : ''), role: kind === 'err' ? 'alert' : 'status' }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 9000 : 5000);
}

export function saveFile(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------- status area in the top bar
function renderStatus() {
  const box = $('#status');
  clear(box);
  const { current, pending, engine, paused, elsewhere, folder } = library;
  const pauseBtn = () => el('button', { class: 'btn quiet small', type: 'button', onclick: () => library.setPaused(!paused) }, paused ? 'Resume' : 'Pause');
  if (engine.state === 'failed') {
    box.append(el('span', { class: 'dot bad' }), el('a', { href: '#/settings' }, 'Engine problem'));
  } else if (current) {
    const pct = Math.round((current.done / current.total) * 100);
    box.append(
      el('span', { class: 'dot' + (paused ? '' : ' busy') }),
      el('span', { class: 'txt', title: `${current.white} vs ${current.black}` }, paused ? 'Paused' : 'Analysing', pending.length ? ` · ${pending.length} more waiting` : ''),
      el('span', { class: 'progress', role: 'progressbar', 'aria-label': 'Analysis of the current game', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, el('i', { style: { width: pct + '%' } })),
      pauseBtn());
  } else if (pending.length) {
    const text = elsewhere ? 'Analysing in another tab' : paused ? `Paused · ${pending.length} waiting` : engine.state === 'starting' ? 'Loading Stockfish…' : `${pending.length} waiting`;
    box.append(el('span', { class: 'dot' + (paused ? '' : ' busy') }), el('span', { class: 'txt' }, text), elsewhere ? null : pauseBtn());
  } else if (folder.state === 'ask' || folder.state === 'error') {
    box.append(el('span', { class: 'dot bad' }), el('a', { href: '#/settings' }, 'Reconnect folder'));
  }
}

library.on((type, data) => {
  if (type === 'games' || type === 'settings') S.games = library.list();
  if (type === 'failed') toast('Analysis failed: ' + data.message, 'err');
  if (['queue', 'progress', 'engine', 'folder'].includes(type)) renderStatus();
});

// ---------------------------------------------------------------- adding files (button + drag and drop)
export async function addFiles(files) {
  let added = 0; let dup = 0; let bad = 0; let failed = false;
  for (const f of files) {
    try {
      const text = await f.text();
      const r = /\.json$/i.test(f.name) ? await library.restoreBackup(text) : await library.addPgn(text);
      added += r.added; dup += r.duplicates; bad += r.invalid || 0;
    } catch (e) { failed = true; toast(`${f.name}: ${e.message}`, 'err'); }
  }
  if (added) toast(`Added ${plural(added, 'game')}${dup ? ` (${dup} already here)` : ''}.`);
  else if (dup) toast(`Already in your library: ${plural(dup, 'game')}.`);
  if (bad) toast(`${plural(bad, 'game')} could not be read (not standard chess, or a broken PGN).`, 'err');
  if (!added && !dup && !bad && !failed) toast('No games found in that file.', 'err');
}

function setupDrop() {
  const drop = $('#drop');
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; drop.classList.add('on'); e.preventDefault(); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('on'); } });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; drop.classList.remove('on');
    addFiles([...e.dataTransfer.files]);
  });
  $('#btnAdd').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) addFiles(files); });
}

// ---------------------------------------------------------------- Chess.com dialog
function setupSync() {
  const dlg = $('#syncDlg'); const form = $('#syncForm'); const msg = $('#syncMsg'); const goBtn = $('#syncGo');
  const setMsg = (t, err) => { msg.textContent = t; msg.classList.toggle('err', !!err); };
  $('#btnSync').addEventListener('click', () => {
    const c = library.settings.chesscom;
    form.username.value = c.username || library.settings.usernames[0] || '';
    form.months.value = String(c.months);
    form.maxGames.value = String(c.maxGames);
    for (const cb of form.querySelectorAll('input[name=tc]')) cb.checked = c.timeClasses.includes(cb.value);
    if (!library.syncing) setMsg('');
    dlg.showModal();
  });
  $('#syncCancel').addEventListener('click', () => dlg.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    goBtn.disabled = true; setMsg('Contacting Chess.com…');
    try {
      const { added, known } = await library.syncChesscom({
        username: form.username.value.trim(), months: +form.months.value, maxGames: +form.maxGames.value,
        timeClasses: [...form.querySelectorAll('input[name=tc]:checked')].map((c) => c.value),
      }, (m) => setMsg(m));
      if (added) { dlg.close(); toast(`Added ${plural(added, 'game')}. Keep this page open while they are analysed.`); }
      else setMsg(known ? `Nothing new: ${plural(known, 'matching game')} already imported.` : 'No games found for those settings.');
    } catch (err) { setMsg(err.message, true); } finally { goBtn.disabled = false; }
  });
}

// ---------------------------------------------------------------- theme
function setupTheme() {
  const KEY = 'chess-analyzer-theme';
  const modes = ['dark', 'light', 'auto'];
  let mode = 'dark'; // the look of the rest of the website
  try { mode = localStorage.getItem(KEY) || mode; } catch (_) { /* storage blocked */ }
  const apply = () => {
    if (mode === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = mode;
    $('#btnTheme').title = `Theme: ${mode} (click to change)`;
  };
  apply();
  $('#btnTheme').addEventListener('click', () => {
    mode = modes[(modes.indexOf(mode) + 1) % modes.length];
    try { localStorage.setItem(KEY, mode); } catch (_) { /* ignore */ }
    apply();
    toast(`Theme: ${mode}`);
  });
}

// ---------------------------------------------------------------- router
const VIEWS = {
  '': () => import('./views/games.js'),
  game: () => import('./views/review.js'),
  dashboard: () => import('./views/dashboard.js'),
  practice: () => import('./views/practice.js'),
  settings: () => import('./views/settings.js'),
  about: () => import('./views/about.js'),
};
let cleanup = null;
let token = 0;

async function route() {
  const mine = ++token;
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const key = Object.hasOwn(VIEWS, parts[0] || '') ? parts[0] || '' : '';
  for (const a of document.querySelectorAll('[data-nav]')) {
    const on = (a.dataset.nav === 'games' && (key === '' || key === 'game')) || a.dataset.nav === key;
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const root = $('#view');
  clear(root);
  window.scrollTo(0, 0);
  try {
    const mod = await VIEWS[key]();
    if (mine !== token) return;
    const result = await mod.mount(root, parts.slice(1));
    if (mine !== token) { if (typeof result === 'function') result(); return; }
    cleanup = typeof result === 'function' ? result : null;
  } catch (e) {
    console.error(e);
    root.replaceChildren(el('div', { class: 'empty' }, el('h2', {}, 'Something went wrong'), el('p', {}, e.message)));
  }
}

async function start() {
  setupTheme();
  try { await library.open(); } catch (e) {
    console.error(e);
    $('#view').replaceChildren(el('div', { class: 'empty' }, el('h2', {}, 'This browser is not letting the app store games'),
      el('p', {}, 'Private windows and some privacy settings block it. Try a normal window, or another browser.')));
    return;
  }
  S.games = library.list();
  setupDrop(); setupSync(); renderStatus();
  window.addEventListener('hashchange', route);
  route();
}
start();
