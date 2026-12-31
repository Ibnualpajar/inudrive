// CLIP berjalan di worker, sepenuhnya di perangkat. Hanya berkas model yang diunduh.
import { env, AutoProcessor, AutoTokenizer, CLIPVisionModelWithProjection, CLIPTextModelWithProjection, RawImage } from './ai-vendor.js';

env.allowLocalModels = false;
env.useWasmCache = false;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('./ort-wasm-simd-threaded.mjs', import.meta.url).href,
  wasm: new URL('./ort-wasm-simd-threaded.wasm', import.meta.url).href
};
const MODEL = 'Xenova/clip-vit-base-patch32';
const progress_callback = p => { if (p.status === 'progress') postMessage({ progress: Math.round(p.progress), file: p.file }); };
const opts = { dtype: 'q8', device: 'wasm', progress_callback };
let vision, text;

const unit = v => { const n = Math.hypot(...v) || 1; return Float32Array.from(v, x => x / n); };

async function image(bytes) {
  vision ??= Promise.all([AutoProcessor.from_pretrained(MODEL, { progress_callback }), CLIPVisionModelWithProjection.from_pretrained(MODEL, opts)]);
  const [processor, model] = await vision;
  const img = await RawImage.fromBlob(new Blob([bytes], { type: 'image/jpeg' }));
  const { image_embeds } = await model(await processor(img));
  return unit(image_embeds.data);
}
async function texts(list) {
  text ??= Promise.all([AutoTokenizer.from_pretrained(MODEL, { progress_callback }), CLIPTextModelWithProjection.from_pretrained(MODEL, opts)]);
  const [tokenizer, model] = await text;
  const { text_embeds } = await model(tokenizer(list, { padding: true, truncation: true }));
  const d = text_embeds.dims[1];
  return list.map((_, i) => unit(text_embeds.data.subarray(i * d, (i + 1) * d)));
}
onmessage = async ({ data }) => {
  try {
    postMessage({ id: data.id, result: data.type === 'image' ? await image(data.input) : await texts(data.input) });
  } catch (e) { postMessage({ id: data.id, error: e?.message || String(e) }); }
};
