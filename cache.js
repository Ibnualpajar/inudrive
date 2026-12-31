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

export async function keys(prefix) {
  const all = await run('readonly', s => s.getAllKeys()) ?? [];
  return all.filter(k => k.startsWith(prefix));
}
const bytes = v => v?.byteLength ?? new Blob([typeof v === 'string' ? v : JSON.stringify(v)]).size;
export async function size(prefix) {
  let total = 0;
  for (const k of await keys(prefix)) total += bytes(await get(k));
  return total;
}
export async function remove(prefix) { for (const k of await keys(prefix)) await del(k); }

// Cache Storage: model AI dan berkas aplikasi
export async function storageSize(match) {
  let total = 0;
  for (const name of (await globalThis.caches?.keys() ?? []).filter(match)) {
    const c = await caches.open(name);
    for (const req of await c.keys()) {
      const res = await c.match(req);
      total += Number(res.headers.get('content-length')) || (await res.blob()).size;
    }
  }
  return total;
}
export async function storageRemove(match) {
  for (const name of (await globalThis.caches?.keys() ?? []).filter(match)) await caches.delete(name);
}
