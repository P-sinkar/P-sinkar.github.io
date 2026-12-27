import { toast, subscribe, saveFile, addFiles } from '../app.js';
import { library } from '../core/library.js';
import { folderSupported } from '../core/folder.js';
import { el, clear } from '../util.js';

const SPEEDS = [
  { depth: 11, sec: 1, label: 'Quick', hint: 'Finds the clear mistakes' },
  { depth: 14, sec: 3, label: 'Standard', hint: 'A good balance' },
  { depth: 18, sec: 10, label: 'Deep', hint: 'Slowest, for the games that matter' },
];
const games = (n) => `${n} game${n === 1 ? '' : 's'}`;
const report = (fn) => async () => { try { await fn(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'err'); } }; // AbortError: the picker was closed

export function mount(root) {
  const storage = el('section', { class: 'block' });
  const engine = el('section', { class: 'block' });
  const you = el('section', { class: 'block' });
  root.append(el('div', { class: 'page-head' }, el('h1', {}, 'Settings')), el('div', { class: 'settings' }, you, engine, storage));

  // ---------------------------------------------------------------- player names
  function drawYou() {
    clear(you);
    const input = el('input', { type: 'text', value: library.settings.usernames.join(', '), placeholder: 'e.g. magnus, magnus_c (separate with commas)' });
    you.append(el('h2', {}, 'Your player names'),
      el('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); report(async () => { await library.saveSettings({ usernames: input.value.split(',') }); toast('Names saved.'); })(); } },
        el('label', { class: 'field' }, el('span', {}, 'Names you play under'), input,
          el('span', { class: 'hint' }, 'Used to tell your moves from your opponent’s. The Chess.com name you import with is added automatically.')),
        el('div', {}, el('button', { class: 'btn', type: 'submit' }, 'Save names'))));
  }

  // ---------------------------------------------------------------- engine
  function drawEngine() {
    clear(engine);
    const cfg = library.settings.engine;
    const st = library.engine;
    const text = { idle: 'Starts when there is a game to analyse', starting: 'Loading…', ready: `Ready: ${st.name}`, failed: st.error }[st.state];
    const save = (patch) => report(async () => { await library.saveSettings({ engine: patch }); toast('Saved. Applies from the next game.'); })();
    const cores = navigator.hardwareConcurrency || 2;
    const auto = cfg.workers === 0;
    engine.append(el('h2', {}, 'Stockfish'),
      el('p', { class: 'status wrap' }, el('span', { class: 'dot ' + ({ ready: 'ok', failed: 'bad', starting: 'busy' }[st.state] || '') }), text,
        st.state === 'idle' || st.state === 'failed' ? el('button', { class: 'btn small', type: 'button', onclick: report(() => library.checkEngine()) }, st.state === 'failed' ? 'Try again' : 'Test it now') : null),
      el('fieldset', { class: 'choices' }, el('legend', {}, 'How carefully to look'),
        ...SPEEDS.map((s) => {
          const box = el('input', { type: 'radio', name: 'speed', onchange: () => save({ depth: s.depth, maxMoveTimeMs: s.sec * 1000 }) });
          box.checked = cfg.depth === s.depth;
          return el('label', { class: 'choice' }, box, el('span', {}, el('b', {}, s.label), el('span', { class: 'hint' }, `${s.hint}. Depth ${s.depth}, up to ${s.sec} second${s.sec === 1 ? '' : 's'} a position.`)));
        })),
      el('label', { class: 'field narrow' }, el('span', {}, 'Processor cores to use'),
        el('select', { onchange: (e) => save({ workers: +e.target.value }) },
          ...[0, ...Array.from({ length: Math.min(cores, 32) }, (_, i) => i + 1)].map((n) => {
            const o = el('option', { value: n }, n ? String(n) : auto ? `Automatic (${library.workers})` : 'Automatic');
            o.selected = n === cfg.workers;
            return o;
          })),
        el('span', { class: 'hint' }, 'More is faster, but the computer gets warmer and other programs slower.')));
  }

  // ---------------------------------------------------------------- where games are stored
  const folderDone = (r) => { if (r) toast(`Folder is up to date. ${r.read ? `Read ${games(r.read)}. ` : ''}${r.written ? `Saved ${games(r.written)}.` : ''}`.trim()); };
  const button = (label, fn, cls = '') => el('button', { class: 'btn small ' + cls, type: 'button', onclick: report(fn) }, label);

  async function drawStorage() {
    const usage = await library.usage().catch(() => null);
    const f = library.folder.info;
    const total = library.games.size;
    let folder;
    if (!folderSupported) folder = [el('p', {}, 'This browser cannot save to a folder. Chrome and Edge on a computer can. The backup file below works everywhere.')];
    else if (f.state === 'off') {
      folder = [el('p', {}, 'Every game and its analysis is also written to a folder you choose, as ordinary files. If the browser’s data is ever cleared, choose the same folder again and everything comes back.'),
        el('p', { class: 'btns' }, button('Choose a folder', async () => folderDone(await library.chooseFolder())))];
    } else {
      const ok = f.state === 'connected';
      folder = [el('p', { class: 'status wrap' }, el('span', { class: 'dot ' + (ok ? 'ok' : 'bad') }),
        ok ? `Saving to “${f.name}”` : f.state === 'ask' ? `Your browser needs your permission again to use “${f.name}”` : `Could not write to “${f.name}”: ${f.error}`),
      el('p', { class: 'btns' }, button(ok ? 'Check for changes' : 'Reconnect', async () => folderDone(await library.reconnectFolder())),
        button('Choose another folder', async () => folderDone(await library.chooseFolder())),
        button('Stop using it', () => library.folder.forget()))];
    }
    const restoreInput = el('input', { type: 'file', accept: '.json', hidden: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
    clear(storage);
    storage.append(el('h2', {}, 'Your games'),
      el('p', {}, `${games(total)} stored in this browser${usage ? `, using ${(usage.bytes / 1048576).toFixed(usage.bytes < 10485760 ? 1 : 0)} MB` : ''}. ${total && usage && !usage.kept ? 'The browser may clear them if your disk runs low, so keep a copy with one of the options below.' : ''}`),
      el('h3', {}, 'Save to a folder on your PC'), ...folder,
      el('h3', {}, 'Backup file'),
      el('p', {}, 'One file with every game and its analysis. Use it to move to another browser or computer.'),
      el('p', { class: 'btns' },
        button('Download backup', async () => {
          if (!library.games.size) { toast('There are no games to back up yet.', 'err'); return; }
          saveFile(`chess-analyzer-backup-${new Date().toISOString().slice(0, 10)}.json`, await library.backup());
        }),
        button('Restore from backup', () => restoreInput.click()), restoreInput),
      el('h3', {}, 'Start over'),
      el('p', { class: 'btns' }, button('Delete all games', async () => {
        if (!window.confirm(`Delete all ${games(library.games.size)} and their analysis from this browser? Files in a folder on your PC are not touched.`)) return;
        await library.clearAll(); toast('All games deleted from this browser.');
      }, 'danger')));
  }

  drawYou(); drawEngine(); drawStorage();
  return subscribe((t) => {
    if (t === 'engine' || t === 'settings') drawEngine();
    if (t === 'folder' || t === 'games') drawStorage();
    if (t === 'settings' && !you.contains(document.activeElement)) drawYou();
  });
}
