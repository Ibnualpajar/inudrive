# TeleDrive Web

Drive pribadi di channel Telegram. File dienkripsi (AES-256-GCM) di perangkat sebelum diunggah.

## Pasang di GitHub Pages
1. Buat repository baru (Public), lalu upload semua file ini ke folder paling atas.
2. Settings → Pages → Deploy from a branch → `main` / `(root)` → Save.
3. Buka `https://USERNAME.github.io/NAMA-REPO/` di Safari → Share → Add to Home Screen.
4. Buka dari ikon di Home Screen, lalu isi API ID dan API hash dari https://my.telegram.org.

## Penting
- Profil Admin mengelola user. Admin membuat kata sandi tiap user; login cukup dengan kata sandi.
  Pembatasan Admin hanya berlaku di web ini, bukan di aplikasi Telegram.
- Beberapa user bisa berbagi satu akun Telegram, tiap user punya channel dan kata sandi sendiri.
  Pemilik akun tetap bisa melihat atau menghapus channel (isi tetap terenkripsi).
- Jangan tulis API hash atau kata sandi di repository.
- Lupa kata sandi = file tidak bisa dipulihkan. Tidak ada fitur reset.
- Jangan hapus pesan `TDKEY1...` di channel.
- Sesi login Telegram tersimpan di browser perangkat ini. Kunci HP kamu.
- Semua situs di `USERNAME.github.io` berbagi penyimpanan browser yang sama.
  Jangan taruh halaman yang tidak kamu percaya di akun GitHub yang sama.
- Maksimal 2000 MB per file. Unggahan berhenti kalau app ditinggalkan.
- Format enkripsinya tidak kompatibel dengan TeleDrive asli.

`ai-vendor.js` dan `ort-wasm-*` adalah Transformers.js (Apache-2.0) serta ONNX Runtime (MIT).
Model CLIP diunduh dari huggingface.co saat pertama dipakai.

`vendor.js` dan `mtcute.wasm` adalah library mtcute (@mtcute/web 0.32.9, lisensi MIT).
