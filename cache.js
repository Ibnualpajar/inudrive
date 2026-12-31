// Cache lokal di IndexedDB. Hanya menyimpan data yang masih terenkripsi.
const db = new Promise((res, rej) => {
  const r = indexedDB.open('teledrive-cache', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function run(mode, fn) {
  try {
    const store = (await db).transaction('kv', mode).objectStore('kv');
    return await new Promise((res, rej) => {
      const r = fn(store);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  } catch (e) { console.warn(e); } // cache hanya pelengkap
}
export const get = key => run('readonly', s => s.get(key));
export const set = (key, value) => run('readwrite', s => s.put(value, key));
export const del = key => run('readwrite', s => s.delete(key));
export const clear = () => run('readwrite', s => s.clear());
