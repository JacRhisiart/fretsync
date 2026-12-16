// Song library kept in the browser (IndexedDB). Nothing is uploaded anywhere.
const DB = 'fretsync';
const STORE = 'songs';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}

export const listSongs = async () =>
  ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => b.updated - a.updated);
export const getSong = (id) => tx('readonly', (s) => s.get(id));
export const putSong = (song) => tx('readwrite', (s) => s.put({ ...song, updated: Date.now() }));
export const deleteSong = (id) => tx('readwrite', (s) => s.delete(id));
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
