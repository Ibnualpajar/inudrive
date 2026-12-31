// Slideshow: memuat foto berikutnya lebih dulu, lalu berganti sesuai jeda yang dipilih.
const $ = s => document.querySelector(s);
let state = null;

export function open(list, loaders, onToggle) {
  close();
  const s = state = { list, loaders, onToggle, i: 0, playing: true, token: 0, urls: new Map(), timer: 0 };
  $('#show').hidden = false;
  $('#ss-speed').value = localStorage.getItem('td_ss_speed') || '2';
  $('#ss-hd').checked = localStorage.getItem('td_ss_hd') !== '0';
  label();
  onToggle?.(true);
  show(s, 0);
}

export function close() {
  if (!state) return;
  const s = state;
  state = null;
  clearTimeout(s.timer);
  s.urls.forEach(p => p.then(URL.revokeObjectURL, () => {}));
  s.onToggle?.(false);
  $('#show').hidden = true;
  $('#ss-img').removeAttribute('src');
}

// Cache kecil: foto sebelumnya, sekarang, dan dua berikutnya
function get(s, i) {
  if (!s.urls.has(i)) {
    const hd = $('#ss-hd').checked;
    const p = s.loaders[hd ? 'full' : 'thumb'](s.list[i], () => state === s && s.urls.get(i) === p)
      .then(blob => URL.createObjectURL(blob));
    p.catch(() => {});
    s.urls.set(i, p);
  }
  return s.urls.get(i);
}
const wrap = (s, i) => (i + s.list.length) % s.list.length;
function trim(s) {
  const keep = new Set([-1, 0, 1, 2].map(d => wrap(s, s.i + d)));
  for (const [i, p] of s.urls) if (!keep.has(i)) { s.urls.delete(i); p.then(URL.revokeObjectURL, () => {}); }
}

async function show(s, i, failures = 0) {
  clearTimeout(s.timer);
  const token = ++s.token;
  s.i = wrap(s, i);
  trim(s);
  $('#ss-count').textContent = `${s.i + 1} / ${s.list.length} · memuat…`;
  try {
    const url = await get(s, s.i);
    if (state !== s || token !== s.token) return;
    const img = $('#ss-img');
    img.src = url;
    await img.decode().catch(() => {});
    if (state !== s || token !== s.token) return;
    $('#ss-count').textContent = `${s.i + 1} / ${s.list.length}`;
    get(s, wrap(s, s.i + 1));
    get(s, wrap(s, s.i + 2));
    schedule(s);
  } catch (e) {
    console.warn(e);
    if (state !== s || token !== s.token) return;
    s.urls.delete(s.i);
    if (failures >= 3) { $('#ss-count').textContent = 'Gagal memuat foto'; return; }
    show(s, s.i + 1, failures + 1);
  }
}
function schedule(s) {
  clearTimeout(s.timer);
  if (s.playing) s.timer = setTimeout(() => show(s, s.i + 1), Number($('#ss-speed').value) * 1000);
}
function label() {
  $('#ss-value').textContent = `${String(Number($('#ss-speed').value)).replace('.', ',')} detik`;
  $('#ss-play i').className = `fa fa-${state?.playing ? 'pause' : 'play'}`;
}

$('#ss-close').onclick = close;
$('#ss-prev').onclick = () => state && show(state, state.i - 1);
$('#ss-next').onclick = () => state && show(state, state.i + 1);
$('#ss-play').onclick = () => { if (!state) return; state.playing = !state.playing; label(); schedule(state); };
$('#ss-speed').oninput = () => { localStorage.setItem('td_ss_speed', $('#ss-speed').value); label(); if (state) schedule(state); };
$('#ss-hd').onchange = () => {
  localStorage.setItem('td_ss_hd', $('#ss-hd').checked ? '1' : '0');
  if (!state) return;
  state.urls.forEach(p => p.then(URL.revokeObjectURL, () => {}));
  state.urls.clear();
  show(state, state.i);
};
// Ketuk foto untuk menyembunyikan atau menampilkan tombol
$('#ss-img').onclick = () => $('#show').classList.toggle('bare');
