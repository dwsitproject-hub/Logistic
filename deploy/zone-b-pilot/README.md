# KLIP Zone B pilot

Pilot terisolasi sesuai Guideline v4 (bagian "Zone B pilot recipe"). Hasilnya: bukti bahwa KLIP berjalan di dua node backend di belakang satu nginx FE, **dengan data salinan produksi Zona A**, tanpa menyentuh produksi.
**Belum pernah dijalankan dengan Docker dan PostgreSQL sungguhan** (ditulis di mesin tanpa keduanya). Skrip basis diuji dengan alat tiruan; jalankan `preflight.sh` dan `docker compose config` lebih dulu, temuan pertama kemungkinan perbaikan kecil.

**Ini lingkungan uji yang dimaksud admin infra (2026-12-03): salinan produksi Zona A, bukan SIT.** Aplikasi PM Dashboard sudah menjalankan pola yang sama dan lolos (`Project-Management-V2.0`, `docs/ZONE-B-PILOT.md`); perbandingannya ada di `docs/HA-ZONE-B-RUNBOOK.md` bagian 0b.

## Yang ada di folder ini
| Berkas | Fungsi |
|---|---|
| `docker-compose.ha.yml` | Dua backend (`klip-pilot-be-1/2`), frontend, nginx (`docs/nginx/klip-ha.conf.template`), Mailpit, jaringan dengan subnet dipatok |
| `pilot.env.example` | Pengaturan pilot. Salin ke `/opt/klip-pilot/pilot.env`, di luar checkout |
| `preflight.sh be\|fe` | Hanya membaca. Menolak bila ada yang menunjuk ke produksi, port terpakai, subnet bentrok, `integration_settings` masih berisi baris produksi, atau ada klon Zone A yang hidup |
| `provision-pilot-db.sh check|create` | Membuat sendiri role dan database `klip_pilot` beserta tiga ekstensi, tanpa tiket infra, bila akun yang sudah ada boleh (`check` hanya membaca dan menjawab boleh atau tidak). Mengisi `DB_*` di `pilot.env` dengan sandi yang dibuat sendiri dan tidak pernah dicetak |
| `copy-db.sh` | Mengisi `klip_pilot` dari produksi, lalu **membuat salinan aman** (lihat di bawah). `--from-latest-backup` memakai cadangan harian produksi di NAS (tanpa akses ke database produksi); tanpa itu, membaca produksi langsung. `--neutralise-only` hanya menjalankan langkah aman |
| `set-local-password.sh <email>` | Beri satu akun kata sandi lokal di database pilot, supaya bisa login (SSO mati) |
| `_pg.sh` | Dipakai skrip lain: psql/pg_dump/pg_restore dari host, atau dari kontainer `postgres:<PG_CLIENT_TAG>` bila host tidak punya |
| `release.sh be\|fe <branch>` | Build, migrasi sekali, ganti kedua backend satu per satu |
| `../../docs/scripts/ha-check.cjs` | Pemeriksaan dua node: kesehatan, sesi lintas node, failover |

## Siapa menyediakan apa
Analisis 2026-12-03 (mengikuti PM Dashboard, yang membuat database pilotnya sendiri lewat DMS): hampir semuanya bisa dikerjakan tanpa infra.

| Butuh | Siapa | Cara | Status |
|---|---|---|---|
| Database `klip_pilot`, role, tiga ekstensi (`pgcrypto`, `uuid-ossp`, `pg_trgm`) di RDS staging `pgm-d9jx9o06qae8gf3h` (instance yang sama dengan SIT) | **Anda** | `provision-pilot-db.sh check` lalu `create`, memakai akun SIT dari `/opt/klip/backend/.env`; bila akun itu tidak boleh, DMS dengan akun privileged | diuji pada PostgreSQL sungguhan dengan akun tanpa hak superuser |
| Host backend Zone B bisa menjangkau RDS staging | sudah | backend fase 1 berjalan di sana terhadap instance yang sama | terbukti |
| Isi salinan produksi | **Anda** | `copy-db.sh --from-latest-backup`: cadangan harian `klip_*.dump` di `/mnt/synology-apps/dev/KLIP/BACKUP` sudah terlihat dari host Zone B. Tanpa whitelist RDS produksi, tanpa kata sandi produksi, tanpa beban di produksi | perlu dicek: berkas terbaru ada di folder itu |
| Jalur frontend ke backend (15051, 15052) | sudah | `Connection refused` = jalur terbuka | terbukti |
| Subnet `192.168.251.0/24` dan port 15051, 15052, 8083, 18025 | **Anda** | `preflight.sh` memeriksa langsung terhadap host; daftar `docker ps` menunjukkan pemakai lain. Pendaftaran di register infra hanya pemberitahuan | bebas di kedua host |
| Folder NAS produksi terlihat di host Zone B | keputusan Anda | `PILOT_ACK_PROD_SHARE_VISIBLE=1` (pilot tidak memasangnya); melepas mount dari host Zone B adalah perbaikan terbaik tetapi bukan syarat | menunggu keputusan |
| Kantor/VPN ke `172.28.96.50:8083` | **Anda** | tes dari PC; bila tertutup, terowongan SSH (`ssh -p 1818 -L 8083:127.0.0.1:8083 root@172.28.96.50`) tidak butuh perubahan jaringan | belum dites |
| Whitelist RDS **produksi** untuk host backend Zone B | infra, **hanya bila** Anda ingin membaca produksi langsung | tidak diperlukan dengan `--from-latest-backup` | tidak diminta |
| Folder NAS khusus pilot untuk uploads | infra, **opsional** | pilot berjalan dengan volume Docker; folder NAS hanya perlu sebelum menguji unggah antar-node | ditunda |

## Kenyataan host Zone B (diperiksa 2026-12-03) dan akibatnya
- Host **bukan kosong**: sekitar 28 kontainer klon aplikasi lain, klon `klip-backend` (sudah `Exited`, `restart=no`), seluruh share `APPs` di `/mnt/synology-apps` (folder produksi KLIP terlihat), dan `/opt/klip` klon produksi (dengan `.env` yang kini diganti `.env` SIT untuk fase 1). Pilot **tidak menyentuh** semuanya: pilot hidup di `/opt/klip-pilot` (pengaturan) dan `/opt/klip-pilot-src` (kode), proyek Docker `klip-pilot`, jaringan sendiri.
- `preflight.sh` hanya memperingatkan tentang kontainer lain. Dua hal tetap menghentikan: kontainer `klip-backend` yang masih hidup (hentikan dulu, termasuk node SIT dari fase 1) dan folder produksi yang terlihat (`PILOT_ACK_PROD_SHARE_VISIBLE=1` bila Anda menerimanya dengan sadar; yang terbaik, infra melepas mount itu dari host Zone B).

## Yang dilakukan "membuat salinan aman" (dan kenapa)
Pengaturan integrasi yang disimpan ADMIN di menu Integrations ada **di database** (`integration_settings`) dan **menimpa `.env`** (`integrations/settingsStore.ts`). Salinan produksi membawa `DHM_ENABLED`, `DHM_BASE_URL`, `JPS_*`, `KMAPS_WEBHOOK_URL`, dan saklar `EMAIL_*` milik produksi; `DHM_ENABLED=false` di `pilot.env` **tidak** menang atas itu. `copy-db.sh` menghapus baris itu (semua integrasi kembali ke `pilot.env`, yang mati), mengosongkan `http_sessions` dan `user_auth_tokens`, menutup antrean webhook KMAPS yang `PENDING`, dan mematikan percobaan ulang `dhm_push_state`. `preflight.sh` gagal selama `integration_settings` berisi baris. Rahasia pilot juga baru, jadi baris terenkripsi produksi tidak terbaca.
Salinan tetap berisi **data produksi** (kontrak, pengguna, kata sandi ter-hash): perlakukan seperti produksi, dan hapus databasenya bila pilot selesai.

## Langkah
1. `mkdir -p /opt/klip-pilot && cp deploy/zone-b-pilot/pilot.env.example /opt/klip-pilot/pilot.env && chmod 600 /opt/klip-pilot/pilot.env`, lalu isi semua nilainya (rahasia baru, bukan salinan produksi atau SIT). Kode dari checkout terpisah: `git clone <repo> /opt/klip-pilot-src && git -C /opt/klip-pilot-src checkout ha`.
2. Database: `bash provision-pilot-db.sh check` (hanya membaca; ia memakai akun SIT di `/opt/klip/backend/.env`, atau tanya bila berkas itu tidak ada). Bila verdict-nya "CAN create": `bash provision-pilot-db.sh create` (ketik `create`). Bila tidak, bagian mana yang kurang tertulis di keluaran: minta hanya bagian itu.
3. `bash preflight.sh be` sampai hijau (sebelum salinan, baris `integration_settings` menyatakan "belum disalin"; folder NAS produksi butuh `PILOT_ACK_PROD_SHARE_VISIBLE=1`). Lalu cek cadangan produksi terbaru: `ls -lh --time-style=long-iso /mnt/synology-apps/dev/KLIP/BACKUP | tail -3`, dan isi database: `bash copy-db.sh --from-latest-backup` (ketik `copy`). Selesai dengan `integration_settings: 0 rows`. Alternatif bila cadangan tidak ada: `PROD_DB_HOST=... PROD_DB_USER=... PROD_DB_NAME=... bash copy-db.sh` (butuh whitelist RDS produksi dan kata sandi produksi di prompt).
4. `bash release.sh be ha`, lalu `bash preflight.sh fe && bash release.sh fe ha`. (Bila `preflight.sh be` gagal setelah salinan, ulangi langkah 2 sampai hijau.)
5. `bash set-local-password.sh <email Anda>`, lalu buka `http://172.28.96.50:8083` dari kantor/VPN, atau lewat terowongan SSH (`ssh -p 1818 -L 8083:127.0.0.1:8083 root@172.28.96.50`).
6. Jalankan pemeriksaan dan simpan keluarannya:
   ```
   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --be1=http://127.0.0.1:15051 --be2=http://127.0.0.1:15052 --email=<pengguna> --password=<kata sandi>
   node docs/scripts/ha-check.cjs --fe=http://127.0.0.1:8083 --failover=80      # lalu: docker stop klip-pilot-be-1
   ```
7. Dengan tangan: simpan sesuatu lewat satu node dan baca lewat node lain; Mailpit (`ssh -L 18025:127.0.0.1:18025 <host>`) harus menunjukkan email pengingat ETA **satu kali**; matikan koneksi database aplikasi dan permintaan berikutnya tetap harus berhasil (`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '<DB_USER>'`).
8. Tulis hasilnya (pola tulisan pilot PM) dan kirim ke HA lead.
9. Bersihkan: hapus database pilot, kontainer `klip-pilot-*`, volume `klip_pilot_uploads`, `/opt/klip-pilot/` dan `/opt/klip-pilot-src`.

## Yang sengaja tidak dilakukan pilot
Tidak ada SSO Hub, tidak ada SMTP asli, tidak ada DHM, JPS, KMAPS, impor SAP atau claim, tidak ada share Synology produksi, dan tidak ada database produksi (hanya dibaca sekali). Itu semua diuji nanti saat cutover, bukan di pilot.
