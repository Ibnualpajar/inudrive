// Semua enkripsi terjadi di perangkat (AES-256-GCM, kunci dari PBKDF2-SHA256).
export const CHUNK = 1024 * 1024;
const TAG = 16, ITER = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();

export const rand = n => crypto.getRandomValues(new Uint8Array(n));
export const b64 = u => btoa(String.fromCharCode(...u));
export const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealText(key, obj) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return b64(out);
}
export async function openText(key, str) {
  const u = unb64(str);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, key, u.subarray(12));
  return JSON.parse(dec.decode(pt));
}

// IV = 8 byte acak per file + 4 byte nomor blok (0 = thumbnail)
function iv(prefix, n) {
  const v = new Uint8Array(12);
  v.set(prefix);
  new DataView(v.buffer).setUint32(8, n);
  return v;
}
export async function sealBlock(key, prefix, n, data) {
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(prefix, n) }, key, data));
}
export async function openBlock(key, prefix, n, data) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv(prefix, n) }, key, data));
}

// Sidik jari isi file (ukuran + 1 MB awal, tengah, akhir) untuk mengenali duplikat.
// Tidak memakai nama atau tanggal karena iOS bisa mengubahnya setiap kali foto dipilih.
export async function fingerprint(file) {
  const at = [0, Math.max(0, Math.floor(file.size / 2) - CHUNK / 2), Math.max(0, file.size - CHUNK)];
  const parts = file.size <= 3 * CHUNK ? [file] : at.map(o => file.slice(o, o + CHUNK));
  const data = await new Blob([String(file.size), ...parts]).arrayBuffer();
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', data)).subarray(0, 16));
}

export const chunkCount = size => Math.ceil(size / CHUNK);
export const sealedSize = (size, thumbLen) => thumbLen + size + chunkCount(size) * TAG;

// Stream terenkripsi: [thumbnail terenkripsi][blok 1][blok 2]...
// File dibaca per 1 MB sehingga tidak perlu dimuat utuh ke memori.
export function encryptStream(key, prefix, file, sealedThumb) {
  let n = 0;
  const total = chunkCount(file.size);
  return new ReadableStream({
    start(c) { if (sealedThumb.length) c.enqueue(sealedThumb); },
    async pull(c) {
      if (n >= total) return c.close();
      const part = await file.slice(n * CHUNK, (n + 1) * CHUNK).arrayBuffer();
      n++;
      c.enqueue(await sealBlock(key, prefix, n, part));
      if (n >= total) c.close();
    }
  });
}

export async function decryptToBlob(key, prefix, source, { size, thumbLen, mime }, onProgress) {
  const parts = [];
  const buf = new Uint8Array(CHUNK + TAG);
  let fill = 0, skip = thumbLen, n = 0, done = 0;
  const total = chunkCount(size);
  const want = () => Math.min(CHUNK, size - n * CHUNK) + TAG;
  for await (let data of source) {
    if (skip) { const s = Math.min(skip, data.length); skip -= s; data = data.subarray(s); }
    while (data.length && n < total) {
      const take = Math.min(want() - fill, data.length);
      buf.set(data.subarray(0, take), fill);
      fill += take; data = data.subarray(take);
      if (fill === want()) {
        const plain = await openBlock(key, prefix, n + 1, buf.subarray(0, fill));
        n++; fill = 0; done += plain.length;
        parts.push(new Blob([plain]));
        onProgress?.(done, size);
      }
    }
  }
  if (n !== total) throw new Error('File tidak lengkap, coba unduh ulang');
  return new Blob(parts, { type: mime });
}
