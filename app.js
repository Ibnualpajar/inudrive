import * as C from './crypto.js';
import * as tg from './tg.js';
import * as cache from './cache.js';
import * as ai from './ai.js';
import * as slides from './slideshow.js';

const $ = s => document.querySelector(s);
const MAX_SIZE = 2000 * 1024 * 1024;
let key, items = [], dirs = [], cwd = '', thumbUrls = new Map(), current = null;
let driveId, stopRequested = false, smart = null;
const vectors = new Map();
let profile = '', tab = 'photos', selecting = false, shown = [];
const selected = new Set();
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
  await enter();
}

// Profil "Admin" hanya mengelola user dan tidak pernah menampilkan file
const ADMIN = 'Admin';

async function fetchLocks() {
  const drives = await tg.listDrives();
  const admin = drives.find(d => d.name === ADMIN);
  const locks = admin ? await readLocks(drives) : [];
  if (locks.some(l => l.drive.name === ADMIN)) await cache.set('locks', locks);
  return { admin, locks };
}

async function enter() {
  $('#loading p').textContent = 'Memuat…';
  screen('loading');
  let locks = await cache.get('locks'), fresh = false;
  if (!locks) {
    const got = await fetchLocks();
    if (!got.locks.some(l => l.drive.name === ADMIN)) return setupAdmin(got.admin);
    locks = got.locks; fresh = true;
  }
  let hint = '', found;
  while (!found) {
    const pass = await ask('Masukkan kata sandi', { type: 'password', hint, auto: 'current-password' });
    $('#loading p').textContent = 'Memeriksa kata sandi…';
    found = await match(locks, pass);
    // tidak cocok dengan cache: mungkin ada user baru
    if (!found && !fresh) {
      const got = await fetchLocks();
      if (!got.locks.some(l => l.drive.name === ADMIN)) return setupAdmin(got.admin);
      locks = got.locks; fresh = true;
      found = await match(locks, pass);
    }
    hint = 'Kata sandi salah.';
  }
  key = found.key;
  profile = found.drive.name;
  driveId = found.drive.id;
  tg.openDrive(driveId);
  if (profile === ADMIN) return adminPanel();
  $('#loading p').textContent = `Membuka ${profile}…`;
  if (await load()) {
    await scan();
    autoBackup();
  }
}

async function readLocks(drives) {
  const locks = [];
  for (const drive of drives) {
    const text = await tg.keyMessage(drive.id);
    if (!text) continue;
    const [, salt, check] = text.split('.');
    locks.push({ drive, salt: C.unb64(salt), check });
  }
  return locks;
}
// Cari profil yang cocok dengan kata sandi (tiap profil punya salt sendiri)
async function match(locks, pass) {
  for (const l of locks) {
    const k = await C.deriveKey(pass, l.salt);
    try { await C.openText(k, l.check); return { drive: l.drive, key: k }; } catch {}
  }
  return null;
}

// Kata sandi harus unik karena dipakai untuk menentukan user
async function newPassword(name, locks) {
  let hint = 'Minimal 10 karakter. Kalau lupa, file TIDAK bisa dipulihkan.';
  for (;;) {
    const pass = await ask(`Buat kata sandi: ${name}`, { type: 'password', hint, auto: 'new-password' });
    if (pass.length < 10) { hint = 'Terlalu pendek, minimal 10 karakter.'; continue; }
    if (await ask('Ulangi kata sandi', { type: 'password', auto: 'new-password' }) !== pass) { hint = 'Tidak sama, ulangi dari awal.'; continue; }
    $('#loading p').textContent = 'Menyimpan…';
    if (await match(locks, pass)) { hint = 'Pakai kata sandi lain.'; continue; }
    return pass;
  }
}
async function writeKey(driveId, pass) {
  const salt = C.rand(16);
  const k = await C.deriveKey(pass, salt);
  tg.openDrive(driveId);
  await tg.sendText(`TDKEY1.${C.b64(salt)}.${await C.sealText(k, { ok: 1 })}`);
  return k;
}
async function setupAdmin(admin) {
  const locks = await readLocks((await tg.listDrives()).filter(d => d.name !== ADMIN));
  const pass = await newPassword(ADMIN, locks);
  admin ??= { id: await tg.createDrive(ADMIN), name: ADMIN };
  await writeKey(admin.id, pass);
  await adminPanel();
}

const fa = name => Object.assign(document.createElement('i'), { className: `fa fa-${name}`, ariaHidden: 'true' });
function userButton(text, onclick, icon) {
  const b = document.createElement('button');
  b.textContent = text;
  if (icon) b.prepend(fa(icon), ' ');
  b.onclick = onclick;
  return b;
}

async function adminPanel() {
  await cache.del('locks'); // daftar user bisa berubah
  screen('loading');
  $('#loading p').textContent = 'Memuat daftar user…';
  const drives = await tg.listDrives();
  const users = drives.filter(d => d.name !== ADMIN);
  const rows = [];
  for (const u of users) {
    tg.openDrive(u.id);
    const msgs = await tg.list();
    const files = msgs.filter(m => m.isFile);
    const active = msgs.some(m => m.text.startsWith('TDKEY1.'));
    const row = document.createElement('div');
    row.className = 'user';
    const name = document.createElement('b'), info = document.createElement('small');
    name.append(fa('circle-user'), ` ${u.name}`);
    info.textContent = `${files.length} file · ${fmt(files.reduce((n, f) => n + f.size, 0))} · ${active ? 'aktif' : 'belum punya kata sandi'}`;
    row.append(name, info,
      userButton('Ganti nama', guard(async () => {
        const n = askName(users, u.name);
        if (!n) return;
        screen('loading');
        await tg.renameDrive(u.id, n);
        await adminPanel();
      }), 'pen'),
      userButton('Hapus', guard(async () => {
        const typed = prompt(`SEMUA file "${u.name}" akan hilang permanen.\nKetik nama user untuk menghapus:`);
        if (typed !== u.name) return;
        screen('loading');
        await tg.deleteDrive(u.id);
        await adminPanel();
      }), 'trash-can'));
    if (!active) row.append(userButton('Buat sandi', guard(async () => {
      const pass = await newPassword(u.name, await readLocks(drives));
      await writeKey(u.id, pass);
      await adminPanel();
    })));
    rows.push(row);
  }
  $('#users').replaceChildren(...rows);
  $('#add-user').onclick = guard(async () => {
    const n = askName(users);
    if (!n) return;
    screen('loading');
    const pass = await newPassword(n, await readLocks(await tg.listDrives()));
    screen('loading');
    await writeKey(await tg.createDrive(n), pass);
    await adminPanel();
  });
  screen('admin');
}
function askName(users, old = '') {
  const n = prompt('Nama user', old)?.trim().slice(0, 30);
  if (!n || n === old) return;
  if (n.toLowerCase() === ADMIN.toLowerCase() || users.some(u => u.name.toLowerCase() === n.toLowerCase())) return alert('Nama itu sudah dipakai.');
  return n;
}

async function apply(msgs) {
  const files = [], folders = [];
  for (const m of msgs) {
    if (!m.text.startsWith('TD1.')) continue;
    try {
      const meta = await C.openText(key, m.text.slice(4));
      if (meta.k === 'dir') folders.push({ id: m.id, path: meta.n });
      else if (m.isFile) files.push({ id: m.id, ...meta });
    } catch { /* bukan milik kata sandi ini */ }
  }
  items = files; dirs = folders;
  screen('drive');
  render();
}

// Mengembalikan true kalau daftar sudah sama dengan Telegram
async function load() {
  const name = `list:${driveId}`;
  $('#report').hidden = true;
  const cached = await cache.get(name);
  busy = true;
  try {
    if (cached) { await apply(cached); status('Menyinkronkan…'); }
    else screen('loading');
    const msgs = await tg.list();
    await cache.set(name, msgs);
    await apply(msgs);
    status();
    return true;
  } catch (e) {
    if (!cached) { await cache.del('locks'); throw e; }
    console.error(e);
    status(`Gagal sinkron, menampilkan data tersimpan. ${errText(e)}`);
    return false;
  } finally { busy = false; }
}

const fmt = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
const parent = p => p.split('/').slice(0, -1).join('/');

const taken = i => i.c || i.d;
const icon = m => m.startsWith('video/') ? 'film' : m.startsWith('audio/') ? 'music' : m.startsWith('image/') ? 'image' : 'file-lines';
function dayLabel(ts) {
  const d = new Date(ts), now = new Date();
  const diff = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
  if (diff === 0) return 'Hari ini';
  if (diff === 1) return 'Kemarin';
  return d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}
const folderPaths = () => {
  const all = new Set();
  for (const p of [...dirs.map(d => d.path), ...items.filter(i => !i.x).map(i => i.f)]) {
    const parts = p ? p.split('/') : [];
    parts.forEach((_, i) => all.add(parts.slice(0, i + 1).join('/')));
  }
  return [...all].sort();
};
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function render() {
  const q = $('#search').value.trim().toLowerCase();
  const inAlbum = tab === 'albums' && !!cwd;
  const inSub = ['fav', 'trash', 'recent'].includes(tab);
  const home = tab === 'albums' && !cwd && !smart && !q;
  const aiHome = tab === 'ai' && !smart && !q;
  $('#back').hidden = !(inAlbum || smart || inSub) || selecting;
  $('#where').textContent = selecting ? `${selected.size} dipilih` : smart ? smart.label : inAlbum ? cwd.split('/').pop()
    : { photos: 'Perpustakaan', albums: 'Koleksi', fav: 'Favorit', trash: 'Sampah', recent: 'Baru Disimpan', ai: 'Album AI' }[tab];
  $('#top-actions').hidden = selecting;
  $('#sel-cancel').hidden = !selecting;
  $('#sel-all').hidden = !selecting;
  $('#tabs').hidden = selecting;
  $('#mkdir').hidden = tab !== 'albums' || !!smart;
  $('#add').hidden = tab !== 'photos';
  $('#select').hidden = home || aiHome;
  $('#rmalbum').hidden = !(inAlbum && !smart && !q);
  $('#selbar').hidden = !selecting;
  $('#selbar').dataset.mode = tab === 'trash' ? 'trash' : 'normal';
  for (const b of $('#selbar').querySelectorAll('button')) b.disabled = !selected.size;
  for (const b of $('#tabs').querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === (tab === 'photos' || tab === 'ai' ? tab : 'albums'));

  const grid = $('#grid');
  grid.replaceChildren();
  observer.disconnect();

  const albums = tab === 'albums' && !q && !smart && cwd ? folderPaths().filter(p => parent(p) === cwd) : [];
  if (!selecting) for (const p of albums) {
    const card = el('button', 'album');
    const inside = items.filter(i => !i.x && (i.f === p || i.f.startsWith(p + '/'))).sort((a, b) => taken(b) - taken(a));
    const cover = el('div', 'cover tile');
    cover.append(el('span', 'fa fa-folder'));
    cover.item = inside.find(i => i.t);
    if (cover.item) thumbUrls.has(cover.item.id) ? paint(cover, thumbUrls.get(cover.item.id)) : observer.observe(cover);
    card.append(cover, el('b', '', p.split('/').pop()), el('small', '', `${inside.length} item`));
    card.onclick = () => { cwd = p; render(); };
    grid.append(card);
  }

  shown = items.filter(i => tab === 'trash' ? i.x : !i.x)
    .filter(i => tab !== 'fav' || i.v)
    .filter(i => q ? i.n.toLowerCase().includes(q) || i.f.toLowerCase().includes(q) : tab !== 'albums' || (cwd && i.f === cwd))
    .sort((a, b) => taken(b) - taken(a));
  if (smart) shown = smart.ids.map(id => items.find(i => i.id === id && !i.x)).filter(Boolean);
  if (aiHome) shown = [];
  if (tab === 'recent' && !smart) shown.sort((a, b) => b.d - a.d).splice(100);

  let day = '', group = [];
  for (const it of shown) {
    const label = dayLabel(taken(it));
    if (!smart && tab !== 'recent' && label !== day) {
      day = label;
      const members = group = [];
      const head = el('button', 'day', label);
      head.onclick = () => {
        const all = members.every(i => selected.has(i.id));
        members.forEach(i => all ? selected.delete(i.id) : selected.add(i.id));
        selecting = true; render();
      };
      head.dataset.check = selecting ? '○' : '';
      head.members = members;
      grid.append(head);
    }
    group.push(it);
    const t = tile(icon(it.m), it.n);
    t.item = it;
    if (selected.has(it.id)) t.classList.add('sel');
    if (it.v) t.classList.add('fav');
    if (it.m.startsWith('video/')) t.classList.add('video');
    pressable(t, it);
    if (it.t) thumbUrls.has(it.id) ? paint(t, thumbUrls.get(it.id)) : observer.observe(t);
    grid.append(t);
  }
  for (const h of grid.querySelectorAll('.day'))
    if (selecting && h.members.every(i => selected.has(i.id))) h.dataset.check = '✓';
  grid.classList.toggle('selecting', selecting);
  grid.classList.toggle('collections', home || aiHome);
  if (home) collections(grid);
  if (aiHome) aiAlbums(grid);
  const allPicked = shown.length > 0 && shown.every(i => selected.has(i.id));
  $('#sel-all').textContent = allPicked ? 'Batal semua' : 'Pilih semua';
  $('#sel-all').disabled = !shown.length;
  backupInfo();
  backupOptions();
  $('#slideshow').style.visibility = tab === 'trash' || home || aiHome ? 'hidden' : '';
  stagger(grid);
  $('#empty').hidden = home || aiHome || shown.length + albums.length > 0;
  $('#empty').textContent = tab === 'trash' ? 'Sampah kosong.' : tab === 'fav' ? 'Belum ada favorit.' : 'Belum ada file.';
}
function card(label, ic, cover, onclick) {
  const c = el('button', 'card');
  c.append(el('span', `fa fa-${ic}`), el('b', '', label));
  c.item = cover;
  c.onclick = () => { onclick(); scrollTo(0, 0); };
  if (cover?.t) thumbUrls.has(cover.id) ? paint(c, thumbUrls.get(cover.id)) : observer.observe(c);
  return c;
}
function collections(grid) {
  const live = items.filter(i => !i.x).sort((a, b) => taken(b) - taken(a));
  const go = next => () => { tab = next; render(); };
  const section = (title, cards) => {
    if (!cards.length) return;
    const row = el('div', 'row');
    row.append(...cards);
    grid.append(el('h2', '', title), row);
  };
  const months = new Map();
  for (const i of live.filter(i => i.t)) {
    const m = new Date(taken(i)).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    if (!months.has(m)) months.set(m, []);
    months.get(m).push(i);
  }
  section('Memori', [...months].slice(0, 12).map(([m, list]) =>
    card(m, 'images', list[0], () => { smart = { label: m, ids: list.map(i => i.id) }; render(); })));
  section('Dipin', [
    card('Favorit', 'heart', live.find(i => i.v && i.t), go('fav')),
    card('Baru Disimpan', 'clock', [...live].sort((a, b) => b.d - a.d).find(i => i.t), go('recent')),
    card('Sampah', 'trash-can', null, go('trash'))
  ]);
  section('Album', folderPaths().filter(p => !parent(p)).map(p =>
    card(p, 'folder', live.find(i => i.t && (i.f === p || i.f.startsWith(p + '/'))), () => { cwd = p; render(); })));
}
function tile(ic, name) {
  const t = el('button', 'tile');
  t.append(el('span', `fa fa-${ic}`), el('small', '', name));
  return t;
}
function toggle(it) {
  selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
  selecting = true; render();
}
function stopSelect() { selecting = false; selected.clear(); render(); }
// Tekan lama untuk mulai memilih
let longAt = 0;
function pressable(t, it) {
  let timer, x, y;
  t.onpointerdown = e => {
    x = e.clientX; y = e.clientY;
    timer = setTimeout(() => { longAt = Date.now(); toggle(it); }, 450);
  };
  t.onpointermove = e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 8) clearTimeout(timer); };
  t.onpointerup = t.onpointercancel = () => clearTimeout(timer);
  t.oncontextmenu = e => e.preventDefault();
  t.onclick = () => { if (Date.now() - longAt < 800 && selecting) return; selecting ? toggle(it) : view(it); };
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

async function thumbBytes(it) {
  const name = `thumb:${driveId}:${it.id}`;
  let buf = await cache.get(name);
  if (!buf) {
    buf = new Uint8Array(it.t);
    let have = 0, limit = 4096;
    while (limit < it.t) limit *= 2;
    for await (const d of tg.download(it.id, limit)) {
      const take = Math.min(d.length, it.t - have);
      buf.set(d.subarray(0, take), have);
      have += take;
      if (have >= it.t) break;
    }
    if (have < it.t) throw new Error('Thumbnail tidak lengkap');
    await cache.set(name, buf);
  }
  return C.openBlock(key, C.unb64(it.p), 0, buf);
}
async function loadThumb(el) {
  const it = el.item;
  if (!el.isConnected) return;
  const url = URL.createObjectURL(new Blob([await thumbBytes(it)], { type: 'image/jpeg' }));
  thumbUrls.set(it.id, url);
  if (el.isConnected) paint(el, url);
}

// ---- Slideshow ----
let wakeLock;
function startSlideshow() {
  const chosen = selecting && selected.size ? shown.filter(i => selected.has(i.id)) : shown;
  const list = chosen.filter(i => i.m.startsWith('image/'));
  if (!list.length) return alert('Tidak ada foto untuk diputar di sini.');
  slides.open(list, {
    full: (it, alive) => fetchFile(it, undefined, alive),
    thumb: async it => it.t ? new Blob([await thumbBytes(it)], { type: 'image/jpeg' }) : fetchFile(it)
  }, async on => {
    // layar tetap menyala selama slideshow
    try {
      if (native) await call('awake', { on });
      else if (on) wakeLock = await navigator.wakeLock?.request('screen');
      else await wakeLock?.release();
    } catch {}
  });
}

// ---- Pencarian pintar (CLIP di perangkat) ----
async function buildIndex() {
  const todo = items.filter(i => i.t && !i.x && !vectors.has(i.id));
  let failed = 0;
  for (const [n, it] of todo.entries()) {
    if (stopRequested) break;
    status(`Menganalisis foto ${n + 1}/${todo.length}`);
    const name = `vec:${driveId}:${it.id}`;
    try {
      const saved = await cache.get(name);
      if (saved) { vectors.set(it.id, Float32Array.from(await C.openText(key, saved))); continue; }
      const v = await ai.image(await thumbBytes(it));
      vectors.set(it.id, v);
      await cache.set(name, await C.sealText(key, Array.from(v, x => +x.toFixed(5))));
    } catch (e) {
      console.error(e);
      if (++failed >= 3) throw e; // model tidak bisa dimuat
    }
  }
}
function smartSearch(label, spec) {
  exclusive(async () => {
    stopRequested = false;
    $('#stop').hidden = false;
    try {
      status('Menyiapkan AI…');
      ai.start(p => status(`Mengunduh model AI (${p.file.split('/').pop()}) ${p.progress}%`));
      await buildIndex();
      status('Mencari…');
      const ids = ai.rank(vectors, await ai.texts(spec.prompts), spec.min);
      smart = { label, ids };
      tab = 'photos';
      render();
      scrollTo(0, 0);
    } finally { ai.stop(); $('#stop').hidden = true; stopRequested = false; }
  })();
}
// ---- Album AI: dikelompokkan otomatis dari vektor foto ----
let promptVecs = null, aiAttempt = -1;
const allPrompts = () => [...new Set(ai.groups.flatMap(g => g.labels.flatMap(l => ai.category(l).prompts)))];
const unindexed = () => items.filter(i => i.t && !i.x && !vectors.has(i.id));
async function readIndex() {
  for (const it of unindexed()) {
    try {
      const saved = await cache.get(`vec:${driveId}:${it.id}`);
      if (saved) vectors.set(it.id, Float32Array.from(await C.openText(key, saved)));
    } catch (e) { console.warn(e); }
  }
  const p = await cache.get('aiprompts');
  if (p && p.list.join('|') === allPrompts().join('|')) promptVecs = new Map(p.list.map((t, i) => [t, Float32Array.from(p.vecs[i])]));
}
function analyze() {
  exclusive(async () => {
  stopRequested = false;
  $('#stop').hidden = false;
  try {
    status('Menyiapkan AI…');
    ai.start(p => status(`Mengunduh model AI (${p.file.split('/').pop()}) ${p.progress}%`));
    await buildIndex();
    if (!promptVecs && !stopRequested) {
      status('Menyusun album…');
      const list = allPrompts(), vecs = await ai.texts(list);
      promptVecs = new Map(list.map((t, i) => [t, vecs[i]]));
      await cache.set('aiprompts', { list, vecs: vecs.map(v => Array.from(v)) });
    }
    localStorage.setItem(`td_ai_${profile}`, '1');
  } finally { ai.stop(); $('#stop').hidden = true; stopRequested = false; render(); }
})();
}
async function openAi() {
  await readIndex();
  if (tab !== 'ai') return;
  render();
  // Setelah pernah dipakai, foto baru dianalisis sendiri
  const todo = unindexed().length;
  if (localStorage.getItem(`td_ai_${profile}`) && !busy && todo !== aiAttempt && (todo || !promptVecs)) {
    aiAttempt = todo;
    analyze();
  }
}
function aiAlbums(grid) {
  const live = new Map(items.filter(i => !i.x && i.t).map(i => [i.id, i]));
  const known = [...vectors].filter(([id]) => live.has(id));
  let found = 0;
  if (promptVecs) for (const g of ai.groups) {
    const cards = [];
    for (const label of g.labels) {
      const spec = ai.category(label);
      const ids = ai.rank(known, spec.prompts.map(p => promptVecs.get(p)), spec.min);
      if (!ids.length) continue;
      const c = card(label, 'wand-magic-sparkles', live.get(ids[0]), () => { smart = { label, ids }; render(); });
      c.append(el('small', '', String(ids.length)));
      cards.push(c);
    }
    if (!cards.length) continue;
    found += cards.length;
    const row = el('div', 'row');
    row.append(...cards);
    grid.append(el('h2', '', g.title), row);
  }
  const todo = unindexed().length;
  if (todo || !promptVecs) {
    const box = el('div', 'panel');
    box.append(el('p', '', live.size
      ? `${todo} foto belum dianalisis. Analisis berjalan di HP; pertama kali mengunduh model AI sekitar 150 MB, sebaiknya pakai Wi-Fi.`
      : 'Belum ada foto untuk dianalisis.'));
    if (live.size) box.append(userButton('Analisis foto', () => analyze(), 'wand-magic-sparkles'));
    grid.append(box);
  } else if (!found) grid.append(el('p', 'panel', 'Belum ada foto yang cocok dengan kategori mana pun.'));
}

// ---- Hapus album ----
async function removeAlbum(path, withItems) {
  const inside = p => p === path || p.startsWith(path + '/');
  const list = items.filter(i => inside(i.f));
  await update(list, it => withItems ? { x: it.x || Date.now() } : { f: '' });
  const marks = dirs.filter(d => inside(d.path));
  if (marks.length) await tg.remove(marks.map(d => d.id));
  dirs = dirs.filter(d => !marks.includes(d));
  cwd = parent(path);
  render();
}
$('#rmalbum').onclick = () => {
  $('#sh-title').textContent = `Hapus album "${cwd.split('/').pop()}"? Sub-album ikut terhapus.`;
  $('#sheet').hidden = false;
};
const closeSheet = () => { $('#sheet').hidden = true; };
$('#sh-cancel').onclick = closeSheet;
$('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
for (const [id, withItems] of [['#sh-album', false], ['#sh-all', true]]) {
  $(id).onclick = () => { closeSheet(); exclusive(removeAlbum)(cwd, withItems); };
}

// iOS baru menampilkan efek :active kalau ada pendengar sentuhan
document.addEventListener('touchstart', () => {}, { passive: true });
let lastView = '';
function stagger(grid) {
  const view = [tab, cwd, smart?.label].join('|');
  const nodes = grid.querySelectorAll('.tile:not(.cover), .card, .album, .day, h2, .panel');
  const fresh = view !== lastView && nodes.length > 0;
  grid.classList.toggle('enter', fresh);
  if (!fresh) return;
  lastView = view;
  nodes.forEach((n, i) => n.style.setProperty('--i', Math.min(i, 18)));
}

// ---- Penyimpanan di HP ----
const STORES = [
  ['Thumbnail', () => cache.size('thumb:'), async () => { await cache.remove('thumb:'); thumbUrls.forEach(URL.revokeObjectURL); thumbUrls.clear(); }],
  ['Daftar file', async () => await cache.size('list:') + await cache.size('locks'), async () => { await cache.remove('list:'); await cache.del('locks'); }],
  ['Indeks AI', () => cache.size('vec:'), async () => { await cache.remove('vec:'); vectors.clear(); }],
  ['Model AI', () => cache.storageSize(n => n.startsWith('transformers')), () => cache.storageRemove(n => n.startsWith('transformers'))],
  ['Berkas aplikasi', () => cache.storageSize(n => n.startsWith('teledrive')), () => cache.storageRemove(n => n.startsWith('teledrive'))]
];
async function showStorage() {
  $('#settings').hidden = false;
  $('#storage-total').textContent = 'Menghitung…';
  $('#stores').replaceChildren();
  let total = 0;
  const rows = [];
  for (const [name, measure, clear] of STORES) {
    const bytes = await measure();
    total += bytes;
    const row = document.createElement('div'), label = document.createElement('span');
    label.textContent = `${name}: ${fmt(bytes)}`;
    const b = userButton('Hapus', exclusive(async () => { await clear(); render(); await showStorage(); }));
    b.disabled = !bytes;
    row.append(label, b);
    rows.push(row);
  }
  $('#stores').replaceChildren(...rows);
  $('#storage-total').textContent = `Total cache: ${fmt(total)}`;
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
  const folder = tab === 'albums' ? cwd : '', failed = [];
  $('#report').hidden = true;

  // Pisahkan yang baru dari yang sudah dibackup (termasuk yang ada di Sampah)
  const hashes = new Set(items.map(i => i.h).filter(Boolean));
  const legacy = new Set(items.filter(i => !i.h).map(i => `${i.n}|${i.s}`));
  const fresh = [];
  let skipped = 0;
  for (const [i, src] of files.entries()) {
    status(`Memeriksa ${i + 1}/${files.length}`);
    // foto galeri diperiksa saat gilirannya diunggah, supaya tidak menumpuk di memori
    if (src.load) { fresh.push({ src }); continue; }
    try {
      const h = await C.fingerprint(src);
      if (hashes.has(h) || legacy.has(`${clip(src.name, 200)}|${src.size}`)) { skipped++; continue; }
      hashes.add(h);
      fresh.push({ src, file: src, h });
    } catch (e) { failed.push({ file: src, why: errText(e) }); }
  }

  let done = 0;
  for (const [i, entry] of fresh.entries()) {
    let { src, file, h } = entry;
    if (stopRequested) break;
    if (src.load && !await networkOk()) { failed.push({ file: src, why: 'menunggu Wi-Fi' }); break; }
    let label = `${i + 1}/${fresh.length}`;
    try {
      if (src.load) {
        status(`Membaca galeri ${label}`);
        file = await src.load();
        h = await C.fingerprint(file);
        remember(src.asset, h);
        if (hashes.has(h) || legacy.has(`${clip(file.name, 200)}|${file.size}`)) { skipped++; continue; }
      }
      label += ` (baru) ${file.name}`;
      if (!file.size) throw new Error('file kosong');
      if (file.size > MAX_SIZE) throw new Error('lebih dari 2000 MB');
      status(`Mengenkripsi ${label}`);
      const prefix = C.rand(8);
      const thumb = await makeThumb(file);
      const sealed = thumb ? await C.sealBlock(key, prefix, 0, thumb) : new Uint8Array(0);
      const meta = { n: clip(file.name, 200), m: clip(file.type || 'application/octet-stream', 80), s: file.size, f: folder, t: sealed.length, p: C.b64(prefix), d: Date.now(), c: file.lastModified, h, a: src.asset };
      const size = C.sealedSize(file.size, sealed.length);
      const id = await tg.sendFile(C.encryptStream(key, prefix, file, sealed), size, 'TD1.' + await C.sealText(key, meta),
        sent => status(`Mengunggah ${label} · ${Math.round(sent / size * 100)}%`));
      items.push({ id, ...meta });
      if (sealed.length) cache.set(`thumb:${driveId}:${id}`, sealed);
      done++;
      hashes.add(h);
      if (thumb) thumbUrls.set(id, URL.createObjectURL(new Blob([thumb], { type: 'image/jpeg' })));
      render();
    } catch (e) { console.error(e); failed.push({ file: src, why: errText(e) }); }
  }
  status();
  lock?.release();
  report(done, skipped, failed);
}

function report(done, skipped, failed) {
  const box = $('#report');
  const text = document.createElement('p');
  text.append(fa(failed.length ? 'triangle-exclamation' : 'circle-check'), ` ${done} baru dibackup · ${skipped} sudah ada` + (failed.length ? ` · ${failed.length} gagal (${failed[0].why})` : ''));
  const nodes = [text];
  if (failed.length) nodes.push(userButton('Coba lagi', () => exclusive(upload)(failed.map(f => f.file))));
  nodes.push(userButton('Tutup', () => { box.hidden = true; }));
  box.replaceChildren(...nodes);
  box.hidden = false;
  render();
}
// ---- Hanya di app native: tahu foto galeri mana yang belum dibackup ----
const native = window.webkit?.messageHandlers?.photos;
const call = (action, data = {}) => native.postMessage({ action, ...data });
const seenKey = () => `td_seen_${profile}`;
const seen = () => JSON.parse(localStorage.getItem(seenKey()) || '{}');
function remember(asset, h) {
  localStorage.setItem(seenKey(), JSON.stringify({ ...seen(), [asset]: h }));
}
let gallery = null, scanError = '';
async function scan() {
  if (!native) return;
  gallery = null; scanError = '';
  try { gallery = await call('list'); } catch (e) { scanError = errText(e); }
  render();
}
function pending() {
  const ids = new Set(items.map(i => i.a).filter(Boolean));
  const hashes = new Set(items.map(i => i.h));
  const known = seen();
  return gallery.filter(g => !ids.has(g.id) && !hashes.has(known[g.id]));
}
async function loadAsset(id) {
  const info = await call('open', { id });
  try {
    if (info.size > 500 * 1048576) throw new Error(`${info.name}: lebih dari 500 MB`);
    const parts = [], step = 2 * 1048576;
    for (let offset = 0; offset < info.size; offset += step) {
      const bin = atob(await call('read', { id, offset, length: step }));
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      parts.push(new Blob([u]));
    }
    return new File(parts, info.name, { type: info.type, lastModified: info.date });
  } finally { await call('close', { id }); }
}
const option = name => localStorage.getItem(`td_${name}_${profile}`) === '1';
async function networkOk() {
  if (!native || !option('wifi')) return true;
  try { return await call('wifi'); } catch { return false; }
}
async function autoBackup() {
  if (!native || !option('auto') || !gallery || !pending().length) return;
  if (await networkOk()) return backupGallery();
  status('Backup otomatis menunggu Wi-Fi (kalau Wi-Fi aktif, pasang IPA versi terbaru).');
}
// Kembali ke app: cek galeri lagi dan lanjutkan backup otomatis
let resuming = false;
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || resuming || busy) return;
  if (!native || !key || $('#drive').hidden || !option('auto')) return;
  resuming = true;
  try { await scan(); await autoBackup(); }
  finally { resuming = false; }
});
function backupOptions() {
  const box = $('#backup-options');
  box.hidden = !native;
  for (const input of box.querySelectorAll('input')) input.checked = option(input.dataset.option);
}

function backupGallery() {
  exclusive(async () => {
  const list = pending().map(g => ({ asset: g.id, name: 'foto galeri', load: () => loadAsset(g.id) }));
  if (!await networkOk()) return alert('Opsi "Hanya Wi-Fi" aktif. Sambungkan Wi-Fi dulu.');
  stopRequested = false;
  $('#stop').hidden = false;
  await call('awake', { on: true });
  try { await upload(list); }
  finally { $('#stop').hidden = true; stopRequested = false; await call('awake', { on: false }); }
  })();
}

// Info backup terakhir, diingatkan setelah 7 hari
function backupInfo() {
  const info = $('#backup-info');
  info.hidden = tab !== 'photos' || selecting;
  if (native) {
    if (scanError) return info.replaceChildren(scanError);
    if (!gallery) return info.replaceChildren('Memindai galeri…');
    const n = pending().length;
    if (!n) return info.replaceChildren(fa('circle-check'), ' Semua foto di galeri sudah dibackup');
    return info.replaceChildren(fa('cloud-arrow-up'), ` ${n} belum dibackup `, userButton('Backup sekarang', backupGallery));
  }
  if (!items.length) return void (info.replaceChildren(fa('cloud'), ' Belum ada backup.'));
  const last = items.reduce((m, i) => Math.max(m, i.d), 0);
  const late = Date.now() - last > 7 * 86400000;
  info.replaceChildren(fa(late ? 'clock' : 'cloud'), ` ${late ? 'Waktunya backup · ' : ''}Backup terakhir: ${dayLabel(last)} · ${items.length} file tersimpan`);
}

async function fetchFile(it, onProgress, alive = () => true) {
  const source = (async function* () {
    for await (const d of tg.download(it.id)) { if (!alive()) throw new Error('batal'); yield d; }
  })();
  return C.decryptToBlob(key, C.unb64(it.p), source, { size: it.s, thumbLen: it.t, mime: it.m }, onProgress);
}

async function view(it) {
  const body = $('#v-body');
  if (current?.url) URL.revokeObjectURL(current.url);
  const token = current = { it };
  header(it);
  $('#v-save').disabled = true;
  body.textContent = 'Mengunduh…';
  $('#viewer').hidden = false;
  try {
    const blob = await fetchFile(it,
      (a, b) => { if (current === token) body.textContent = `Mengunduh & dekripsi… ${Math.round(a / b * 100)}%`; },
      () => current === token);
    if (current !== token) return;
    token.blob = blob;
    token.url = URL.createObjectURL(blob);
    const kind = it.m.split('/')[0];
    let node;
    if (kind === 'image' || kind === 'video' || kind === 'audio') {
      node = document.createElement(kind === 'image' ? 'img' : kind);
      if (kind !== 'image') { node.controls = true; node.playsInline = true; }
      node.src = token.url;
    } else if (kind === 'text' && it.s < 1048576) node = el('pre', '', await blob.text());
    else node = el('p', '', 'Tekan Simpan untuk membuka atau membagikan file ini.');
    body.replaceChildren(node);
    $('#v-save').disabled = false;
  } catch (e) { if (current === token) body.textContent = 'Gagal: ' + errText(e); }
}
function header(it) {
  $('#v-name').textContent = `${it.n} · ${dayLabel(taken(it))} · ${fmt(it.s)}`;
  $('#v-fav').classList.toggle('on', !!it.v);
  $('#viewer').dataset.mode = it.x ? 'trash' : 'normal';
}
function closeViewer() {
  if (current?.url) URL.revokeObjectURL(current.url);
  current = null;
  $('#viewer').hidden = true;
  $('#v-body').replaceChildren();
}
// Geser kiri/kanan untuk pindah foto
let sx = 0, sy = 0;
$('#v-body').addEventListener('touchstart', e => { sx = e.touches.length === 1 ? e.touches[0].clientX : NaN; sy = e.touches[0].clientY; }, { passive: true });
$('#v-body').addEventListener('touchend', e => {
  const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
  if (!current || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || (window.visualViewport?.scale ?? 1) > 1.05) return;
  const next = shown[shown.indexOf(current.it) + (dx < 0 ? 1 : -1)];
  if (next) view(next);
});

const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); status(); alert(errText(e)); } };
let busy = false;
// Cegah dua operasi berjalan bersamaan
const exclusive = fn => guard(async (...a) => {
  if (busy) return alert('Tunggu proses sebelumnya selesai.');
  busy = true;
  try { await fn(...a); } finally { busy = false; status(); }
});

async function update(list, changes) {
  for (const [i, it] of list.entries()) {
    status(`Menyimpan ${i + 1}/${list.length}`);
    const meta = { ...it, ...(typeof changes === 'function' ? changes(it) : changes) };
    delete meta.id;
    await tg.editCaption(it.id, 'TD1.' + await C.sealText(key, meta));
    Object.assign(it, meta);
    render();
  }
}
async function destroy(list) {
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    status(`Menghapus ${i + part.length}/${list.length}`);
    await tg.remove(part.map(x => x.id));
    part.forEach(x => { cache.del(`thumb:${driveId}:${x.id}`); cache.del(`vec:${driveId}:${x.id}`); vectors.delete(x.id); });
    items = items.filter(x => !part.includes(x));
    render();
  }
}
const trash = list => update(list, { x: Date.now() });
const restore = list => update(list, { x: 0 });
const favorite = list => { const v = list.every(i => i.v) ? 0 : 1; return update(list, { v }); };
const move = list => {
  const known = folderPaths().join(', ');
  const f = prompt(`Pindah ke album (kosongkan untuk tanpa album)${known ? '\nYang ada: ' + known : ''}`, list[0].f);
  if (f === null) return;
  return update(list, { f: cleanPath(f) });
};

// iOS hanya mengizinkan Share dari ketukan langsung, jadi: siapkan dulu, lalu ketuk Simpan
async function save(files) {
  if (navigator.canShare?.({ files })) {
    try { return await navigator.share({ files }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) {
    const url = URL.createObjectURL(f);
    Object.assign(document.createElement('a'), { href: url, download: f.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
async function prepare(list) {
  if (list.reduce((n, i) => n + i.s, 0) > 300 * 1048576) return alert('Maksimal 300 MB sekali simpan. Kurangi pilihan.');
  const files = [];
  for (const [i, it] of list.entries()) {
    const blob = await fetchFile(it, (a, b) => status(`Menyiapkan ${i + 1}/${list.length} · ${Math.round(a / b * 100)}%`));
    files.push(new File([blob], it.n, { type: it.m }));
  }
  const b = $('#ready');
  b.replaceChildren(fa('download'), ` Simpan ${files.length} file`);
  b.hidden = false;
  b.onclick = guard(async () => { b.hidden = true; await save(files); });
}

const picked = () => items.filter(i => selected.has(i.id));
const bulk = (id, fn) => $(id).onclick = exclusive(async () => {
  const list = picked();
  if (await fn(list) !== false) stopSelect();
});
bulk('#b-save', async list => { await prepare(list); });
bulk('#b-fav', favorite);
bulk('#b-move', move);
bulk('#b-trash', trash);
bulk('#b-restore', restore);
bulk('#b-delete', list => confirm(`Hapus permanen ${list.length} file?`) ? destroy(list) : false);

const one = (id, fn) => $(id).onclick = exclusive(async () => { const it = current.it; await fn(it); render(); });
$('#v-close').onclick = closeViewer;
$('#v-save').onclick = guard(() => save([new File([current.blob], current.it.n, { type: current.it.m })]));
one('#v-fav', async it => { await favorite([it]); header(it); });
one('#v-move', async it => { await move([it]); header(it); });
one('#v-rename', async it => {
  const n = prompt('Nama file', it.n);
  if (n?.trim()) { await update([it], { n: clip(n.trim(), 200) }); header(it); }
});
one('#v-trash', async it => { await trash([it]); closeViewer(); });
one('#v-restore', async it => { await restore([it]); closeViewer(); });
one('#v-delete', async it => { if (confirm(`Hapus permanen "${it.n}"?`)) { await destroy([it]); closeViewer(); } });
const cleanPath = p => clip(p.split('/').map(s => s.trim()).filter(Boolean).join('/'), 150);
$('#mkdir').onclick = guard(async () => {
  const name = prompt('Nama folder baru');
  if (!name?.trim()) return;
  const path = cleanPath(cwd + '/' + name);
  const id = await tg.sendText('TD1.' + await C.sealText(key, { k: 'dir', n: path }));
  dirs.push({ id, path });
  render();
});
$('#backup-options').onchange = e => {
  localStorage.setItem(`td_${e.target.dataset.option}_${profile}`, e.target.checked ? '1' : '0');
  if (e.target.dataset.option === 'auto' && e.target.checked && !busy) guard(autoBackup)();
};
$('#stop').onclick = () => { stopRequested = true; $('#stop').hidden = true; };
$('#back').onclick = () => {
  if (smart) { smart = null; closeSearch(); }
  else if (cwd) cwd = parent(cwd);
  else tab = 'albums';
  render();
};
function closeSearch() {
  $('#search').value = '';
  $('#searchbar').hidden = true;
}
$('#open-search').onclick = () => {
  if ($('#searchbar').hidden) { $('#searchbar').hidden = false; scrollTo(0, 0); $('#search').focus(); }
  else { closeSearch(); smart = null; render(); }
};
$('#smart-search').onclick = () => {
  const q = $('#search').value.trim();
  if (!q) return alert('Ketik dulu yang dicari, misalnya: orang duduk baju hitam');
  smartSearch(q, ai.query(q));
};
$('#slideshow').onclick = startSlideshow;
$('#open-settings').onclick = guard(showStorage);
$('#close-settings').onclick = () => { $('#settings').hidden = true; };
$('#search').oninput = () => { smart = null; render(); };
$('#select').onclick = () => { selecting = true; render(); };
$('#sel-cancel').onclick = stopSelect;
$('#sel-all').onclick = () => {
  const allPicked = shown.every(i => selected.has(i.id));
  shown.forEach(i => allPicked ? selected.delete(i.id) : selected.add(i.id));
  render();
};
$('#tabs').onclick = e => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  closeSearch();
  tab = b.dataset.tab; cwd = ''; smart = null; $('#search').value = '';
  render(); scrollTo(0, 0);
  if (tab === 'ai') openAi();
};
$('#file').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  exclusive(upload)(files);
};
$('#reload').onclick = guard(async () => {
  if (busy) return alert('Tunggu proses sebelumnya selesai.');
  if (await load()) await scan();
});
$('#switch').onclick = $('#a-exit').onclick = () => location.reload();
$('#logout').onclick = $('#a-logout').onclick = guard(async () => {
  if (!confirm('Keluar dari akun Telegram di perangkat ini?')) return;
  await tg.logout();
  await cache.clear();
  await cache.storageRemove(() => true);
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
