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

// Satu profil = satu channel. Channel lama "TeleDrive Web" menjadi profil "Utama".
export async function listDrives() {
  const out = [];
  for await (const d of client.iterDialogs()) {
    const p = d.peer;
    if (!p.isCreator) continue;
    if (p.title === TITLE) out.push({ id: p.id, name: 'Utama' });
    else if (p.title?.startsWith(TITLE + ' - ')) out.push({ id: p.id, name: p.title.slice(TITLE.length + 3) });
  }
  return out;
}
export async function createDrive(name) {
  const title = name === 'Utama' ? TITLE : `${TITLE} - ${name}`;
  return (await client.createChannel({ title, description: 'Penyimpanan terenkripsi. Jangan hapus pesan di sini.' })).id;
}
export function openDrive(id) { chat = id; }
// Pesan kunci selalu pesan pertama, jadi tidak perlu membaca seluruh riwayat
export async function keyMessage(id) {
  for await (const m of client.iterHistory(id, { reverse: true, limit: 20 }))
    if (m.text?.startsWith('TDKEY1.')) return m.text;
  return null;
}
export async function renameDrive(id, name) { await client.setChatTitle(id, `${TITLE} - ${name}`); }
export async function deleteDrive(id) { await client.deleteChannel(id); }

export async function list() {
  const out = [];
  for await (const m of client.iterHistory(chat)) out.push({ id: m.id, text: m.text || '', isFile: m.media?.type === 'document', size: m.media?.fileSize || 0 });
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
