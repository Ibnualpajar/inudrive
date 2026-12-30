// Lapisan Telegram (MTProto langsung dari browser lewat mtcute).
import { TelegramClient, WebCryptoProvider, InputMedia } from './vendor.js';

const TITLE = 'TeleDrive Web';
let client, chat;

export function init(apiId, apiHash) {
  client = new TelegramClient({
    apiId, apiHash, storage: 'teledrive-session', disableUpdates: true,
    crypto: new WebCryptoProvider({ wasmInput: new URL('./mtcute.wasm', import.meta.url).href })
  });
}
export const login = callbacks => client.start(callbacks);
export async function logout() { await client.logOut(); }

export async function openDrive() {
  const saved = Number(localStorage.getItem('td_chat'));
  let found = null;
  for await (const d of client.iterDialogs()) {
    const p = d.peer;
    if (saved ? p.id === saved : (p.title === TITLE && p.isCreator)) { found = p; break; }
  }
  if (!found) found = await client.createChannel({ title: TITLE, description: 'Penyimpanan terenkripsi. Jangan hapus pesan di sini.' });
  chat = found.id;
  localStorage.setItem('td_chat', chat);
}

export async function list() {
  const out = [];
  for await (const m of client.iterHistory(chat)) out.push({ id: m.id, text: m.text || '', isFile: m.media?.type === 'document' });
  return out;
}
export async function sendText(text) { return (await client.sendText(chat, text)).id; }
export async function sendFile(stream, size, caption, onProgress) {
  const media = InputMedia.document(stream, {
    fileName: crypto.randomUUID() + '.bin', fileSize: size,
    fileMime: 'application/octet-stream', caption
  });
  return (await client.sendMedia(chat, media, { progressCallback: onProgress })).id;
}
export async function editCaption(id, text) { await client.editMessage({ chatId: chat, message: id, text }); }
export async function remove(ids) { await client.deleteMessagesById(chat, ids); }

// limit harus pangkat dua antara 4 KB dan 1 MB, atau kosong untuk seluruh file
export async function* download(id, limit) {
  const [m] = await client.getMessages(chat, [id]);
  if (!m?.media) throw new Error('File sudah tidak ada di Telegram');
  yield* client.downloadAsIterable(m.media, limit ? { limit } : {});
}
