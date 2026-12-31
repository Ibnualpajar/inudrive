// Penghubung ke worker AI, kategori album pintar, dan penilaian kemiripan.
let worker, seq = 0;
const waiting = new Map();

export function start(onDownload) {
  if (worker) return;
  worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if ('progress' in data) return onDownload?.(data);
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    data.error ? w?.rej(new Error(data.error)) : w?.res(data.result);
  };
  worker.onerror = e => { waiting.forEach(w => w.rej(new Error(e.message || 'AI gagal dimuat'))); waiting.clear(); };
}
// Matikan setelah dipakai agar memori iPhone kembali
export function stop() { worker?.terminate(); worker = null; waiting.clear(); }
function send(type, input) {
  return new Promise((res, rej) => {
    waiting.set(++seq, { res, rej });
    worker.postMessage({ id: seq, type, input });
  });
}
export const image = bytes => send('image', bytes);
export const texts = list => send('text', list);

// Setiap kategori dibandingkan dengan pilihan lain dalam kelompoknya
const person = s => `a photo of a person ${s}`;
const GROUPS = [
  { title: 'Pakaian', none: ['a photo without people'], items: [
    ['Baju hitam', person('wearing black clothes')], ['Baju putih', person('wearing white clothes')],
    ['Baju merah', person('wearing red clothes')], ['Baju biru', person('wearing blue clothes')],
    ['Baju hijau', person('wearing green clothes')], ['Jaket', person('wearing a jacket')], ['Jas / formal', person('wearing a formal suit')], ['Hijab', person('wearing a hijab')], ['Batik', person('wearing a batik shirt')]] },
  { title: 'Pose', none: ['a photo without people'], items: [
    ['Selfie', 'a selfie'], ['Foto grup', 'a group photo of several people'],
    ['Duduk', person('sitting')], ['Berdiri', person('standing')], ['Berbaring', person('lying down')], ['Melompat', person('jumping')]] },
  { title: 'Lainnya', none: ['a photo'], items: [
    ['Pemandangan', 'a photo of a landscape'], ['Pantai', 'a photo of a beach'], ['Makanan', 'a photo of food'],
    ['Kendaraan', 'a photo of a vehicle'], ['Hewan', 'a photo of an animal'], ['Dokumen', 'a photo of a paper document'],
    ['Screenshot', 'a screenshot of a phone']] }
];
export const groups = GROUPS.map(g => ({ title: g.title, labels: g.items.map(i => i[0]) }));
export function category(label) {
  const g = GROUPS.find(g => g.items.some(i => i[0] === label));
  const target = g.items.find(i => i[0] === label)[1];
  return { prompts: [target, ...g.items.map(i => i[1]).filter(p => p !== target), ...g.none], min: 0.35 };
}

// CLIP paham bahasa Inggris, jadi kata umum bahasa Indonesia diterjemahkan
const WORDS = { orang: 'person', pria: 'man', wanita: 'woman', anak: 'child', bayi: 'baby', duduk: 'sitting', berdiri: 'standing', tidur: 'sleeping', berbaring: 'lying down', lari: 'running', senyum: 'smiling', baju: 'shirt', kaos: 't-shirt', kemeja: 'shirt', jaket: 'jacket', celana: 'pants', topi: 'hat', kacamata: 'glasses', sepatu: 'shoes', jilbab: 'hijab', hijab: 'hijab', helm: 'helmet', hitam: 'black', putih: 'white', merah: 'red', biru: 'blue', hijau: 'green', kuning: 'yellow', coklat: 'brown', abu: 'gray', pakai: 'wearing', memakai: 'wearing', dan: 'and', di: 'at', pantai: 'beach', gunung: 'mountain', laut: 'sea', sawah: 'rice field', rumah: 'house', kantor: 'office', sekolah: 'school', masjid: 'mosque', jalan: 'road', malam: 'night', motor: 'motorcycle', mobil: 'car', sepeda: 'bicycle', kucing: 'cat', anjing: 'dog', burung: 'bird', bunga: 'flower', pohon: 'tree', makanan: 'food', minuman: 'drink', dokumen: 'document', struk: 'receipt', pemandangan: 'landscape' };
const COLORS = new Set(['black', 'white', 'red', 'blue', 'green', 'yellow', 'brown', 'gray']);
export function translate(q) {
  const w = q.toLowerCase().split(/\s+/).filter(Boolean).map(x => WORDS[x] ?? x);
  for (let i = 1; i < w.length; i++) if (COLORS.has(w[i]) && !COLORS.has(w[i - 1])) [w[i - 1], w[i]] = [w[i], w[i - 1]];
  return w.join(' ');
}
export const query = q => ({ prompts: [`a photo of ${translate(q)}`, 'a photo', 'a picture of something'], min: 0.5 });

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export function rank(vectors, promptVecs, min) {
  const out = [];
  for (const [id, v] of vectors) {
    const sims = promptVecs.map(t => dot(v, t));
    const p = 1 / sims.reduce((n, s) => n + Math.exp(100 * (s - sims[0])), 0);
    if (p >= min) out.push({ id, score: sims[0] });
  }
  return out.sort((a, b) => b.score - a.score).map(x => x.id);
}
