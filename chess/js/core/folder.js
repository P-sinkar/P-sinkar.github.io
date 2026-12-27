// Optional second home for the library: a folder the visitor picks on their own PC (Chrome and Edge on computers).
// Layout: games/<id>.pgn and reports/<id>.json. The browser's own copy stays the one the app reads, so nothing is lost
// when the folder is unplugged or permission has lapsed; changes made meanwhile are remembered and written later.
import { db } from './db.js';
import { SAFE_ID } from './report.js';

export const folderSupported = 'showDirectoryPicker' in window;

export class Folder {
  constructor(onState) {
    this.handle = null;
    this.state = folderSupported ? 'off' : 'unsupported'; // off | connected | ask | error
    this.error = '';
    this.todo = { write: new Set(), remove: new Set() };
    this.onState = onState;
    this._chain = Promise.resolve();
  }
  get name() { return this.handle ? this.handle.name : ''; }
  get info() { return { state: this.state, name: this.name, error: this.error }; }
  _set(state, error = '') { this.state = state; this.error = error; this.onState(); }

  // Browsers forget the permission between visits; asking again needs a click, so the app shows a Reconnect button.
  async restore() {
    if (!folderSupported) return;
    const saved = await db.get('kv', 'folder');
    if (!saved) return;
    this.handle = saved.handle;
    this.todo = { write: new Set(saved.write), remove: new Set(saved.remove) };
    this.state = await this.handle.queryPermission({ mode: 'readwrite' }) === 'granted' ? 'connected' : 'ask';
  }
  _save() { return db.setKv('folder', this.handle && { handle: this.handle, write: [...this.todo.write], remove: [...this.todo.remove] }); }

  async choose() {
    this.handle = await window.showDirectoryPicker({ id: 'chess-library', mode: 'readwrite' });
    this.todo = { write: new Set(), remove: new Set() };
    await this._save();
    this._set('connected');
  }
  async reconnect() {
    if (await this.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') return false;
    this._set('connected');
    return true;
  }
  async forget() {
    this.handle = null;
    await this._save();
    this._set('off');
  }

  // File work runs one step at a time. A failure (folder moved, disk full) never blocks the app itself.
  _enqueue(fn) {
    const p = this._chain.then(fn);
    this._chain = p.catch(() => {});
    return p;
  }
  async _dir(name) { return this.handle.getDirectoryHandle(name, { create: true }); }
  async _put(dir, file, text) {
    const w = await (await (await this._dir(dir)).getFileHandle(file, { create: true })).createWritable();
    await w.write(text);
    await w.close();
  }
  async _drop(dir, file) {
    try { await (await this._dir(dir)).removeEntry(file); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
  }
  async _writeGame(id, load) {
    const { pgn, report } = await load(id);
    if (pgn) await this._put('games', id + '.pgn', pgn);
    if (report) await this._put('reports', id + '.json', JSON.stringify(report));
  }
  async _removeGame(id) {
    await this._drop('reports', id + '.json');
    await this._drop('games', id + '.pgn');
  }

  // Called after every change to the library. `load(id)` returns { pgn, report }.
  changed(id, kind, load) {
    if (!this.handle) return Promise.resolve();
    return this._enqueue(async () => {
      if (!this.handle) return;
      if (this.state === 'connected') {
        try {
          if (kind === 'remove') await this._removeGame(id); else await this._writeGame(id, load);
          return;
        } catch (e) { this._set(e.name === 'NotAllowedError' ? 'ask' : 'error', e.message); }
      }
      this.todo[kind].add(id);
      this.todo[kind === 'write' ? 'remove' : 'write'].delete(id);
      await this._save();
    });
  }

  async _list(dir, ext) {
    const out = new Set();
    for await (const [name, h] of (await this._dir(dir)).entries()) {
      if (h.kind === 'file' && name.endsWith(ext) && SAFE_ID.test(name.slice(0, -ext.length))) out.add(name.slice(0, -ext.length));
    }
    return out;
  }
  async _text(dir, file) { return (await (await (await this._dir(dir)).getFileHandle(file)).getFile()).text(); }

  // Two-way: games only in the folder are handed to `add(pgn, report, id)`, games only in the app are written out.
  sync({ ids, load, add }) {
    return this._enqueue(async () => {
      try {
        for (const id of this.todo.remove) await this._removeGame(id);
        const games = await this._list('games', '.pgn');
        const reports = await this._list('reports', '.json');
        const mine = new Map(ids());
        let read = 0;
        for (const id of games) {
          if (mine.has(id)) continue;
          let report = null;
          if (reports.has(id)) { try { report = JSON.parse(await this._text('reports', id + '.json')); } catch (_) { /* unreadable: analyse again */ } }
          if (await add(await this._text('games', id + '.pgn'), report, id)) read++;
        }
        let written = 0;
        for (const [id, analysed] of mine) {
          if (games.has(id) && (!analysed || reports.has(id)) && !this.todo.write.has(id)) continue;
          await this._writeGame(id, load);
          written++;
        }
        this.todo = { write: new Set(), remove: new Set() };
        await this._save();
        this._set('connected');
        return { read, written };
      } catch (e) {
        this._set(e.name === 'NotAllowedError' ? 'ask' : 'error', e.message);
        throw e;
      }
    });
  }
}
