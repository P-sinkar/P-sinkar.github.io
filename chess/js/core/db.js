// The visitor's library, in this browser's IndexedDB. Nothing here is sent anywhere.
//   games    { id, fp, date, pgn }      every game added
//   reports  full analysis, by id
//   index    what the lists and the dashboard need from each report, so opening the app does not read every report
//   cache    evaluations of opening positions that repeat across games
//   kv       settings, sync memory, the chosen folder
const NAME = 'chess-analyzer';
const STORES = ['games', 'reports', 'index', 'cache', 'kv'];

const asPromise = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

let opening = null;
function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) db.createObjectStore(s, ['games', 'reports', 'index'].includes(s) ? { keyPath: 'id' } : undefined);
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); opening = null; };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
    opening.catch(() => { opening = null; });
  }
  return opening;
}

// Runs `fn(store…)` in one transaction and resolves once it is safely written.
async function write(stores, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Could not save'));
    fn(...stores.map((s) => tx.objectStore(s)));
  });
}
async function read(store, fn) {
  const db = await open();
  return asPromise(fn(db.transaction(store).objectStore(store)));
}

export const db = {
  get: (store, key) => read(store, (s) => s.get(key)),
  all: (store) => read(store, (s) => s.getAll()),
  putGames: (games) => write(['games'], (s) => { for (const g of games) s.put(g); }),
  putReport: (report, entry) => write(['reports', 'index'], (r, i) => { r.put(report); i.put(entry); }),
  setCache: (key, value) => write(['cache'], (s) => { s.put(value, key); }),
  setKv: (key, value) => write(['kv'], (s) => { s.put(value, key); }),
  removeGame: (id) => write(['games', 'reports', 'index'], (...stores) => { for (const s of stores) s.delete(id); }),
  clear: (stores) => write(stores, (...all) => { for (const s of all) s.clear(); }),
};
