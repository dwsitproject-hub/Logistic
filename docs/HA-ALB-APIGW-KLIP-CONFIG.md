# KLIP: ALB, API Gateway dan Zone B menurut Guideline v4 (1 Des 2026)

Menggantikan versi pertama dokumen ini yang disusun dari v3. Sumber: `Guideline v4` (Jerry Pratama, 2026-12-01, artifact Docs "HA, API GW, Redis & DRC, Application Team Guideline v4"), topologi v3, nginx KLIP yang berjalan (`docs/nginx/klip-kpndomain.conf`) dan kode backend.
Tanda: **[v4]** dari panduan, **[kode]** terbukti dari kode, **[nginx]** dari konfigurasi KLIP yang berjalan, **[konfirmasi]** harus dijawab infra atau HA lead.

## 1. Apa yang berubah dari v3 dan akibatnya untuk KLIP

| Topik | v4 | KLIP |
|---|---|---|
| Jalur `/api` | **ALB hanya ke frontend.** FE (nginx atau server SSR) meneruskan `/api` ke **kedua** node BE lewat nama DNS | KLIP sudah punya pola ini (vhost nginx `/api/` dan `/auth/` ke backend [nginx]). Yang berubah: upstream harus dua BE (Zone A + Zone B), dengan nama, bukan `172.28.80.51`. **Rule ALB `/api/*` dan `/auth/*` ke backend (usulan saya di versi pertama) dibatalkan.** |
| Port BE | Tidak ada port BE yang dibuka ke ALB | Security group BE hanya mengizinkan host FE (dan node BE lain), bukan ALB |
| API Gateway | Placeholder, belum dibangun | Hanya mendaftar kandidat rute (bagian 6). Tidak ada yang dikonfigurasi |
| DWS Hub | Privat. SSO hanya dari kantor atau VPN | KLIP internal (`kpndomain.com`), tidak terpengaruh |
| File bersama | Tetap Synology, di-mount di setiap node BE di dua zona. Readiness gagal bila mount hilang | Sudah dipenuhi di kode: `/health/ready` 503 bila marker `.klip-uploads-root` tidak ada [kode] |
| TLS ke database | Node: set mode SSL dan berkas CA ApsaraDB **secara eksplisit** | `DB_SSL=verify-full` + `DB_SSL_CA_FILE` [kode: `connection.ts`]. `DB_SSL=require` tidak memeriksa sertifikat |
| Jaringan Docker | Pin setiap jaringan compose ke subnet di luar `172.16.0.0/12` dan rentang kantor | KLIP belum: `docker-compose.backend.yml` memakai jaringan default |
| Server Zone B | **Harus mulai kosong** (bukan klon Zone A) | Zone B yang kita lihat 1 Des berisi klon produksi (bagian 7) |
| Pengujian | Pilot Zone B terisolasi, lalu onboarding ALB dengan hostname uji | Bagian 7 dan 8 |

## 2. ALB (hanya FE)

Pola dari pilot PM yang lolos 30 Nov [v4]:

| Item | Nilai untuk KLIP |
|---|---|
| Server group `klip-web` | FE saja, **ke port nginx FE** (80 di host nginx / `PILOT_FE_PORT` di pilot), bukan ke port Next.js: ECS-App `172.28.80.50` dan ZoneB-ECS-App `172.28.96.50`. Tidak ada port BE |
| Health check | `HEAD /health`, harapan 200, timeout 2 dtk, interval 2 dtk, ambang sehat dan tidak sehat 2, hanya `http_2xx`. **Isi header Host/domain pemeriksaan dengan `klip.kpndomain.com`**: nginx host di ECS-App melayani banyak aplikasi, dan tanpa Host yang benar pemeriksaan jatuh ke vhost lain dan bisa menjawab 200 untuk aplikasi yang salah. Connection draining 30 dtk. Tanpa session persistence |
| Aturan listener | HTTP:80, host `klip.kpndomain.com` ke `klip-web`. Jangan ubah aksi default |
| Security group KPN-EUP | Masuk ke port FE (3001) dari `172.28.80.0/20` dan `172.28.96.0/20` |
| TLS | Bukan di aplikasi; nanti di WAF/ALB |
| Pekerjaan terencana | Bobot server 0, tunggu ~10 dtk, kerjakan, kembalikan 100 |

**`/health` di frontend: sudah ada** (`frontend/src/app/health/route.ts`, menjawab `HEAD` dan `GET` dengan 200, tanpa cache, tanpa menyentuh backend). Setelah frontend di-deploy, cek dari host FE: `curl -sI http://127.0.0.1:3001/health` harus `200`.

## 3. FE ke BE: kerja untuk KLIP

Sekarang: nginx host di ECS-App meneruskan `/api/` dan `/auth/` ke `172.28.80.51:5001`, dan `/` ke `127.0.0.1:3001` [nginx]. Target v4: **setiap node FE meneruskan ke kedua BE**, lolos kalau satu mati:
- upstream berisi BE Zone A dan BE Zone B **dengan nama**, `proxy_next_upstream error timeout http_502 http_503` supaya permintaan pindah ke node lain;
- `/auth/` juga lewat upstream yang sama (login SSO ada di `/auth/oidc/*`, bukan di `/api`) [kode];
- batas dan timeout dipertahankan: `client_max_body_size 64m`, `proxy_read_timeout 300s` [nginx];
- `X-Forwarded-For` dan `X-Forwarded-Proto` diteruskan, dan backend memakai `TRUST_PROXY` (bagian 5).
Templatenya sudah ada: **`docs/nginx/klip-ha.conf.template`** (dua upstream, failover pasif tanpa mengulang POST, IP klien dipulihkan dari ALB, `/health` diteruskan ke Next.js). Dipakai pilot lewat kontainer nginx (`deploy/zone-b-pilot/`), dan pada cutover bisa dipakai sebagai isi vhost nginx host (isi `${...}` dengan tangan). Pilihan nginx di dalam image FE seperti PM tetap mungkin; nginx host adalah yang paling kecil perubahannya. **Menunggu keputusan D3**: nama untuk tiap BE (nama PrivateZone ke dua node, atau load balancer internal) **[konfirmasi]**.

## 4. BE hanya `/api` dan health

Aturan R3: membuka `http://<BE>:5001/` selain 404 berarti gagal. Di KLIP: `/` menjawab 404, tetapi **`/api-docs` (Swagger UI) aktif** [kode: `server.ts`]. Saklar **`BACKEND_API_ONLY=true` sudah ada** (`utils/backendApiOnly.ts`): `/api-docs` tidak dipasang dan menjawab 404. Bawaannya mati (perilaku hari ini). Cek: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5001/api-docs/` harus `404` bila aktif. `/auth/oidc/*` tetap diperlukan oleh FE (redirect URI terdaftar di Hub); itu bagian dari jalur `/auth/` yang diteruskan FE, bukan dari ALB.

## 5. Yang sudah dipenuhi kode (commit `5cdd4305` SIT, `dd0146e0` main)

| Aturan | Status |
|---|---|
| R4 sesi | Sesi di PostgreSQL (`http_sessions`); v4 memperbolehkan "Postgres atau Redis" |
| R5 job | Satu pemimpin jadwal lewat advisory lock (`schedulerLeader.service.ts`); cocok dengan D4 "aktif Zone A, standby Zone B" |
| R7 | Pool error handler sudah ada; `DB_SSL` + CA; migrasi dengan kunci advisory; `SKIP_DB_MIGRATIONS` untuk migrasi sebagai langkah tunggal |
| R1 | `TRUST_PROXY=1`: nginx FE memulihkan IP klien dari ALB (`set_real_ip_from` pada rentang ALB) dan meneruskannya sebagai `X-Forwarded-For`, jadi backend hanya mempercayai satu hop (nginx FE). Saran CIDR di versi pertama dokumen ini tidak diperlukan. **[konfirmasi]** rentang alamat sumber ALB |
| Health BE | `/health/live`, `/health/ready` (DB + mount uploads + tidak shutdown) |
| SIGTERM | Gagal-kan ready, selesaikan permintaan, keluar. Default 5 dtk; naikkan `SHUTDOWN_FORCE_MS` hingga ~25000 dan beri `stop_grace_period` 30s di compose supaya sesuai "keluar dalam ~25 dtk" [v4] |
| Koneksi DB | `DB_POOL_MAX` (default 40 per node). v4 memberi contoh 10 per kontainer: sesuaikan dengan `max_connections` instance |

**Catatan kebijakan v4:** "setiap perubahan di balik saklar env yang bawaannya perilaku hari ini". Satu perubahan kita tidak memenuhi itu: **sesi sekarang di PostgreSQL secara bawaan.** Cara memenuhinya tanpa mengubah kode: set `SESSION_STORE=memory` di `backend/.env` produksi sampai saat cutover, lalu hapus barisnya.

## 6. Kandidat rute API Gateway (hanya didaftar, belum dikonfigurasi)

| Rute | Pemanggil | Catatan |
|---|---|---|
| `POST /api/partner/v1/auth/token`, `GET /api/partner/v1/*` | KMAPS | Token KLIP sendiri, body ≤ 16 KB |
| `POST /api/jps/webhooks` | JPS | Tanda tangan atas byte body persis, header `X-JPS-*`, body ≤ 1 MB |
| `POST /api/dhm/webhooks` | DHM | `X-DHM-Signature` atas body persis |

Aturan v4: aplikasi ke aplikasi (KLIP ke JPS, KMAPS) lewat nama internal dengan token Hub; pihak luar lewat gateway. KLIP memakai token sendiri untuk KMAPS, jadi jalurnya perlu diputuskan HA lead **[konfirmasi]**.

## 7. Pilot Zone B untuk KLIP (mengikuti resep v4)

Pilot dijalankan di FE `172.28.96.50` dan BE `172.28.96.51` dengan **dua kontainer BE**, **terputus dari produksi**:

| Hal | Pengaturan pilot |
|---|---|
| Database | Database sendiri di RDS staging, dipulihkan dari dump produksi (mis. `klip_pilot`). **Jangan RDS produksi** |
| Email | Mailpit (UI hanya di 127.0.0.1:8025) |
| SSO Hub | Mati; masuk dengan kata sandi lokal (`LOCAL_LOGIN_ENABLED=true`) |
| File | Folder Synology sendiri atau disk lokal dengan pemeriksaan mount mati. **Bukan share produksi** |
| Port | Cek `ss -ltn` dulu; Zone B sudah dipakai aplikasi lain |
| Jaringan Docker | Subnet /24 sendiri di luar `172.16.0.0/12` dan rentang kantor |
| Setelan | `/opt/klip-pilot/` terpisah dari checkout kode |
| Jadwal | `SCHEDULER_ENABLED` hanya di satu node pilot; semua integrasi (DHM, JPS, SAP folder) mati |

**Prasyarat yang belum ada (platform):** Zone B harus kosong. Pada 1 Des server Zone B masih berisi klon produksi (jps-api, eos-backend, dhm-backend, tas_backend, dan lainnya) dan beberapa crash-loop.

## 8. Daftar langkah 1 untuk HA lead (apa yang KLIP pakai)

- **Hostname:** `klip.kpndomain.com` (login SSO: `/auth/oidc/callback`), Commercial Documents di host sendiri (port 3002), Hub `dwshub.kpndomain.com`.
- **Port:** FE 3001, BE 5001, COD 3002.
- **Job (di backend):** pengingat ETA 07:00; impor folder SAP 06:00–10:00 tiap jam; PO creators 06:30–10:30; sinkron DHM */15; sinkron JPS */15; refresh dan impor claim; jadwal impor Excel dan snapshot harian 06:00; rebuild pre-planned 06:30; loop KMAPS; snapshot dan pemanas cache saat boot.
- **Jalur file:** `/app/uploads` (di host `/mnt/synology-apps/dev/KLIP`), `/mnt/sap-import` (import-data/logistics-report), `/mnt/claim-import` (import-data/claim), folder Commercial Documents tahun/bulan.
- **Sistem luar:** ApsaraDB PostgreSQL, Synology `172.30.1.94`, SMTP (env `SMTP_HOST`), DHM, JPS, KMAPS (webhook dan API mitra), Anthropic API (butuh akses Internet keluar), Hub OIDC.

## 9. Pertanyaan yang benar-benar masih terbuka

1. **D3:** nama internal untuk dua BE (PrivateZone atau load balancer internal).
2. Batas request dan idle timeout ALB, dan batas body di ALB (unggahan sampai 100 MB).
3. Hop proxy final untuk `TRUST_PROXY`.
4. Kapan Zone B dikosongkan, dan apakah Zone B bisa dibangun ulang dari image bersih.
5. Rute kantor ke seluruh `172.28.96.0/20` lewat IPsec (catatan v4: baru alamat tunggal).
6. Jalur KMAPS, JPS dan DHM: gateway atau nama internal.
