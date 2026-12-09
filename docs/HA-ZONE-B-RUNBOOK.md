# KLIP HA: runbook Zone B (branch `ha`)

Dibuat 2026-12-03. Keputusan Ryan: **Zone B langsung memakai RDS Apsara yang sama dengan Zone A** (Apsara memilih zona sendiri), semua pengujian di Zone B sampai mapan, baru disalin ke Zone A. Kode HA dan Redis dikerjakan di branch **`ha`** (dari `main` 63090821); `SIT` dan `main` tidak disentuh sampai Zone B terbukti.

Tanda: **[kode]** terbukti dari kode, **[skrip]** dari skrip deploy yang ada, **[konfirmasi]** harus dijawab infra atau Ryan, **[belum teruji]** belum pernah dijalankan dengan Postgres sungguhan.

## 0d. Hari-H 9 Des 2026 (DRAF 2026-12-07; asumsi: node kedua masuk produksi lewat ALB, Zona A tetap menjadi jalan kembali)

Bagian ini **mengoreksi** fase 0 sampai 5 di bawah dengan apa yang terbukti 2026-12-07. Bila bertentangan, bagian ini yang berlaku. Belum disetujui Ryan.

### Status prasyarat
| Hal | Status |
|---|---|
| Dua node, sesi lintas node, failover, pemilik jadwal, cache sync, email satu kali | terbukti di pilot (bagian 0c) |
| Stop bersih (503 lalu tutup 3,0 detik, `docker stop` 3,2 detik, exit 0) | terbukti |
| Keepalive nginx 10 s lebih pendek dari Node 65 s | terbukti (65,0 detik di kedua node) |
| Skema dari database kosong (281 dari 281), aman diulang | terbukti |
| Jalur kode TLS ke database (`DB_SSL`) | terbukti pada server TLS sementara; **RDS belum menyalakan SSL**, jadi tidak dipakai pada 9 Des kecuali infra menyalakannya |
| Pool koneksi: RDS produksi `max_connections` 2420, terpakai 74 | **tidak perlu** mengubah `DB_POOL_MAX` (bawaan 40 per node, 80 untuk dua node) |
| NAS dari Zone B: `/mnt/synology-apps` terpasang `rw`, folder `import-data/claim`, `import-data/logistics-report`, `commercial-docs` terbaca | terbukti **baca**; tulis belum diuji (jangan menulis berkas uji ke NAS produksi; buktinya unggahan nyata pertama lewat node B) |
| `ha-check.cjs` terhadap produksi | kini bisa, dengan `--allow-production` dan `HA_ALLOW_PRODUCTION=yes` (login dengan akun sendiri, hanya membaca) |
| Pilot lewat ALB (2026-12-08, `docs/HA-PILOT-TEST-REPORT-2026-12-08.md`): failover tiap lapis (backend A, backend B, nginx FE), IP klien, keepalive, nama tanpa port, unggahan 30 MB | terbukti; laporan memuat 15 hasil dan daftar "belum terbukti" |
| Perilaku ALB dan WAF: HTTPS dan `X-Forwarded-Proto`, request timeout 120 detik vs nginx 300 detik, failover RDS, Redis | **belum**, bergantung infra |
| Tulis (POST) saat satu node mati mendadak (pilot, 2026-12-09, `docker kill` backend, `docs/scripts/ha-write-failover.cjs`) | **terbukti untuk sign-in**: run 1 (BE A, 150 sign-in, jarak 200 ms) 150 berhasil, 0 hilang; run 2 (BE B, 400 sign-in, jarak 50 ms) 399 berhasil dan terbaca kembali, **1 gagal terlihat (502, 47 ms)**, 0 hilang, jeda terpanjang 244 ms. Pembagian ke node dibuktikan dari log (93 di BE B, 306 di BE A, jumlah 399). Satu tulis yang sedang berjalan saat node mati gagal terlihat dan tidak diulang otomatis (memang disengaja); belum diuji dengan tulis bisnis |
| Frontend KLIP dan COD tidak melempar user ke login saat API 502/503, dan memberi tahu bila koneksi hilang atau pulih | terbukti di pilot untuk KLIP (uji 14, 15); kode COD dan banner koneksi KLIP baru ditulis (branch `ha`), **belum diuji di browser** |

### Perubahan `.env` produksi (kedua node), berdasarkan daftar ECS-DB 2026-12-07
| Kunci | Node A (Zona A) | Node B (Zone B) | Catatan |
|---|---|---|---|
| `SESSION_STORE` | `postgres` (atau hapus baris) | sama | **produksi sekarang `memory`**: tanpa ini dua node tidak berbagi sesi dan user terlempar ke login. Semua user login ulang sekali |
| `JWT_SECRET`, `SESSION_SECRET`, `INTEGRATION_SECRETS_KEY` | produksi | **identik** | cocokkan sidik jari, jangan cetak nilai |
| `KLIP_NODE_NAME` | `klip-be-a` | `klip-be-b` | label log |
| `SKIP_DB_MIGRATIONS` | `false` | `true` | satu node saja yang memigrasi |
| `SCHEDULER_ENABLED` | kosong atau `true` | `false` sampai Fase 5, lalu kosong | jangan `false` di kedua node |
| `BACKEND_API_ONLY` | `true` | `true` | |
| `HTTP_KEEPALIVE_TIMEOUT_MS` | `90000` | `90000` | **dikoreksi dari 65000** (pilot ALB 2026-12-08): idle timeout ALB 75 detik, jadi Node harus menutup **setelah** ALB (diukur: Node 90,0 s, ALB 75,0 s). 65000 hanya cukup untuk jalur nginx langsung ke backend |
| `SHUTDOWN_DRAIN_MS` / `SHUTDOWN_FORCE_MS` | `6000` / `20000` | sama | **dikoreksi dari 3000**: health check ALB 2 s x 2 gagal = ~4 detik sebelum node berhenti dikirimi permintaan; drain harus melewatinya. `stop_grace_period: 30s` ada di `docker-compose.backend.yml`; tanpanya Docker memotong di 10 detik |
| `SAP_STARTUP_STALE_MINUTES` | `30` | `30` | |
| `TRUST_PROXY` | `2` | `2` | **dikoreksi dari 1**: bila backend dijangkau lewat listener internal ALB (nginx FE, lalu ALB, lalu backend) ada dua hop tepercaya. Terbukti di pilot: alamat klien (bukan alamat ALB) tercatat di audit log (uji 3). Cek lagi setelah WAF/Cloudflare terpasang |
| `FRONTEND_URL`, `OIDC_REDIRECT_URI`, `COMMDOCS_URL`, `SESSION_COOKIE_SECURE=false` | tetap `http://` | sama | HTTPS **bukan** bagian 9 Des (butuh Redirect URI baru di Hub, URL, dan cookie secure serentak) |
| `KLIP_SAP_IMPORT_MOUNT` | **jangan disalin dari `.env` produksi** | | nilai di `.env` itu usang (`/mnt/synology/dev/KLIP/IMPORT DATA/...` tidak ada di ECS-DB maupun Zone B); kontainer produksi memasang `import-data/logistics-report` dan `import-data/claim` lewat overlay compose, yang berlaku sama di kedua host |

### Urutan (rinci di Fase 0 sampai 5 di bawah; selisihnya)
1. **H-1:** cadangan manual database produksi; cocokkan sidik jari tiga rahasia di kedua host; `ls` tiga folder NAS dari host B; umumkan jendela login ulang.
2. **Node B** lewat `deploy-prod-backend.sh` (`DEPLOY_ALLOW_HOST=1`, `DEPLOY_BRANCH=ha`), jalur NAS bawaan overlay, **tanpa** `DEPLOY_WITHOUT_SHARE`. Syarat: `/health/ready` 200, satu pemimpin jadwal (node A), dua pendengar cache.
3. **FE B** dengan nginx dari `docs/nginx/klip-ha.conf.template` (kini membawa `keepalive_timeout`).
4. **Sesi ke Postgres** (Fase 3) di A lalu B satu per satu; periksa `http_sessions` > 0.
5. **ALB bobot kecil** (Fase 4), lalu 50:50. Pantau 5xx, logout acak, dan unggahan pertama lewat node B.
6. **Failover** (Fase 5) hanya bila infra dan Ryan sepakat hari yang sama; selain itu tunda.
7. **Cek akhir:** `ha-check.cjs --allow-production` (14 lulus), `ha-keepalive-check.cjs` ke kedua backend (90 detik, lebih panjang dari idle ALB 75 detik), `--failover=300` dengan satu node dihentikan.

### Jalan kembali
Bobot ALB node B ke 0 lalu `docker stop klip-backend` di Zone B. Zona A tidak diubah selain `.env` (simpan `*.before-ha`). Bila sesi sudah di Postgres, kembali ke `memory` berarti login ulang lagi.

### Syarat dari pilot ALB (2026-12-08) yang harus sama di produksi
1. **Dua listener, bukan satu.** Rule "Host = nama publik, ke server group frontend" hanya di listener publik (80/443). Listener internal (13200 di pilot) hanya untuk backend. Bila nama publik ikut di listener internal, nginx FE yang meneruskan `Host` klien ke sana membuat loop (temuan 3). Nginx FE sudah memakai `Host klip-api-internal` tetap dan membawa nama asli di `X-Forwarded-Host`; backend membacanya lebih dulu untuk membedakan COD dari KLIP.
2. **Server group:** backend (`/health/ready`), frontend KLIP (`/health`, port nginx FE), frontend COD (`/health`, port nginx COD; di pilot 8087). Health check 2 s x 2, draining 30 s, idle timeout 75 s, request timeout 120 s, X-Forwarded-For aktif.
3. **COD** lewat nginx FE yang sama (template `docs/nginx/klip-ha-commdocs.conf.template`), hostname sendiri, dan `COMMDOCS_URL` di kedua backend diisi nama publik COD.
4. **Penghentian terencana harus bersih** (`docker stop`, bukan mematikan nginx FE mendadak): tanpa drain, satu muat-ulang gagal sekitar 4 detik sebelum ALB mengeluarkan node (temuan 4).
5. **Belum terbukti, putuskan sebelum atau sesudah Hari-H:** HTTPS dan cookie `secure` (`X-Forwarded-Proto` dari ALB), request timeout 120 s vs nginx 300 s (log lambat backend `slow request:` dan `SLOW_REQUEST_LOG_MS` menjawabnya setelah backend baru berjalan; log nginx tidak punya waktu permintaan), unggahan lintas zona ke NAS, tulis saat node mati.

### Keputusan yang menunggu Ryan
Lingkup 9 Des (asumsi di atas atau hanya penyiapan), jam jendela login ulang, siapa yang mengatur bobot ALB (infra), dan apakah failover (Fase 5) masuk hari yang sama.

## 0c. Hasil pilot Zone B (2026-12-03/04), terukur pada Docker dan PostgreSQL sungguhan

Lingkungan: pilot `klip-pilot` (kit `deploy/zone-b-pilot/`, branch `ha` de43a3ee). Frontend 172.28.96.50:8083, dua backend `klip-pilot-be-1/2` di 172.28.96.51 (:15051, :15052), database `klip_pilot` di RDS staging (PostgreSQL 18.6), isinya salinan cadangan harian produksi 2026-12-03 03:15 (21.336 kontrak, dibersihkan: `integration_settings`, sesi, tautan sekali pakai, antrean webhook KMAPS). Semua integrasi, impor SAP, dan SSO mati; email ke Mailpit.

| Uji | Hasil |
|---|---|
| `ha-check.cjs` (kesehatan dua backend, hanya API, `HEAD /health` frontend, sesi lintas node, 20 permintaan lewat nginx) | **14 lulus, 0 gagal** |
| Satu backend dimatikan saat 80 permintaan mengalir lewat frontend (be-1 lalu be-2) | **80 dari 80** untuk keduanya; **40 dari 40** saat be-1 sudah mati |
| Pemilik jadwal (kunci penasihat Postgres) | tepat satu node menjalankan jadwal; peralihan **11 detik** (be-1 mati, be-2 ambil alih) dan **7 detik** (be-2 mati, be-1 ambil alih) |
| Email pengingat ETA dengan dua node (jadwal dimajukan sementara) | **1 email** di Mailpit (355 kontrak, 10 penerima), dikirim satu node; node lain menjadwalkan tetapi tidak mengirim |
| Koneksi database aplikasi diputus paksa (6 koneksi) | kesehatan dan 20 permintaan tetap 200; **masuk dan sesi lintas node tetap berfungsi tanpa restart** (14 lulus). Pendengar cache kedua node tersambung ulang dalam **5 detik** (dan membuang semua cache saat tersambung ulang); pemilik jadwal be-1 kehilangan kunci dan **be-2 mengambil alih dalam 7 detik**, tepat satu pemimpin sesudahnya |
| UI dari PC lewat terowongan SSH (`localhost:8083`, port 8083 diblokir dari kantor, tanpa terowongan `ERR_CONNECTION_TIMED_OUT`) | masuk, Contract Performance tampil (1.171 kontrak), ubah data di Shipments tersimpan; log kedua node seimbang (159 baris masing-masing per 10 menit) |
| Penggantian bergulir (`up -d --force-recreate` satu per satu) | kedua node kembali `healthy`, tanpa permintaan gagal |
| Keepalive idle (2026-12-07, `ha-keepalive-check.cjs`, Node 20) | be-1 dan be-2 menutup koneksi idle setelah **65,0 detik** (tanpa perbaikan 5 sampai 6 detik); nginx FE memuat `keepalive_timeout 10s` (backend) dan `4s` (frontend) |
| Stop bersih satu node (`docker stop klip-pilot-be-1`, 2026-12-07) | `/health/ready` menjadi **503 dalam 32 ms**, listener tertutup tepat **3,0 detik** kemudian (`SHUTDOWN_DRAIN_MS=3000`), `docker stop` selesai **3,18 detik**, `exit=0`, tanpa OOM; kembali `200` sekitar 4 detik setelah `docker start` |
| Failover lewat nginx: 300 permintaan `/api/health` (30 detik), be-2 dihentikan 1 sampai 3 detik setelah mulai (SIGTERM 03:59:55 UTC tercatat) | **300 dari 300 berhasil**. Percobaan 80 permintaan sebelumnya tidak dihitung: stop-nya jatuh di luar jendela tes |

| Migrasi dari database kosong (PostgreSQL 18 sementara di Docker, image pilot, 2026-12-07) | **281 dari 281** migrasi diterapkan dalam 1,6 detik, 127 tabel, tanpa error; dijalankan dua kali (kedua kali tidak menerapkan apa pun, aman diulang); backend boot di atas database itu dan `/health/ready` 200 tanpa baris `error` atau `warn`. Ini bukti skema, bukan data: role dan pengguna awal tidak dibuat oleh migrasi |
| TLS ke database, jalur kode (`DB_SSL`, server TLS sementara dengan sertifikat buatan sendiri) | `require`: TLSv1.3, `ssl:true`; `verify-full` dengan `DB_SSL_CA_FILE`: `ssl:true`; `verify-full` tanpa CA: **ditolak** (`self-signed certificate`) |
| TLS ke RDS staging (`DB_SSL=require`) | **gagal: `The server does not support SSL connections`**; tanpa `DB_SSL` koneksi tetap jalan (`ssl:false`). SSL belum dinyalakan di instance RDS staging (konsol ApsaraDB, SSL Encryption); menyalakannya tidak memaksa klien, jadi tidak mengganggu aplikasi yang berjalan. `verify-full` butuh sertifikat CA dari Alibaba |

Batas bukti uji stop dan failover: GET `/api/health` saja untuk uji 8 Des (tulis saat node mati: lihat baris di atas, 9 Des); permintaan lebih dari 23 detik (`SHUTDOWN_DRAIN_MS` + `SHUTDOWN_FORCE_MS`), tidak diuji. Bila ALB nanti menunjuk langsung ke backend, naikkan `SHUTDOWN_DRAIN_MS` ke sekitar 6000 (health check 2s/2s/2/2 butuh sekitar 4 detik untuk menandai node mati; 6 + 20 = 26 detik masih di bawah `stop_grace_period` 30 detik).
| Host backend dimulai ulang oleh infra (pemeliharaan), dua kali (4 Des dan 7 Des ~07:00 WITA) | 4 Des: database utuh (21.336 kontrak); kontainer berhenti bersih dan harus dinyalakan dengan tangan (catatan 5). **7 Des: kontainer naik sendiri**, be-1 menjadi pemilik jadwal 42 detik setelah boot dan mengirim pengingat ETA 07:00 WIB **satu kali** (be-2 tidak mengirim, Mailpit berisi 1 pesan); memori 150 MiB per node, 0 restart, tidak ada OOM |

### Temuan yang mengubah kit atau rencana
1. **Cadangan harian produksi tidak ada di NAS.** Cron di ECS-DB Zona A (`15 3 * * *`, `REQUIRE_MOUNT=0`) menulis ke `/opt/klip-db/backups` di disk lokal host yang sama dengan aplikasi (31 dump, ~4,6 GB, 182 MB per dump). `dev/KLIP/` di NAS hanya berisi unggahan. Akibatnya salinan dilakukan dengan `scp` dari Zona A lalu `copy-db.sh --from-dump`. **Risiko di luar pilot:** bila disk itu rusak, aplikasi dan cadangannya hilang bersama. Cron sebaiknya menulis ke NAS atau menyalin dump ke sana.
2. **Klien PostgreSQL harus versi 18** (server 18.6). `pg_restore` host yang lebih tua menolak dump (`unsupported version (1.16)`). `_pg.sh` kini memilih kontainer `postgres:18-alpine` bila alat host lebih lama.
3. **`release.sh` tidak bisa dijalankan dua kali** selama kontainer pilot hidup: `preflight.sh` menganggap port 15051, 15052, 18025 dan subnet 192.168.251.0/24 bentrok dengan kontainer pilot sendiri. Diperbaiki di `preflight.sh` (kontainer `klip-pilot-*` dan jaringan `klip-pilot_klip-pilot` dikecualikan); belum di-commit. Sampai itu, pasang ulang dengan `docker compose -p klip-pilot ... up -d --no-build --no-deps --force-recreate backend-N`.
4. **`docker start` tidak memakai `pilot.env` yang baru.** Kontainer yang dinyalakan ulang membawa lingkungan lamanya; hanya `--force-recreate` membaca ulang. Itu sebabnya be-2 masih membawa jadwal sementara setelah be-1 bersih.
5. **Kontainer `unless-stopped` yang dihentikan dengan perintah eksplisit sebelum pemeliharaan tidak menyala lagi sendiri** setelah host hidup (4 Des). Pada reboot biasa tanpa perintah stop kontainer naik sendiri (7 Des). Pada produksi: bila ada yang menghentikan kontainer sebelum pemeliharaan, nyalakan dengan tangan dan masukkan ke daftar pemeriksaan pasca-pemeliharaan.
6. Host Zone B bukan kosong: sekitar 28 kontainer klon aplikasi lain dan `/mnt/synology-apps` ter-mount. Pilot tidak menyentuhnya, tetapi infra perlu tahu bahwa klon bisa menjalankan pekerjaan terjadwal terhadap sumber produksi.

7. **Keepalive nginx dan Node tidak selaras** (ditemukan 2026-12-07 saat mengecek pedoman v4; **dipasang dan terukur di Zone B 2026-12-07**: be-1 dan be-2 menutup koneksi idle setelah 65,0 detik, nginx FE memuat `keepalive_timeout 10s`/`4s`). Node menutup koneksi idle setelah 5 detik (+1 detik buffer), nginx menahan koneksi upstream 60 detik. Permintaan yang ditulis nginx ke koneksi yang baru saja ditutup Node gagal; GET dicoba ulang di node lain, POST (simpan) **tidak**. Perbaikan: `HTTP_KEEPALIVE_TIMEOUT_MS=65000` pada backend (`backend/src/utils/httpKeepAlive.ts`, dipasang di `server.ts`; tanpa setelan perilaku lama) dan `keepalive_timeout 10s` (backend) / `4s` (frontend) pada upstream di `docs/nginx/klip-ha.conf.template`. Uji unit lulus (6/6, termasuk server HTTP sungguhan). Ukur di host: `node docs/scripts/ha-keepalive-check.cjs --url=http://127.0.0.1:15051` harus PASS pada 65 detik pada Node 20 (tanpa setelan: 5 sampai 6 detik). Pasang di Zone B dengan `release.sh be ha` lalu `release.sh fe ha` (kode baru, jadi image dibangun ulang).

### Yang belum dibuktikan oleh pilot
(a) frontend Zona A salinan (172.28.85.50) dengan nginx HA menghadap kedua backend pilot; (b) backend salinan Zona A (172.28.85.51, alamat dari infra 2026-12-07, belum diperiksa) dan jalur ALB. Juga belum: unggahan berkas lintas node (butuh folder NAS khusus pilot), cache halaman per node (Redis belum dibangun), dan akses UI dari PC lewat jaringan kantor.

## 0b. Pembaruan 2026-12-03 (sore): lingkungan uji = pilot salinan produksi, bukan SIT

**Informasi dari admin infra (disampaikan Ryan):** uji tidak memakai SIT, tetapi **salinan produksi Zona A**, sehingga perlu **satu lingkungan lagi**. Itu persis "Zone B pilot recipe" Guideline v4, dan kitnya sudah ada di `deploy/zone-b-pilot/` (README di sana berisi langkah dan daftar "siapa menyediakan apa"). **Bagian 0a di bawah digantikan untuk Fase 2 sampai 5**; Fase 1 terhadap SIT tetap sah sebagai bukti dua node (lihat 0a, tidak diulang).

**Asumsi yang perlu dikonfirmasi [konfirmasi]:** "pindah ke Zone A" saya baca sebagai *sumber data* (salinan Zona A), sedangkan host uji tetap `172.28.96.50` (frontend) dan `172.28.96.51` (backend). Bila admin sebenarnya menyiapkan **host baru di Zona A**, hanya alamat di `pilot.env` (`PILOT_BE_BIND`, `PILOT_BACKEND_A/B`, `FRONTEND_URL`) dan jalur jaringan yang berubah; skripnya sama. Yang perlu dijawab admin: (1) apakah salinan produksi **sudah dibuat** (di instance mana, nama database) atau kita yang membuatnya dengan `copy-db.sh`; (2) host uji yang mana.

**Yang berubah dibanding 0a:**

| | 0a (SIT) | 0b (pilot) |
|---|---|---|
| Database | `klip_db` milik SIT, dipakai bersama SIT | `klip_pilot` sendiri di RDS staging, hasil salinan produksi; SIT tidak disentuh |
| Node | backend SIT + backend Zone B | dua backend pilot (`klip-pilot-be-1/2`) di host `172.28.96.51`, FE + nginx di `172.28.96.50` |
| Pengaturan | `.env` SIT disalin ke `/opt/klip` | `/opt/klip-pilot/pilot.env` dengan rahasia baru; `/opt/klip` tidak dipakai |
| Surat, SSO, integrasi, impor SAP | ikut SIT | semua mati; surat ke Mailpit; login dengan kata sandi lokal |
| Uploads | volume Docker SIT (tidak bisa dibagi) | volume Docker pilot atau satu folder NAS khusus pilot, dibagi kedua backend |
| Frontend ke SIT backend | tidak terjangkau (port 5001 diblokir) | tidak diperlukan: nginx pilot menyebar `/api` dan `/auth` ke kedua backend pilot |

**Tindakan:**
- **Batalkan** langkah "pasang `.env` SIT di host frontend Zone B dan deploy frontend". Frontend pilot dibangun oleh `release.sh fe ha` dengan `BACKEND_INTERNAL_URL` kosong dan nginx sebagai pembagi. `zone-b-nginx-test-vhost.sh` tidak dipakai lagi (tetap di repo).
- **Hentikan node Fase 1** sebelum pilot: `docker update --restart=no klip-backend && docker stop klip-backend` di `172.28.96.51`. Preflight pilot menolaknya selama masih hidup. Berkas `.env` SIT di `/opt/klip` dan `*.prod-clone` dibiarkan; tidak ada yang dipulihkan.
- `docs/HA-ZONE-B-ENV-GUIDE.md` dan `zone-b-install-sit-env.sh` hanya untuk Fase 1 (sudah dijalankan). Tidak ada yang perlu dijalankan lagi darinya.

**Temuan dari kode yang mengubah kit (tidak terlihat dari dokumen PM):**
1. Pengaturan integrasi yang disimpan ADMIN ada di tabel `integration_settings` dan **menimpa `.env`** [kode: `integrations/settingsStore.ts`, `replaceIntegrationOverrides`]. Salinan produksi membawa `DHM_ENABLED`, `DHM_BASE_URL`, `JPS_*`, `KMAPS_WEBHOOK_URL`, `EMAIL_*` milik produksi, jadi `DHM_ENABLED=false` di `pilot.env` saja **tidak cukup**. `copy-db.sh` kini menghapus baris itu, mengosongkan sesi dan tautan sekali pakai, dan menutup antrean webhook KMAPS; `preflight.sh` gagal bila `integration_settings` masih berisi baris.
2. `pg_restore --exit-on-error` yang lama akan berhenti pada galat jinak (`transaction_timeout`, `must be owner of extension`). Kini galat jinak didaftar dan diabaikan, galat lain menghentikan skrip dan menyebut cara memperbaiki izin ekstensi (`pgcrypto`, `uuid-ossp`, `pg_trgm`).
3. Host Zone B belum tentu punya `psql`/`pg_dump`: skrip memakai `postgres:<PG_CLIENT_TAG>` lewat Docker (`_pg.sh`). Kata sandi produksi lewat prompt tersembunyi, bukan variabel lingkungan.
4. `DB_POOL_MAX` bawaan 40 per node = 80 koneksi pada RDS staging yang dipakai bersama; `pilot.env.example` kini menetapkan 10 (angka PM dan contoh Guideline v4).
5. Cek "folder produksi tidak boleh terlihat" selalu gagal di host ini (seluruh `APPs` ter-mount). Kini bisa diakui dengan `PILOT_ACK_PROD_SHARE_VISIBLE=1`; yang terbaik infra melepas mount itu dari host Zone B.
6. Login: pengguna SSO tetap punya `password_hash`, tetapi tidak ada yang tahu kata sandinya. `set-local-password.sh <email>` memberi satu akun kata sandi lokal (setara `set-local-password.js` di PM).

**Pembanding: aplikasi PM Dashboard** (`dwsitproject-hub/Project-Management-V2.0`, branch `SIT`, `docs/ZONE-B-PILOT.md`, `docs/HA-READINESS.md`, dibaca 2026-12-03). Sudah menjalankan pilot yang sama bentuknya; yang berbeda atau bisa ditiru:

| Hal | PM | KLIP |
|---|---|---|
| Data uji | salinan produksi di `pm_pilot` pada RDS staging (`pgm-d9jx9o06qae8gf3h`, instance yang sama dengan SIT KLIP); `copy-db.sh` juga mengosongkan antrean email dan mematikan API client | sama (`klip_pilot`), ditambah langkah aman di atas karena KLIP punya lebih banyak pengait keluar |
| Bentuk uji | 2 kontainer API di satu host BE (13000/13001), FE nginx menyebar `/api/` | sama (15051/15052), plus `/auth/` |
| Sesi dan cache | token JWT tanpa sesi; cache disinkronkan dengan nomor versi `storeMeta` | sesi di Postgres (`http_sessions`); cache lewat `pg_notify` |
| Job | antrean email dengan `FOR UPDATE SKIP LOCKED`; timer yang tak berguna dihapus | satu pemimpin jadwal lewat advisory lock |
| Uploads | `UPLOADS_REQUIRE_NETWORK_FS=true`: backend menolak lalu lintas (`/health/ready` 503) bila folder bukan mount jaringan | KLIP punya `UPLOADS_REQUIRE_MARKER` untuk produksi, **dimatikan di pilot**: folder NAS pilot yang gagal ter-mount tidak terdeteksi (Docker membuat folder lokal kosong). Bila pilot memakai folder NAS, cek `findmnt` sebelum rilis |
| Redis | tidak dipakai (aturan R6, "jangan ditambah") | direncanakan (keputusan Ryan); desain di `HA-REDIS-CACHE-DESIGN.md` |
| Kolam DB | `PG_POOL_MAX=10` | `DB_POOL_MAX=10` di pilot |
| Alamat | nama DNS untuk upstream (aturan R8, tanpa IP 172.28) | IP privat selama uji; nama DNS menunggu D3 |
| Dokumen | tabel "Siapa menyediakan apa" dan "Aturan jaringan" di awal, pemeriksaan pilot bernomor dengan hasil yang diharapkan, tes putus koneksi DB (`pg_terminate_backend`) | ditambahkan ke README kit |
| Catatan versi | HA-READINESS.md memetakan "Gap Analysis v2 (25 Nov)": R3 berbunyi ALB mengirim `/api/*` ke API Gateway | KLIP memetakan v3/v4: `/api/*` lewat ALB, API Gateway hanya sistem luar. **Panduan v2 dan v4 tidak sama**; pastikan ke infra mana yang berlaku untuk KLIP |

**Apa yang benar-benar butuh infra (analisis 2026-12-03, atas permintaan Ryan: kerjakan sendiri dulu).** Pola PM menunjukkan pembuat pilot membuat database pilotnya sendiri lewat DMS; yang diminta ke infra hanya whitelist RDS dan jalur jaringan. Untuk KLIP hampir semuanya bisa dikerjakan sendiri:

| Butuh | Hasil analisis |
|---|---|
| Database, role, ekstensi di RDS staging | **Dikerjakan sendiri** dengan `provision-pilot-db.sh check` lalu `create`, memakai akun SIT di host yang sudah terhubung. Diuji pada PostgreSQL 16 sungguhan dengan akun tanpa hak superuser (hanya `CREATEDB` dan `CREATEROLE`). Yang tidak bisa diuji: apakah akun SIT KLIP punya hak itu; `check` yang menjawabnya |
| Whitelist host backend Zone B ke RDS staging | Sudah beres: backend fase 1 berjalan di sana terhadap instance yang sama |
| Whitelist RDS **produksi** untuk salinan | **Tidak perlu.** Produksi sudah membuat cadangan harian `klip_<waktu>.dump` (`backup-daily.sh`, `pg_dump -Fc`, divalidasi sebelum diberi nama final) ke `dev/KLIP/BACKUP` di NAS, yang terlihat dari host Zone B. `copy-db.sh --from-latest-backup` memulihkan dari berkas itu: tanpa akses ke database produksi, tanpa kata sandi produksi, tanpa beban di produksi. Syarat: berkas terbaru ada dan segar (cek `ls -lh` pada folder itu). Mode baca-langsung tetap ada |
| Jalur frontend ke backend | Sudah terbuka (`Connection refused` dari host frontend ke 15051 dan 15052) |
| Subnet dan port | Diperiksa langsung pada kedua host (bebas); pendaftaran di register infra adalah pemberitahuan, bukan syarat teknis |
| Folder NAS produksi terlihat di host | Bukan syarat: `PILOT_ACK_PROD_SHARE_VISIBLE=1`; melepas mount tetap perbaikan terbaik, dan itu satu-satunya permintaan yang pantas ke infra |
| Kantor/VPN ke `172.28.96.50:8083` | Dites dari PC; bila tertutup, terowongan SSH tanpa perubahan jaringan |

**Kit kini diuji pada PostgreSQL sungguhan** (14 sebagai "produksi" dengan seluruh 281 migrasi KLIP, 16 sebagai "staging"): provisioning, salinan langsung, salinan dari berkas cadangan, langkah pengaman, `set-local-password.sh`, dan semua penolakan. Uji itu menemukan tiga bug yang lolos dari alat tiruan dan sudah diperbaiki: verdict provisioning salah karena boolean `::text` bernilai `true` (bukan `t`); klien Docker `-i` menyambar jawaban prompt dari stdin; `psql` mencetak `UPDATE 0` sehingga `set-local-password.sh` melapor sukses palsu untuk email yang tidak ada. Yang masih belum diuji: Docker dan Next.js pada host Zone B untuk backend (frontend sudah), dan akun SIT sungguhan.

## 0a. Pembaruan 2026-12-03 (Ryan): uji Zone B dulu ke database SIT — **Fase 1 dijalankan; sisanya digantikan 0b**

SIT memakai **RDS Apsara sendiri**, bukan Postgres di kontainer backend [kode: `docker-compose.backend.remote-db.yml` mengosongkan `depends_on: postgres` dan menetapkan `DB_HOST`; `backend/.env.example` menyebut "SIT uses Aliyun RDS"]:

| Lingkungan | Instance RDS | Sumber |
|---|---|---|
| SIT | `pgm-d9jx9o06qae8gf3h` (`.pgsql.ap-southeast-5.rds.aliyuncs.com`) | compose remote-db, `.env.example`, `DEPLOY-PRODUCTION.md:65,289` |
| Produksi | `pgm-d9jn3khh0b3907w4` | `DEPLOY-PRODUCTION.md:9`, `preflight.sh:44` |

**Terkonfirmasi di host SIT (2026-12-03):** `docker exec klip-backend printenv DB_HOST` menjawab `pgm-d9jx9o06qae8gf3h.pgsql.ap-southeast-5.rds.aliyuncs.com`.

Akibat untuk rencana: **fase 1 sampai 4 dijalankan terhadap RDS SIT**, jadi aturan "tanpa migrasi" di bagian 0 tidak berlaku untuk uji (tetap berlaku sebelum disalin ke produksi). Hal yang harus identik dengan SIT, bukan produksi: `backend/.env` (salin dari backend SIT), folder Synology SIT (bukan folder produksi), SMTP, integrasi, dan pendaftaran redirect URI SSO Hub untuk host uji Zone B. Node A uji = backend SIT yang sudah ada; node B = backend Zone B. Pemimpin jadwal tetap di SIT sampai Fase 5. Yang tidak teruji dengan cara ini: failover RDS Apsara produksi (SIT bisa saja instance satu zona; tanyakan edisi dan zona instance SIT ke infra) dan beban produksi sebenarnya.

**Berkas dan folder pada SIT (diperiksa 2026-12-03):**
- `.env` backend SIT: `DB_NAME=klip_db`, `DB_HOST=pgm-d9jx9o06qae8gf3h...`, `KLIP_SAP_IMPORT_MOUNT=/mnt/synology-apps/dev/KLIP/import-data/logistics-report`. **SIT dan produksi membaca folder impor SAP yang sama, hanya-baca (`:ro`)**; hasil impor ditulis ke volume masing-masing [kode: komentar `docker-compose.backend.sap-share.yml`]. Jadi Zone B dengan `.env` SIT membaca folder yang sama dengan aman, dan tidak menulis ke sana.
- **SIT tidak memasang folder uploads Synology**: `docker-compose.backend.synology.yml` menyebut "SIT/local: do not attach this overlay... Keep Docker volume backend_uploads", dan `KLIP_UPLOAD_MOUNT` tidak diisi di `.env` SIT. Dokumen yang diunggah di SIT tersimpan di volume Docker lokal host backend SIT. **Dua node tidak bisa berbagi itu**: file yang diunggah lewat node A tidak ditemukan di node B ("File not found"), dan sebaliknya. Ini keputusan D2 dalam bentuk nyata. Produksi tidak punya masalah ini, karena produksi sudah memasang `/mnt/synology-apps/dev/KLIP` sebagai uploads dan kedua zona bisa memasang folder yang sama.
  - Fase 1 sampai 3: tidak ada uji unggah dan unduh dokumen di Zone B (tahap ini hanya API, sesi, cache, jadwal).
  - **Sebelum Fase 4 (ALB menyalurkan pengguna ke dua node)**: folder uji khusus di Synology (mis. `dev/KLIP-HA-TEST`, dibuat IT atau Ryan) dipasang sebagai uploads di backend SIT **dan** backend Zone B lewat `docker-compose.backend.synology.yml` dengan `KLIP_UPLOAD_MOUNT` ke folder itu; isi volume `backend_uploads` SIT disalin sekali. Tanpa itu penguji akan melihat "File not found" yang bukan kesalahan HA.

## 0. Aturan selama Zone B memakai RDS produksi

1. **Tidak ada migrasi baru di branch `ha`** sampai dibuktikan. Zone A masih menjalankan `main`; migrasi yang menghapus, mengganti nama, atau mengubah tipe kolom merusak Zone A. Bila terpaksa: hanya tambah (expand), dan Ryan memutuskan. Zone B selalu `SKIP_DB_MIGRATIONS=true`. Skrip deploy mencetak "NEW OR CHANGED MIGRATIONS" bila ada: berhenti di situ.
2. **Redis memakai awalan kunci `klip:` dan nomor database sendiri.** Satu endpoint Redis kemungkinan dipakai bersama aplikasi lain [konfirmasi].
3. **Setiap fase punya kriteria lulus dan jalan kembali.** Tidak lanjut ke fase berikutnya bila satu kriteria gagal.
4. **Fase yang menyentuh pengguna (3, 4, 5) di luar jam kerja**, dan Ryan hadir.
5. **Rahasia dan kunci identik di Zone A dan B** (hanya dibandingkan lewat sidik jari, tidak dicetak): `JWT_SECRET`, `SESSION_SECRET`, `INTEGRATION_SECRETS_KEY`.

## 1. Topologi yang dituju [dokumen infra, bagian 1-3 HA-ALB-APIGW-KLIP-CONFIG.md]

```
User -> WAF -> ALB (server group "klip-web", port nginx FE, HEAD /health, Host klip.kpndomain.com)
                |-- ECS-App        172.28.80.50  (Zone A, nginx host + Next.js :3001)
                |-- ZoneB-ECS-App  172.28.96.50  (Zone B, nginx host + Next.js :3001)
nginx FE: /api/ dan /auth/ -> upstream klip_backend = BE Zone A (172.28.80.51:5001) + BE Zone B (172.28.96.51:5001)
BE: tidak dibuka ke ALB. Database: satu endpoint Apsara. Redis: satu endpoint (nanti).
```
ALB hanya ke frontend. Setiap nginx FE meneruskan `/api` ke **kedua** backend, jadi satu BE mati tidak terlihat pengguna.

Alamat dari daftar server infra (tangkapan layar 2026-12-03; **Zone B berubah dari 172.31.96.x ke 172.28.96.x**):

| Peran | Alamat |
|---|---|
| ECS-App (FE Zone A) | `172.28.80.50`, publik `147.139.176.70` |
| ECS-DB (BE Zone A) | `172.28.80.51`, publik `8.215.56.98` |
| ZoneB-ECS-App (FE Zone B) | `172.28.96.50` |
| ZoneB-ECS-DB (BE Zone B) | `172.28.96.51` |
| ALB lokal Zone A / B | `172.28.92.68` / `172.28.103.207` |
| ALB internet Zone A / B | `172.28.92.71` / `172.28.103.210` |
| MCP Gateway | `172.28.80.123` |
| RDS produksi | `pgm-d9jn3khh0b3907w4.pgsql.ap-southeast-5.rds.aliyuncs.com` |
| Redis | `r-d9j39gx2fzd2e2nixs.redis.ap-southeast-5.rds.aliyuncs.com` (port, kata sandi, TLS, edisi [infra]) |

`TRUSTED_PROXY_CIDR_A=172.28.80.0/20` mencakup ALB Zone A (92.x) dan `TRUSTED_PROXY_CIDR_B=172.28.96.0/20` mencakup ALB Zone B (103.x). Rentang itu bersebelahan, tetapi tetap dua nilai di template.

## 2. Perbedaan Zone B dari Zone A yang membuat skrip deploy menolak berjalan [skrip]

| Skrip | Penolakan | Cara |
|---|---|---|
| `deploy-prod-backend.sh` | `hostname` harus `ECS-DB` | `DEPLOY_ALLOW_HOST=1` |
| `deploy-prod-backend.sh` | checkout harus di branch `$DEPLOY_BRANCH` ("production is not switched by a script") | di host Zone B: `git fetch origin ha && git checkout ha` **sekali**, lalu `DEPLOY_BRANCH=ha` |
| keduanya | `.env` harus ada; `DB_HOST` tidak boleh kosong (bila kosong jatuh ke `klip-postgres`) | isi `/opt/klip/.env` |
| `docker-compose.backend.remote-db.yml` | nilai bawaan `DB_HOST` adalah RDS **SIT** | set `DB_HOST` eksplisit di `/opt/klip/.env`: RDS SIT selama uji (bagian 0a), RDS produksi setelahnya; cocokkan dengan node A |
| backend | folder SAP, uploads, claim dibaca dari mount Synology; tanpa itu skrip berhenti | mount sama dengan Zone A, atau `DEPLOY_WITHOUT_SHARE=1` pada Fase 1 saja |

**Selama uji terhadap database SIT (bagian 0a), pakai `deploy-sit.sh`, bukan skrip produksi.** Skrip SIT memasang overlay `remote-db`, memasang folder SAP hanya bila ada di host, **tidak** memasang folder uploads Synology, tidak menolak nama host, dan berpindah ke `DEPLOY_BRANCH` sendiri (`git checkout`). Skrip produksi akan berhenti karena `/mnt/synology/dev/KLIP` tidak ada di Zone B, dan bila ada akan memasang folder uploads produksi.

Sebelum menjalankan apa pun di Zone B, pastikan `.env` bukan klon produksi (harus mencetak `SIT-ENV-OK`):
```bash
cd /opt/klip && grep -q '^DB_HOST=pgm-d9jx9o06qae8gf3h' .env && grep -q '^DB_HOST=pgm-d9jx9o06qae8gf3h' backend/.env && echo SIT-ENV-OK || echo "STOP: .env bukan SIT"
```
Backend Zone B (172.28.96.51):
```bash
cd /opt/klip && DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh backend
```
Frontend Zone B (172.28.96.50):
```bash
cd /opt/klip && DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh frontend
```
Skrip produksi (`deploy-prod-backend.sh` dengan `DEPLOY_ALLOW_HOST=1`, `deploy-prod-frontend.sh`) dipakai hanya pada cutover ke RDS produksi.

## 3. Fase

### Fase 0: persiapan (tidak ada pengguna terdampak)
- [ ] Commit label node dan dokumen ini ke `ha` (menunggu perintah Ryan).
- [ ] Infra: Zone B dikosongkan dari klon lain (catatan v4), rute 172.28.96.0/20 dari kantor dan dari ECS-DB ada, **tidak ada Docker bridge yang memakai rentang 172.28.x pada host Zone B** (alamat Zone B berubah pada 2026-12-03 dari 172.31.96.x ke 172.28.96.x; bridge Docker bawaan bisa mengambil `172.28.0.0/16` dan menyembunyikan seluruh VPC dari host, seperti kasus 172.31 di ECS-DB dan 172.30 ke NAS). Cek: `ip route | grep 172.28` dan `docker network ls -q | xargs docker network inspect --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}'`.
- [x] Rute NAS di host backend Zone B (172.28.96.51), diperiksa 2026-12-03: bridge Docker aktif di `172.30.0.0/16` (klon TAS/DHM), tetapi `/etc/netplan/60-klip-nas-route.yaml` (rute `172.30.1.94/32`) dan `61-office-via-gateway.yaml` (rute `172.30.1.0/24` sampai `/17` lewat `172.28.111.253`) membuat NAS dan jaringan kantor tetap lewat `eth0`; hanya `172.30.0.0/24` tinggal di bridge. Permanen (netplan). `NAS-OK`, `RDS-SIT-OK`. Host ini juga menjalankan sekitar 28 kontainer klon aplikasi lain dan seluruh share `APPs` ter-mount di `/mnt/synology-apps` (folder produksi KLIP terlihat): `.env` Zone B wajib menunjuk folder SIT.
- [ ] Zone B bisa menjangkau: endpoint RDS (port 5432), Synology `172.30.1.94` (folder SIT selama uji), relay SMTP, internet keluar (Anthropic API).
- [ ] **`.env` Zone B saat ini adalah klon PRODUKSI** (diperiksa 2026-12-03 di 172.28.96.51): `/opt/klip/.env` dan `backend/.env` berisi `DB_HOST=pgm-d9jn3khh0b3907w4...` (RDS produksi), `KLIP_ENV=prod`, `KLIP_UPLOAD_MOUNT=/mnt/synology-apps/dev/KLIP`; `backend/.env` juga masih memuat `KLIP_SAP_IMPORT_MOUNT` lama (`/mnt/synology/dev/KLIP/IMPORT DATA/LOGISTICS REPORT`) yang berbeda dari `.env`. `/opt/klip` di `main` cc01b769 (lebih lama dari origin/main). Selama uji SIT, **kedua berkas diganti dengan milik backend SIT** (simpan yang lama sebagai `*.prod-clone`, jangan dihapus), dan **backend tidak boleh dijalankan sebelum itu** (mengarah ke database dan folder produksi).
- [ ] **Pasang `.env` SIT di Zone B dengan `docs/scripts/zone-b-install-sit-env.sh`** (panduan langkah demi langkah: `docs/HA-ZONE-B-ENV-GUIDE.md`). Skrip menolak berjalan di host selain Zone B, memeriksa bahwa berkas berasal dari SIT (bukan RDS produksi, bukan `KLIP_ENV=prod`), menyimpan berkas lama sebagai `*.before-sit-<waktu>`, dan menambahkan pengaturan Zone B ke `backend/.env`:
  ```
  KLIP_NODE_NAME=klip-be-b
  SCHEDULER_ENABLED=false          # node pasif, sampai Fase 5
  SKIP_DB_MIGRATIONS=true
  TRUST_PROXY=1
  SAP_STARTUP_STALE_MINUTES=30     # juga di node A saat cutover
  BACKEND_API_ONLY=true
  ```
  Tidak diatur oleh skrip, dengan alasan: `SESSION_STORE` (bawaan kode = Postgres, yang dibutuhkan dua node; SIT tidak menyetelnya), `SHUTDOWN_DRAIN_MS`/`SHUTDOWN_FORCE_MS` (compose backend belum punya `stop_grace_period`, sedangkan bawaan Docker memotong di 10 detik, jadi nilai 3000/20000 akan terpotong; ditambahkan bersama `stop_grace_period: 30s` pada saat cutover), `DB_POOL_MAX` (menunggu angka `max_connections`, lihat butir berikut).
  Di node A (backend SIT, lalu `ECS-DB`) tambahkan `KLIP_NODE_NAME=klip-be-a` saja, saat deploy berikutnya.
- [ ] **Anggaran koneksi:** RDS dipakai 18 aplikasi. Hitung `max_connections` dikurangi pemakaian sekarang (`diag-ha-state.cjs` bagian 5), lalu tentukan `DB_POOL_MAX` per node. Dua node dengan 40 = 80 koneksi.
- [ ] Bandingkan sidik jari rahasia antar zona: `printf %s "$JWT_SECRET" | sha256sum | cut -c1-12` di kedua host harus sama (tulis nilai tidak, hanya sidik jari).
- Kembali: tidak ada yang berubah di produksi.

### Fase 1: backend Zone B hidup, tanpa trafik
- Deploy backend Zone B (perintah bagian 2). Ketahui: **pemanas cache halaman berjalan di SEMUA node dan tidak punya saklar** [kode `server.ts` sekitar baris 348 dan 439]. Boot Zone B memanaskan cache Shipments, Shipping Performance, Oil Loss, Trucking terhadap RDS produksi, satu per satu. Jalankan di luar jam kerja dan pantau CPU dan koneksi RDS.
- Kriteria lulus:
  - [ ] skrip deploy: semua `[ OK ]`, termasuk "uploads are on Synology" dan "no migration errors this boot" (`SKIP_DB_MIGRATIONS` menghilangkan migrasi; skrip tidak gagal karenanya).
  - [ ] `curl -s http://172.28.96.51:5001/health/ready` = 200; `/health/live` = 200; `/api-docs/` = 404.
  - [ ] `diag-ha-state.cjs` (dijalankan di salah satu node) menunjukkan **1 pemimpin jadwal (alamat Zone A)** dan **2 pendengar cache**. Bila pemimpin berpindah ke Zone B, hentikan: `SCHEDULER_ENABLED=false` tidak bekerja.
  - [ ] Log Zone B berlabel `node: klip-be-b`.
  - [ ] RDS: koneksi total di bawah batas; tidak ada lonjakan CPU yang bertahan setelah pemanas selesai.
- Kembali: `docker stop klip-backend` di Zone B.

### Fase 2: frontend dan nginx Zone B, diuji lewat IP internal
- Deploy frontend Zone B. Pasang vhost nginx dari `docs/nginx/klip-ha.conf.template` (isi `${...}`: `BACKEND_A=172.28.80.51:5001`, `BACKEND_B=172.28.96.51:5001`, `FRONTEND_UPSTREAM=127.0.0.1:3001`, `KLIP_SERVER_NAME`, `TRUSTED_PROXY_CIDR_A/B`). Nama DNS untuk kedua BE menunggu keputusan D3; sementara IP privat [konfirmasi].
- Kriteria lulus (dari mesin dalam jaringan, dengan header `Host: klip.kpndomain.com`):
  - [ ] `curl -sI -H 'Host: klip.kpndomain.com' http://172.28.96.50/health` = 200.
  - [ ] Login pengguna uji lewat nginx Zone B berhasil; halaman Shipments terbuka; ekspor kecil berhasil.
  - [ ] Hentikan BE Zone A sebentar? **Tidak di Fase ini.** Failover diuji di Fase 5.
- **Catatan alat:** `docs/scripts/ha-check.cjs` menolak host yang mengandung `kpndomain.com`, `172.28.80.`, `147.139.`, `8.215.` (untuk pilot terisolasi). Untuk Zone B produksi perlu saklar eksplisit di branch `ha`; belum ditulis [belum ada].
- Kembali: hentikan frontend Zone B; ALB belum menunjuknya.

### Fase 3: sesi di Postgres (SEMUA pengguna login ulang sekali)
- Di luar jam kerja. Hapus `SESSION_STORE=memory` dari `backend/.env` **Zone A dan B**, deploy ulang kedua backend satu per satu. Migration 276 (tabel `http_sessions`) sudah ada di `main`; periksa tabel sebelum:
  `select count(*) from http_sessions;`
- Kriteria lulus:
  - [ ] Login di nginx Zone A, lalu buka sesi yang sama (cookie sama) lewat nginx Zone B: tetap login.
  - [ ] `diag-ha-state.cjs` bagian sesi: `http_sessions` > 0.
  - [ ] Login SSO Hub (`/auth/oidc/callback`) selesai tanpa gagal di kedua node; cookie terpasang (`SESSION_COOKIE_SECURE`, `TRUST_PROXY` benar).
- Kembali: pasang kembali `SESSION_STORE=memory` di kedua node (semua login ulang lagi).

### Fase 4: ALB, bobot kecil
- Infra menambahkan ZoneB-ECS-App ke server group `klip-web` dengan **bobot kecil dulu** (misalnya 10 dari 110), lalu 50:50 setelah log bersih.
- Kriteria lulus per tahap (15-30 menit pemantauan):
  - [ ] Log berlabel node menunjukkan trafik di kedua node; tidak ada lonjakan 5xx; tidak ada logout acak.
  - [ ] Timeout ALB: ekspor Excel besar, unggahan 50 MB, cold load Shipping Performance lewat ALB selesai tanpa 504 (idle timeout dan batas body ALB [konfirmasi infra]).
  - [ ] Edit di node A terlihat di node B tanpa menunggu TTL (sinyal cache `pg_notify`).
  - [ ] Pemimpin jadwal masih satu.
- Kembali: bobot Zone B 0 (tunggu ~10 detik), tidak ada kehilangan data.

### Fase 5: failover dan "matikan Zone A"
- Prasyarat: jawaban infra bahwa Primary dan Secondary RDS ada di zona berbeda (pertanyaan 2 di `HA-ALIBABA-APP-READINESS.md`), Redis ditangani sama, rencana kembali tertulis.
- Urutan, masing-masing diukur:
  1. `SCHEDULER_ENABLED=true` di Zone B (siap menjadi pemimpin). Deploy ulang node B.
  2. Hentikan backend Zone A (`docker stop klip-backend`): dalam ~15 detik Zone B menjadi pemimpin (log "Scheduler leader: this node now runs the schedules"). **Ukur beban RDS dan lama sampai halaman cepat kembali**: node baru menjalankan ulang tugas boot berat (butir 1 di bagian 9 dokumen readiness).
  3. Nyalakan kembali Zone A; pemimpin tetap di Zone B (tidak berebut).
  4. Hentikan frontend Zone A (nginx + Next.js): ALB mengeluarkannya dalam 2 x interval health check; pengguna tidak melihat kegagalan.
  5. Uji failover RDS Apsara terencana (infra): ukur berapa detik request gagal; `runPoolQueryWithRetry` mencoba 3 kali [kode, jeda belum dibaca] dan jendela failover bisa lebih lama.
  6. Matikan Zone A penuh.
- Kriteria lulus: tidak ada data hilang, tidak ada email atau impor ganda (cek `sap_data_imports`, log email), kegagalan terlihat pengguna hanya dalam jendela failover RDS yang sudah diukur.
- Kembali: nyalakan Zone A, bobot ALB 50:50.

## 4. Sesudah mapan: menyalin ke Zone A
Branch `ha` digabung ke `SIT`, lalu `main` dengan alur biasa (worktree `Klip-tmp-release`), dan Zone A deploy lewat skrip biasa. Zone B sudah menjalankan kode yang sama.

## 5. Yang masih menunggu infra atau keputusan
Letak Primary dan Secondary RDS; D3 (nama BE); idle timeout dan batas body ALB; rentang sumber ALB untuk `TRUSTED_PROXY_CIDR`; allowlist IP keluar Zone B untuk JPS/DHM/KMAPS/SMTP; jalur Zone B ke Synology; endpoint dan kebijakan Redis (lihat `HA-REDIS-CACHE-DESIGN.md`); apakah KMAPS tetap memanggil `172.28.80.51:5001` (melewati ALB).
