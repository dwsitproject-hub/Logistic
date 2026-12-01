# KLIP Zone B pilot

Pilot terisolasi sesuai Guideline v4 (bagian "Zone B pilot recipe"). Hasilnya: bukti bahwa KLIP berjalan di dua node backend di belakang satu nginx FE, tanpa menyentuh produksi.
**Belum pernah dijalankan** (berkas ditulis di mesin tanpa Docker). Jalankan `preflight.sh` dan `docker compose config` lebih dulu; temuan pertama kemungkinan perbaikan kecil.

## Yang ada di folder ini
| Berkas | Fungsi |
|---|---|
| `docker-compose.ha.yml` | Dua backend (`klip-pilot-be-1/2`), frontend, nginx (`docs/nginx/klip-ha.conf.template`), Mailpit, jaringan dengan subnet dipatok |
| `pilot.env.example` | Pengaturan pilot. Salin ke `/opt/klip-pilot/pilot.env`, di luar checkout |
| `preflight.sh be\|fe` | Hanya membaca. Menolak bila ada yang menunjuk ke produksi, port terpakai, subnet bentrok, atau ada klon Zone A |
| `copy-db.sh` | Salin database produksi ke database `*_pilot` di RDS staging (baca dari produksi, tulis hanya ke pilot) |
| `release.sh be\|fe <branch>` | Build, migrasi sekali, ganti kedua backend satu per satu |
| `../../docs/scripts/ha-check.cjs` | Pemeriksaan dua node: kesehatan, sesi lintas node, failover |

## Prasyarat (platform, bukan KLIP)
- Server Zone B **kosong**: tidak ada kontainer, nginx host, atau cron klon dari Zone A. `preflight.sh` memperingatkan bila ada.
- Port dan subnet /24 untuk KLIP **terdaftar di register infra**. Subnet harus di luar `172.16.0.0/12` dan rentang kantor.
- Satu database kosong `klip_pilot` di RDS **staging** (bukan produksi), dengan pengguna yang boleh menulis ke sana.
- Opsional: satu folder NAS **khusus pilot** (mis. `APPs/dev/klip-pilot`) yang dimount Infra di host backend dan diisi di `PILOT_UPLOADS_SOURCE`. Folder produksi (`/mnt/synology-apps/dev/klip`) tidak boleh terlihat dari host Zone B; `preflight.sh be` gagal bila terlihat. Kosong = volume Docker.
- Zone B bisa menjangkau Internet (SNAT sudah dibuat infra 30 Nov) untuk menarik image.
- Satu salinan repo **terpisah** dari checkout produksi: `git clone <repo> /opt/klip-pilot-src`.

## Langkah
1. `mkdir -p /opt/klip-pilot && cp deploy/zone-b-pilot/pilot.env.example /opt/klip-pilot/pilot.env && chmod 600 /opt/klip-pilot/pilot.env`, lalu isi semua nilainya (rahasia baru, bukan salinan produksi).
2. `bash preflight.sh be`. Perbaiki sampai hijau.
3. `PROD_DB_HOST=... PROD_DB_USER=... PROD_DB_NAME=... PROD_DB_PASSWORD=... bash copy-db.sh`. Di luar jam sibuk; ketik `copy` untuk melanjutkan.
4. `bash release.sh be <branch>` lalu `bash preflight.sh fe && bash release.sh fe <branch>`.
5. Buat pengguna uji dengan kata sandi lokal di database pilot (atau pakai pengguna hasil salinan dengan kata sandi yang Anda atur ulang). SSO sengaja mati.
6. Jalankan pemeriksaan dan simpan keluarannya:
   ```
   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --be1=http://127.0.0.1:15051 --be2=http://127.0.0.1:15052 --email=<pengguna> --password=<kata sandi>
   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --failover=80      # lalu: docker stop klip-pilot-be-1
   ```
7. Dengan tangan: simpan sesuatu lewat satu node dan baca lewat node lain; Mailpit (`ssh -L 8025:127.0.0.1:8025 <host>`) harus menunjukkan email pengingat ETA **satu kali**; matikan koneksi database aplikasi dan permintaan berikutnya tetap harus berhasil.
8. Tulis hasilnya (pola tulisan pilot PM) dan kirim ke HA lead.
9. Bersihkan: hapus database pilot, berkas dump, kontainer `klip-pilot-*`, volume `klip_pilot_uploads`, dan `/opt/klip-pilot/`.

## Yang sengaja tidak dilakukan pilot
Tidak ada SSO Hub, tidak ada SMTP asli, tidak ada DHM, JPS, impor SAP atau claim, tidak ada share Synology produksi, dan tidak ada database produksi. Itu semua diuji nanti saat cutover, bukan di pilot.
