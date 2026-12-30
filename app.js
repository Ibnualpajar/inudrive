import * as C from './crypto.js';
import * as tg from './tg.js';

const $ = s => document.querySelector(s);
const MAX_SIZE = 2000 * 1024 * 1024;
let key, items = [], dirs = [], cwd = '', thumbUrls = new Map(), current = null;

const screen = id => document.querySelectorAll('.screen').forEach(e => e.hidden = e.id !== id);
const status = (t = '') => { $('#status').textContent = t; $('#status').hidden = !t; };
const errText = e => e?.text || e?.message || String(e);

// Form satu isian untuk nomor HP, kode, password, dan kata sandi enkripsi
function ask(title, { type = 'text', hint = '', mode = 'text', auto = 'off' } = {}) {
  screen('prompt');
  $('#p-title').textContent = title;
  $('#p-hint').textContent = hint;
  const i = $('#p-input');
  Object.assign(i, { type, inputMode: mode, autocomplete: auto, value: '' });
  setTimeout(() => i.focus(), 50);
  return new Promise(res => $('#prompt').onsubmit = e => {
    e.preventDefault();
    if (!i.value) return;
    screen('loading');
    res(type === 'password' ? i.value : i.value.trim());
  });
}

async function connect(apiId, apiHash) {
  screen('loading');
  tg.init(apiId, apiHash);
  let note = '';
  await tg.login({
    phone: () => ask('Nomor HP Telegram', { mode: 'tel', hint: 'Format internasional, contoh +62812…', auto: 'tel' }),
    code: () => ask('Kode login', { mode: 'numeric', hint: note || 'Cek pesan dari Telegram.', auto: 'one-time-code' }),
    password: () => ask('Password 2 langkah', { type: 'password', hint: note }),
    invalidCodeCallback: () => { note = 'Salah, coba lagi.'; },
    codeSentCallback: () => {}
  });
  $('#loading p').textContent = 'Membuka drive…';
  screen('loading');
  await tg.openDrive();
  await unlock(await tg.list());
}

async function unlock(msgs) {
  const km = msgs.filter(m => m.text.startsWith('TDKEY1.')).pop();
  if (km) {
    const [, salt, check] = km.text.split('.');
    let hint = '';
    for (;;) {
      const pass = await ask('Kata sandi enkripsi', { type: 'password', hint });
      const k = await C.deriveKey(pass, C.unb64(salt));
      try { await C.openText(k, check); key = k; break; }
      catch { hint = 'Kata sandi salah.'; }
    }
  } else {
    if (msgs.some(m => m.text.startsWith('TD1.'))) throw new Error('Pesan kunci di channel terhapus, file lama tidak bisa dibuka.');
    let hint = 'Minimal 10 karakter. Kalau lupa, file TIDAK bisa dipulihkan.';
    let pass;
    for (;;) {
      pass = await ask('Buat kata sandi enkripsi', { type: 'password', hint });
      if (pass.length < 10) { hint = 'Terlalu pendek, minimal 10 karakter.'; continue; }
      if (await ask('Ulangi kata sandi', { type: 'password' }) === pass) break;
      hint = 'Tidak sama, ulangi dari awal.';
    }
    const salt = C.rand(16);
    key = await C.deriveKey(pass, salt);
    await tg.sendText(`TDKEY1.${C.b64(salt)}.${await C.sealText(key, { ok: 1 })}`);
  }
  await load(msgs);
}

async function load(msgs) {
  screen('loading');
  items = []; dirs = [];
  for (const m of msgs ?? await tg.list()) {
    if (!m.text.startsWith('TD1.')) continue;
    try {
      const meta = await C.openText(key, m.text.slice(4));
      if (meta.k === 'dir') dirs.push({ id: m.id, path: meta.n });
      else if (m.isFile) items.push({ id: m.id, ...meta });
    } catch { /* bukan milik kata sandi ini */ }
  }
  screen('drive');
  render();
}

const fmt = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
const parent = p => p.split('/').slice(0, -1).join('/');

function render() {
  const q = $('#search').value.toLowerCase();
  $('#back').hidden = !cwd;
  $('#where').textContent = cwd || 'TeleDrive';
  const all = new Set();
  for (const p of [...dirs.map(d => d.path), ...items.map(i => i.f)]) {
    const s = p ? p.split('/') : [];
    s.forEach((_, i) => all.add(s.slice(0, i + 1).join('/')));
  }
  const folders = q ? [] : [...all].filter(p => parent(p) === cwd).sort();
  const files = items.filter(i => q ? i.n.toLowerCase().includes(q) : i.f === cwd).sort((a, b) => b.d - a.d);
  const grid = $('#grid');
  grid.replaceChildren();
  for (const p of folders) {
    const el = tile('📁', p.split('/').pop());
    el.classList.add('folder');
    el.onclick = () => { cwd = p; render(); };
    grid.append(el);
  }
  observer.disconnect();
  for (const it of files) {
    const el = tile(it.m.startsWith('video/') ? '🎬' : it.m.startsWith('audio/') ? '🎵' : it.m.startsWith('image/') ? '🖼️' : '📄', it.n);
    el.onclick = () => view(it);
    el.item = it;
    if (it.t) thumbUrls.has(it.id) ? paint(el, thumbUrls.get(it.id)) : observer.observe(el);
    grid.append(el);
  }
  $('#empty').hidden = folders.length + files.length > 0;
}
function tile(icon, name) {
  const el = document.createElement('button');
  el.className = 'tile';
  const i = document.createElement('span'), n = document.createElement('small');
  i.textContent = icon; n.textContent = name;
  el.append(i, n);
  return el;
}
function paint(el, url) {
  const img = new Image();
  img.src = url; img.alt = el.item.n;
  el.querySelector('span').replaceWith(img);
  el.classList.add('pic');
}

// Thumbnail: cukup unduh awal file lalu dekripsi, bukan seluruh file
let queue = Promise.resolve();
const observer = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  observer.unobserve(e.target);
  queue = queue.then(() => loadThumb(e.target)).catch(console.warn);
}), { rootMargin: '200px' });

async function loadThumb(el) {
  const it = el.item;
  if (!el.isConnected) return;
  const buf = new Uint8Array(it.t);
  let have = 0, limit = 4096;
  while (limit < it.t) limit *= 2;
  for await (const d of tg.download(it.id, limit)) {
    const take = Math.min(d.length, it.t - have);
    buf.set(d.subarray(0, take), have);
    have += take;
    if (have >= it.t) break;
  }
  const plain = await C.openBlock(key, C.unb64(it.p), 0, buf);
  const url = URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' }));
  thumbUrls.set(it.id, url);
  if (el.isConnected) paint(el, url);
}

async function makeThumb(file) {
  const video = file.type.startsWith('video/');
  if (!video && !file.type.startsWith('image/')) return null;
  const url = URL.createObjectURL(file);
  const el = document.createElement(video ? 'video' : 'img');
  try {
    await new Promise((res, rej) => {
      const t = setTimeout(rej, 8000);
      el.onerror = rej;
      if (video) {
        el.muted = true; el.playsInline = true; el.preload = 'auto';
        el.onloadeddata = () => { el.onseeked = () => { clearTimeout(t); res(); }; el.currentTime = Math.min(0.5, el.duration / 2); };
      } else el.onload = () => { clearTimeout(t); res(); };
      el.src = url;
      if (video) el.load();
    });
    const w = el.videoWidth || el.naturalWidth, h = el.videoHeight || el.naturalHeight;
    const scale = Math.min(1, 320 / Math.max(w, h));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * scale)); cv.height = Math.max(1, Math.round(h * scale));
    cv.getContext('2d').drawImage(el, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.7));
    return blob && new Uint8Array(await blob.arrayBuffer());
  } catch { return null; }
  finally { URL.revokeObjectURL(url); }
}

// Caption Telegram dibatasi 1024 karakter
function clip(s, max) {
  const e = new TextEncoder();
  const chars = [...s];
  while (e.encode(chars.join('')).length > max) chars.splice(Math.max(0, chars.length - 8), 1);
  return chars.join('');
}

async function upload(files) {
  let lock;
  try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  const folder = cwd, failed = [];
  for (const [i, file] of files.entries()) {
    const label = `${i + 1}/${files.length} ${file.name}`;
    try {
      if (!file.size) throw new Error('file kosong');
      if (file.size > MAX_SIZE) throw new Error('lebih dari 2000 MB');
      status(`Mengenkripsi ${label}`);
      const prefix = C.rand(8);
      const thumb = await makeThumb(file);
      const sealed = thumb ? await C.sealBlock(key, prefix, 0, thumb) : new Uint8Array(0);
      const meta = { n: clip(file.name, 200), m: clip(file.type || 'application/octet-stream', 80), s: file.size, f: folder, t: sealed.length, p: C.b64(prefix), d: Date.now() };
      const size = C.sealedSize(file.size, sealed.length);
      const id = await tg.sendFile(C.encryptStream(key, prefix, file, sealed), size, 'TD1.' + await C.sealText(key, meta),
        done => status(`Mengunggah ${label} · ${Math.round(done / size * 100)}%`));
      items.push({ id, ...meta });
      if (thumb) thumbUrls.set(id, URL.createObjectURL(new Blob([thumb], { type: 'image/jpeg' })));
      render();
    } catch (e) { console.error(e); failed.push(`${file.name}: ${errText(e)}`); }
  }
  status();
  lock?.release();
  if (failed.length) alert('Gagal diunggah:\n' + failed.join('\n'));
}

async function view(it) {
  const v = $('#viewer'), body = $('#v-body');
  const token = current = { it };
  $('#v-name').textContent = `${it.n} · ${fmt(it.s)}`;
  $('#v-save').disabled = true;
  body.textContent = 'Mengunduh…';
  v.hidden = false;
  try {
    const source = (async function* () {
      for await (const d of tg.download(it.id)) { if (current !== token) throw new Error('batal'); yield d; }
    })();
    const blob = await C.decryptToBlob(key, C.unb64(it.p), source, { size: it.s, thumbLen: it.t, mime: it.m },
      (a, b) => { if (current === token) body.textContent = `Mengunduh & dekripsi… ${Math.round(a / b * 100)}%`; });
    if (current !== token) return;
    token.blob = blob;
    token.url = URL.createObjectURL(blob);
    const kind = it.m.split('/')[0];
    let el;
    if (kind === 'image' || kind === 'video' || kind === 'audio') {
      el = document.createElement(kind === 'image' ? 'img' : kind);
      if (kind !== 'image') { el.controls = true; el.playsInline = true; }
      el.src = token.url;
    } else if (kind === 'text' && it.s < 1048576) {
      el = document.createElement('pre'); el.textContent = await blob.text();
    } else {
      el = document.createElement('p'); el.textContent = 'Tekan Simpan untuk membuka atau membagikan file ini.';
    }
    body.replaceChildren(el);
    $('#v-save').disabled = false;
  } catch (e) { if (current === token) body.textContent = 'Gagal: ' + errText(e); }
}
function closeViewer() {
  if (current?.url) URL.revokeObjectURL(current.url);
  current = null;
  $('#viewer').hidden = true;
  $('#v-body').replaceChildren();
}

const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); status(); alert(errText(e)); } };

$('#v-close').onclick = closeViewer;
$('#v-save').onclick = async () => {
  const { it, blob, url } = current;
  const file = new File([blob], it.n, { type: it.m });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  Object.assign(document.createElement('a'), { href: url, download: it.n }).click();
};
$('#v-del').onclick = guard(async () => {
  const { it } = current;
  if (!confirm(`Hapus permanen "${it.n}"?`)) return;
  await tg.remove([it.id]);
  items = items.filter(x => x !== it);
  closeViewer(); render();
});
$('#v-move').onclick = guard(async () => {
  const { it } = current;
  const n = prompt('Nama file', it.n);
  if (!n) return;
  const f = prompt('Folder (kosongkan untuk halaman utama)', it.f);
  if (f === null) return;
  const meta = { ...it, n: clip(n, 200), f: cleanPath(f) };
  delete meta.id;
  await tg.editCaption(it.id, 'TD1.' + await C.sealText(key, meta));
  Object.assign(it, meta);
  $('#v-name').textContent = `${it.n} · ${fmt(it.s)}`;
  render();
});
const cleanPath = p => clip(p.split('/').map(s => s.trim()).filter(Boolean).join('/'), 150);
$('#mkdir').onclick = guard(async () => {
  const name = prompt('Nama folder baru');
  if (!name?.trim()) return;
  const path = cleanPath(cwd + '/' + name);
  const id = await tg.sendText('TD1.' + await C.sealText(key, { k: 'dir', n: path }));
  dirs.push({ id, path });
  render();
});
$('#back').onclick = () => { cwd = parent(cwd); render(); };
$('#search').oninput = render;
let busy = false;
$('#file').onchange = guard(async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (busy) return alert('Tunggu unggahan sebelumnya selesai.');
  busy = true;
  try { await upload(files); } finally { busy = false; }
});
$('#reload').onclick = guard(async () => { await load(); });
$('#logout').onclick = guard(async () => {
  if (!confirm('Keluar dari akun Telegram di perangkat ini?')) return;
  await tg.logout();
  localStorage.clear();
  location.reload();
});

async function start(id, hash) {
  try { await connect(id, hash); }
  catch (e) {
    console.error(e);
    screen('setup');
    $('#s-error').textContent = errText(e);
  }
}
$('#setup').onsubmit = e => {
  e.preventDefault();
  const id = Number($('#api-id').value), hash = $('#api-hash').value.trim();
  if (!id || !hash) return;
  // Muat ulang setelah gagal agar client Telegram lama tidak tertinggal
  const retry = !!$('#s-error').textContent;
  localStorage.setItem('td_api', JSON.stringify([id, hash]));
  retry ? location.reload() : start(id, hash);
};
const saved = JSON.parse(localStorage.getItem('td_api') || 'null');
if (saved) { $('#api-id').value = saved[0]; $('#api-hash').value = saved[1]; start(...saved); }
else screen('setup');

navigator.serviceWorker?.register('sw.js');
