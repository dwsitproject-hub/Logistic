# KLIP di belakang Load Balancer: kesiapan sisi aplikasi (HA Alibaba Cloud)

Dibuat 2026-11-24, dari rapat dengan tim infra (Sisnet, Pak Rian, Ade) dan pemindaian kode backend. **Status 2026-12-01: panduan v3 dari tim infra sudah dibaca dan sisi aplikasi sudah dikerjakan (bagian 7 dan 8); belum di-commit dan belum di-deploy.** Bagian 1 sampai 6 adalah analisis awal 24 Nov dan dibiarkan apa adanya.

Tanda di dokumen ini: **[kode]** = terbukti dari kode, **[gambar]** = terbaca dari tangkapan layar rapat, **[dugaan]** = kesimpulan saya yang belum dikonfirmasi.

---

## 1. Apa yang sedang dibangun (dari tiga tangkapan layar)

### Topologi (draw.io "Topology Energi Up")
- Jalur masuk: **User → WAF** (satpam, menyaring serangan) → dua jalur: *Website Traffic* ke **ALB** (membagi pengunjung ke beberapa server) dan *API Traffic* ke **API Gateway**. [gambar]
- Di dalam **VPC** (jaringan privat di Alibaba): **Production** terdiri dari **Jakarta Zone A** dan **Zone B** (masing-masing Frontend dan Backend), **Redis** (Master dan Replica), **ApsaraDB PostgreSQL High Availability Edition** (Primary dan Secondary). [gambar]
- **Disaster Recovery di Jakarta Zone C**: Frontend, Backend, satu PostgreSQL. Data disalin dengan **Data Transmission Service (DTS)** dan **Cloud Backup**. [gambar]
- **Staging** terpisah di bawah. [gambar]

### CHR dan jaringan ke kantor
- **CHR** = Cloud Hosted Router (MikroTik versi virtual) di Alibaba Jakarta. Ia membuat **terowongan IP** ke router kantor (HO). Lewat terowongan itu server cloud mengakses **Filestore/NAS** di HO (garis putus "file"). [gambar]
- **Cloudflare** memberi dua jawaban DNS: orang di HO dapat **IP Private** (lewat terowongan), orang luar dapat **IP Public (Proxied)** ke server ber-**EIP**. [gambar]
- Private IP Zone A `172.28.80.x/20`. **Zone B `172.31.96.0/20` ditulis "Belum Dipakai".** [gambar]
- Server SIT kita (`172.28.92.56` dan `.57`) berada di dalam `172.28.80.0/20`, dan nama host `iZ...Z` adalah pola ECS Alibaba. [dugaan: SIT ada di Zone A]
- NAS Synology di HO: `172.30.1.94`.

### Konsol ALB (Server Group)
- Grup **SG-APP-HA-Docker**, wilayah Jakarta. Dua backend: **APP-A2-AD** (Zone A, `10.10.1.11`) dan **APP-B2-AD** (Zone B, `10.10.2.11`), keduanya **port 8086**, **weight 100/100** (pembagian 50:50), status Added, di **VPC-AD**. [gambar]
- Port 8086 **bukan** port KLIP (KLIP memakai frontend 3001, backend 5001, COD 3002). [kode] Aplikasi di grup ini belum diketahui.

### Rencana infra (Excel "Timeline EnergiUp HA Alibaba Cloud", KPN; PIC Pak Rian, Support Sisnet, PIC Ade; progres 0% per 24 Nov)
| Tanggal | Tugas |
|---|---|
| 24-25 Nov | Provisioning ECS frontend dan backend di **Zone B** + deploy aplikasi |
| 26-27 Nov | Provisioning **Redis HA** + validasi konektivitas aplikasi |
| 30 Nov-1 Des | Provisioning dan konfigurasi **ALB** (Zone A/B) |
| 2-4 Des | **Cloud Native API Gateway** |
| 7-8 Des | Integrasi **WAF** untuk domain website/API |
| 9-11 Des | **Integration dan HA testing**, perbaikan issue, **Switch DNS** (Tim KPN dan Sisnet) |

---

## 2. Ketidakkonsistenan yang perlu dijawab infra
1. **Tiga rencana alamat jaringan**: `192.168.0.0/16` (topologi), `172.28.80.0/20` (diagram CHR), `10.10.1.x` / `10.10.2.x` pada **VPC-AD** (konsol ALB). Mana yang final? Menentukan apakah terowongan CHR ke HO dan NAS (`172.30.x`) tetap terjangkau.
2. **Primary dan Secondary PostgreSQL, serta Redis Master dan Replica, tergambar sama-sama di Zone A.** Kalau benar, gagalnya Zone A mematikan keduanya. Apakah salah satunya ada di zone lain?
3. **Aplikasi apa di port 8086**, dan apakah KLIP ikut dipindah ke grup ini?
4. **Konfigurasi Health Check** ALB (alamat, interval, timeout, batas gagal).
5. **Berapa lapis proxy** di depan aplikasi pada jalur akhir (Cloudflare, WAF, ALB, API Gateway)?
6. **Jaringan Docker server** harus menghindari rentang `172.28`, `172.30`, `172.31`. Pada Sep/Okt jaringan Docker di `172.30.0.0/16` pernah memutus rute ke NAS.
7. **DR Zone C**: siaga penuh atau hanya cadangan, siapa yang memutuskan pengalihan?
8. Kapan **Zone B** (`172.31.96.0/20`) mulai dipakai?

---

## 3. Penyesuaian aplikasi (hasil pemindaian kode)

> Prinsip: dua backend di belakang ALB berarti **semua yang tersimpan di memori satu server atau dijalankan oleh jadwal satu server berlaku dobel**.

### P0: harus siap sebelum backend Zone B dihidupkan (24-25 Nov)

**1. Jadwal berjalan dua kali.** [kode]
- `server.ts:306` memanggil `SchedulerService.initialize()` **tanpa saklar** (tidak ada env untuk mematikannya). `services/scheduler.service.ts` mendaftarkan: pengingat ETA 07:00, impor folder SAP 06:00-10:00, PO creators 06:30-10:30, sinkron DHM tiap 15 menit, sinkron JPS tiap 15 menit, refresh claim, impor claim, jadwal import terjadwal. Ditambah `startPartnerRefreshLoop()`, rebuild pre-planned, dan pembangunan ulang snapshot saat start (`server.ts` sekitar baris 320-350). Zone B hasil kloning akan menjalankan semuanya begitu menyala.
- **Sudah dilindungi kunci database** (aman dobel): penulisan impor SAP (`pg_advisory_xact_lock` per PO dan kontrak di `sapDataDistribution.service.ts`), ringkasan pipeline (`pipelineDailySummary.service.ts`), vessel (`masterVesselFromSap`, `registerVesselFromSap`), loop KMAPS (`partner/refresh.ts`, `partner/deliveries.ts` dengan `FOR UPDATE SKIP LOCKED`).
- **Tidak terlindungi** (dobel): email pengingat ETA (ke puluhan orang), sinkron JPS dan DHM (dua kali panggilan; submit JPS idempoten lewat `external_reference`, poll mengikuti `last_polled_at` di database), refresh dan impor claim (pengaman `running` hanya di memori), rebuild pre-planned, **rebuild snapshot Oil Loss** (pengaman `refreshInFlight` hanya di proses; usulan kunci advisory belum dibangun).
- **Perbaikan cepat:** env `SCHEDULER_ENABLED` per server (Zone B = false). Perkiraan 0,5 hari.
- **Perbaikan benar untuk HA:** pemimpin otomatis lewat `pg_try_advisory_lock` pada koneksi khusus. Satu server memegang jadwal, yang lain menunggu, dan bila pemegang mati kunci terlepas lalu server lain mengambil alih. Semua handler cron dan pekerjaan saat start dibungkus pemeriksaan "apakah saya pemimpin". Perkiraan 1 sampai 1,5 hari.
- **Sebelum saklar ada: minta infra tidak menyalakan backend Zone B.**

**2. Sesi login di memori satu server.** [kode]
- Autentikasi: `middleware/sessionAuth.ts` `resolveAuthenticatedUser` memeriksa **sesi dulu** (`req.session.userId`), baru token JWT `Authorization: Bearer`. Sesi dibuat oleh `middleware/session.ts` `createSessionMiddleware()` tanpa `store`, jadi **MemoryStore** (cookie `klip.sid`).
- **SSO (Hub OIDC)**: `controllers/oidc.controller.ts` menyimpan `oidcState`, `oidcNonce`, `oidcCodeVerifier` di sesi memori (baris 57-60 dan 115-122); setelah login `establishSession` mengisi `req.session.userId`. Dengan dua server, callback SSO bisa mendarat di server lain (state hilang, login gagal acak) dan permintaan setelah login bisa mendarat di server yang tidak mengenal sesi (401).
- Pengguna login lokal dengan token JWT lebih aman.
- **Cepat (infra, tanpa kode):** *sticky session* di ALB. **Benar:** penyimpanan sesi bersama (PostgreSQL atau Redis). Perkiraan 1 hari.
- Catatan koreksi: sebelumnya saya sempat menyebut login murni JWT. Itu tidak benar.

### P1: sebelum ALB aktif (30 Nov-1 Des)

**3. Cache di memori tiap server dan pembersihannya tidak menyebar.** [kode]
- Cache daftar (`shipmentList.service.ts` PAGE_CACHE, COUNT_CACHE, SUMMARY_CACHE, `shipmentListRowSetCache.ts`, cache hybrid, `ttlMemo`, `contract.controller.ts`, `latePerformance.service.ts`, dan lainnya) dibersihkan hanya di server yang menerima perubahan. Server lain menyajikan data lama sampai sejam.
- Titik pembersihannya sudah satu: `invalidateShipmentsListCache()` memanggil `invalidateRegisteredListCaches()` (registri `utils/listCacheRegistry.ts`). Cukup dibuat juga memicu `pg_notify`, dan setiap server `LISTEN` lalu membersihkan cache lokalnya. Tanpa Redis. Perkiraan 1-2 hari.

**4. Migrasi database berebut saat dua server start bersamaan.** [kode] `database/migrate.ts` tidak memakai kunci advisory. Perbaikan: kunci advisory di runner, ditambah deploy bergantian. Perkiraan 0,5 hari.

**5. IP pengunjung salah.** [kode] `middleware/session.ts` `configureTrustProxy` hanya `trust proxy = 1` (satu lapis). Jalur akhir Cloudflare, WAF, ALB (mungkin API Gateway) membuat IP di audit log (`req.ip`) dan pembatas laju (`express-rate-limit` memakai IP) menjadi IP proxy. Perlu jumlah lapis yang benar atau header Cloudflare. Perkiraan 0,5 hari.

**6. Health check.** [kode] Backend punya `/health` (dipakai skrip deploy). Saat start ia sempat lambat menjawab selama pemanasan cache (beberapa detik; sempat membuat pemeriksaan deploy SIT gagal palsu), dan saat rebuild snapshot Oil Loss (sekitar 5 menit) database sibuk. Perlu endpoint ringan (liveness) terpisah dari kesiapan, atau toleransi ALB yang cukup. Perkiraan 0,5 hari.

**7. Pembatas laju di memori.** [kode] Batas efektif menjadi dua kali lipat (per server). Dampak kecil, catat saja.

### Konfigurasi, bukan kode (cek di Zone B)
- **Mount Synology** (uploads, folder SAP, folder claim) harus ada di Zone B lewat overlay compose. Pada 12 Nov, compose tanpa overlay membuat semua dokumen "File not found" sekitar 70 menit (lihat memori `klip-prod-compose-needs-synology-overlay`).
- **Deploy**: skrip sekarang per host (`deploy-prod-backend.sh` di ECS-DB, `deploy-prod-frontend.sh` di ECS-App). Dengan dua server: jalankan di keduanya, bergantian, versi sama. Frontend dibangun dengan `NEXT_PUBLIC_*` yang sama. COD punya skrip sendiri.
- **Redis**: KLIP **tidak punya kode Redis** (tidak ada dependensi `redis` atau `ioredis`). Yang bisa divalidasi hanya koneksi, kecuali kita memutuskan memakainya. Saran: jangan dulu. Sesi, sinyal cache, dan pemimpin jadwal bisa lewat PostgreSQL.
- **WAF dan API Gateway**: webhook JPS (`/api/jps/webhooks`), API mitra KMAPS (`/api/partner/v1`), dan webhook DHM harus lolos tanpa mengubah isi (tanda tangan webhook dihitung dari isi).
- **KMAPS memanggil KLIP langsung ke IP privat backend** (`http://172.28.80.51:5001/api/partner/v1`, dites 2026-11-24 dari ECS-DB dan menjawab OK). Setelah ALB atau API Gateway berada di depan KLIP, alamat itu harus diganti ke alamat gerbang, kalau tidak KMAPS tetap menembak satu server dan melewati pembagian beban. Alamat webhook KLIP ke KMAPS juga perlu diperiksa.
- **SMTP**: dua server memakai konfigurasi yang sama (produksi 465 dengan TLS langsung); email dikirim dari server yang memegang jadwal.

---

## 4. Hubungan dengan timeline infra
| Tanggal infra | Yang harus siap dari aplikasi |
|---|---|
| 24-25 Nov (Zone B + deploy) | **#1 saklar jadwal** (sebelum backend menyala), mount Synology, skrip deploy per host |
| 26-27 Nov (Redis) | Keputusan: Redis dipakai untuk apa? (saran: belum) |
| 30 Nov-1 Des (ALB) | **#2 sticky session**, #5 IP pengunjung, #6 health check |
| 2-8 Des (API Gateway dan WAF) | Webhook JPS, KMAPS, DHM lolos WAF dan gateway |
| 9-11 Des (uji HA dan switch DNS) | Uji matikan satu server: pemimpin jadwal pindah (#1), cache (#3), sesi (#2) |

Perkiraan total pekerjaan aplikasi: **sekitar 5 sampai 6 hari kerja**, cukup sebelum uji HA 9 Des bila dimulai segera.

## 5. Keputusan yang masih terbuka
1. Mulai dari **#1 (saklar jadwal, lalu pemimpin otomatis)**? Mendesak karena tugas infra tanggal 24-25 Nov langsung menyentuhnya.
2. Pengguna produksi memakai **SSO (Hub)** atau login lokal? Menentukan seberapa parah #2 sebelum perbaikannya selesai.
3. **Redis**: dipakai atau tidak (saran: belum).
4. Jawaban infra untuk delapan pertanyaan di bagian 2.

## 6. Hal yang belum dibuktikan
- Apakah dua rebuild Oil Loss yang bersamaan benar-benar bentrok di database (kedua rebuild satu transaksi DELETE+INSERT).
- Bagaimana pembagian traffic ALB ke port 8086 berhubungan dengan KLIP.
- Aplikasi mana yang sebenarnya dilayani **SG-APP-HA-Docker**.

---

## 7. Panduan "HA, API GW, Redis & DRC, Application Team Guideline v3" (27 Nov) dan hubungannya dengan KLIP

Dokumen: `docs/HA_API_GW_Redis_DRC_Application_Team_Guideline_v3.pdf` (Jerry Pratama). KLIP dinilai **Blocked**, estimasi usaha **L (lebih dari 2 minggu)**. Alasannya sama dengan temuan 24 Nov: sesi di memori dan jadwal tanpa kunci. Aturan R1 sampai R10 dari panduan, dan statusnya untuk KLIP:

| Aturan | Isi | Status KLIP |
|---|---|---|
| R1 | Tidak ada aplikasi yang mengakhiri TLS; percaya header X-Forwarded hanya dari hop yang dikenal | `TRUST_PROXY` kini bisa jumlah hop atau daftar CIDR (bagian 8). **Jumlah hop final harus dijawab infra.** |
| R2 | Frontend sama di dua server, tanpa state | Frontend Next.js tidak menyimpan state. `BACKEND_INTERNAL_URL` ditanam saat build: mengganti alamat berarti build ulang. |
| R3 | Satu base path `/api`; ALB meneruskan `/api/*`; API Gateway hanya untuk sistem luar (kandidat KLIP: API mitra `backend/src/partner`) | Jalur `/api` sudah ada. Pemindahan dari proxy FE ke aturan ALB adalah pekerjaan infra. |
| R4 | Tidak ada sesi, cache, atau file di memori atau disk lokal | Sesi: selesai. Cache daftar: selesai. **File: menunggu keputusan penyimpanan bersama (D2).** |
| R5 | Setiap job memegang advisory lock | Selesai (bagian 8). |
| R6 | Redis | KLIP tidak memakai Redis. Sesi, sinyal cache, dan pemimpin jadwal lewat PostgreSQL. |
| R7 | PostgreSQL HA: sslmode=require, koneksi ulang, migrasi sekali | `DB_SSL` selesai; kunci migrasi selesai; koneksi ulang sudah ada (retry transien di `connection.ts`). |
| R8 | Tanpa IP tetap; Zone B = 172.31.96.x | Tidak ada IP tertanam di kode yang berjalan (hanya komentar dan teks bantuan). CORS dan redirect sudah dari env (`FRONTEND_URL`, `APP_PUBLIC_ORIGIN`, `CORS_EXTRA_ORIGINS`, `OIDC_REDIRECT_URI`). Yang tersisa ada di sisi infra: vhost host nginx dan `BACKEND_INTERNAL_URL`. |
| R9 | DR dimulai dari image + env saja | Sesi ada di database (ikut tersalin DTS). Pekerjaan awal berat (snapshot) hanya dijalankan pemimpin dan bisa dimatikan per node. |
| R10 | Staging memakai image dan nama env yang sama | Semua saklar baru ada di `backend/.env` dengan nama yang sama di semua lingkungan. |

Yang tidak dikerjakan di kode, dan alasannya:
- **Redis:** tidak diperlukan; lihat R6.
- **`container_name` dan port-bind ke IP host:** aturan itu untuk menjalankan dua salinan di satu host. Di sini tiap node adalah host sendiri, dan skrip deploy membaca nama `klip-backend`.
- **Migrasi sebagai job terpisah:** saklar `SKIP_DB_MIGRATIONS` sudah ada, tetapi mengubah cara deploy adalah keputusan Ryan dan infra. Kunci migrasi sudah mencegah tabrakan bila tetap dijalankan saat start.
- **Penyimpanan file bersama (D2):** menunggu keputusan NAS Alibaba atau OSS. Pemeriksaan marker `.klip-uploads-root` dipertahankan. Folder SAP dan claim tetap di Synology dan harus terjangkau dari Zone B lewat CHR (CHR di Zone B hanya standby).
- **Aplikasi COD (port 3002):** diperiksa 2026-12-09, lihat tabel bagian 9 butir 10 (sesi bersama, tanpa jadwal; bug logout-saat-502 ditemukan dan diperbaiki; file lintas zona belum diuji).

## 8. Yang sudah dibangun (2026-12-01, belum di-commit, belum di-deploy)

Semua aman dijalankan dengan **satu backend**: tanpa env tambahan perilakunya sama dengan sebelumnya, kecuali sesi login kini di database.

| # | Perubahan | Berkas | Saklar (semua opsional) |
|---|---|---|---|
| 1 | Pemimpin jadwal: semua cron hanya bekerja di node yang memegang advisory lock; pekerjaan saat boot yang menyentuh data bersama (pemulihan impor SAP, snapshot, pre-planned, refresh Claim) jalan sekali di pemimpin | `services/schedulerLeader.service.ts`, `scheduler.service.ts`, `server.ts` | `SCHEDULER_ENABLED=false` (node pasif), `SCHEDULER_LEADER_ELECTION=false` (kembali ke perilaku lama), `SCHEDULER_LEADER_RETRY_MS`, `SAP_STARTUP_STALE_MINUTES` |
| 2 | Sesi login di PostgreSQL (tabel `http_sessions`, migration 276); secret wajib di produksi | `middleware/pgSessionStore.ts`, `middleware/session.ts` | `SESSION_STORE=memory` |
| 3 | Kunci migrasi; saklar melewati migrasi saat container start | `database/migrationLock.ts`, `migrate.ts`, `docker-entrypoint.sh` | `SKIP_DB_MIGRATIONS=true` |
| 4 | `/health/live`, `/health/ready` (database, uploads di share, tidak sedang shutdown), penutupan halus saat SIGTERM | `utils/healthState.ts`, `server.ts` | `SHUTDOWN_DRAIN_MS`, `SHUTDOWN_FORCE_MS` |
| 5 | `TRUST_PROXY` jumlah hop atau CIDR; `DB_SSL`; koneksi khusus berlabel | `middleware/session.ts`, `database/connection.ts` | `TRUST_PROXY`, `DB_SSL`, `DB_SSL_CA_FILE` |
| 6 | Sinyal pembersihan cache antar node lewat `pg_notify` | `services/cacheSync.service.ts`, `cacheSyncWiring.ts`, `shipmentList.service.ts`, `truckingList.service.ts` | `CACHE_SYNC_ENABLED=false` |
| 7 | Skrip diagnostik read-only; daftar saklar di `backend/.env.example` | `docs/scripts/diag-ha-state.cjs` | — |

Yang tetap berjalan di SEMUA node, dengan alasan: pemanas cache halaman (memori tiap node), pemeriksaan folder SAP terbaca (mount tiap node), loop KMAPS (sudah terkunci di database).

### Yang perlu diketahui sebelum dua backend dinyalakan
- **Pemimpin yang mati mendadak** (host mati, jaringan putus): kunci dilepas setelah database mendeteksi koneksi putus. Bila prosesnya mati normal, kunci lepas seketika. Bila hostnya hilang tanpa menutup koneksi, penggantian bisa menunggu keepalive TCP di sisi server database. `diag-ha-state.cjs` menunjukkan pemimpin saat ini.
- **Impor SAP manual di node lain:** unggahan berjalan di proses tempat permintaan mendarat. Node yang mulai memimpin menandai impor 'processing' yang lebih tua dari `SAP_STARTUP_STALE_MINUTES` sebagai gagal. Dengan dua backend **set 30** (default 1 hanya benar untuk satu backend).
- **Rebuild snapshot setelah edit** masih berjalan di node tempat edit terjadi. Dua edit di dua node bisa memicu dua rebuild bersamaan; Oil Loss membandingkan `refreshed_at` di database sehingga tidak menyajikan data basi, tetapi bentrokan DELETE+INSERT di database belum dibuktikan aman (bagian 6).
- **Jadwal ke-8 (refresh Claim Data) belum di-commit** dan berasal dari pekerjaan lain di pohon kerja; di sini sudah dibungkus pemimpin, tetapi hanya ikut rilis bila pemiliknya meng-commit-nya.
- **Pool:** `DB_POOL_MAX=40` per node. Dua node = 80 koneksi pada instance yang dipakai 18 aplikasi. Cek `max_connections` (bagian 5 skrip diagnostik).
- Pengujian dengan **dua proses sungguhan** belum bisa dilakukan di komputer ini (tidak ada Postgres lokal). Yang ada: tes unit dengan koneksi tiruan. Uji sebenarnya ada di rencana di bawah.

### Rencana uji di SIT (dua backend, sebelum Zone B produksi)
1. Jalankan `diag-ha-state.cjs` di node A: 1 pemimpin, 1 pendengar cache.
2. Nyalakan node B: pemimpin tetap satu, pendengar menjadi 2, tidak ada email atau impor ganda.
3. Login di node A, buka sesi yang sama di node B (cookie sama): tetap login.
4. Edit satu shipment di node A, muat Shipments di node B: perubahan muncul tanpa menunggu TTL cache.
5. Hentikan node pemimpin dengan `docker stop`: dalam 15 detik node lain menjadi pemimpin (log "Scheduler leader: this node now runs the schedules").
6. `curl /health/ready` pada node yang sedang `docker stop`: 503 selama proses penutupan.
7. Nyalakan dua node bersamaan setelah ada migration baru: hanya satu yang menjalankannya, yang lain menunggu lalu lanjut.

### Keputusan yang masih terbuka (Ryan dan infra)
- Pengguna produksi memakai SSO Hub atau login lokal? Untuk dua node sudah tidak menentukan (sesi kini di database), tetapi daftar nama host dan redirect URI tetap harus dikirim ke infra.
- Jumlah hop proxy di jalur akhir, untuk nilai `TRUST_PROXY`.
- KMAPS memanggil KLIP lewat API Gateway (sistem luar) atau lewat nama DNS internal (aplikasi kita)? Panduan mencatat dua aturan berbeda.
- Penyimpanan file bersama (D2) dan cara folder SAP/claim di Synology terjangkau dari Zone B.

## 9. Yang masih kurang di checklist (2026-12-02)

Hasil tinjauan ulang terhadap bagian 3-8. Kolom "Dasar": **kode** = sudah dicek di kode, **pola** = praktik umum HA yang belum dibuktikan di KLIP. "Pemegang" diisi Ryan atau infra setelah dibahas.

| # | Yang kurang | Dasar | Yang harus dilakukan | Pemegang |
|---|---|---|---|---|
| 1 | **Failover memicu semua tugas boot lagi.** Node yang mengambil alih dari pemimpin yang mati menjalankan ulang `onSchedulerLeaderStartup` (`services/schedulerLeader.service.ts`): snapshot, rebuild pre-planned, auto-map Master Port. Build snapshot Trucking sekitar 21 menit dan cold load pernah membuat database kehabisan memori. | kode | Ukur di uji failover (langkah 5 rencana SIT): beban database dan lama sampai halaman kembali cepat. Putuskan apakah tugas berat saat pengambilalihan ditunda atau dibatasi. | Ryan |
| 2 | **Log tanpa nama node.** | kode | **Selesai di kode (belum di-commit):** setiap baris log kini membawa `node` (`KLIP_NODE_NAME`, bila kosong nama host mesin; di kit pilot nama host kontainer). Set `KLIP_NODE_NAME` berbeda di tiap node produksi. | Ryan |
| 3 | **Cookie sesi bergantung env.** `SESSION_COOKIE_SECURE` hanya `true` bila diisi persis `true` (`middleware/session.ts:62`). TLS berakhir di WAF/ALB dan hop ke frontend masih HTTP. Template nginx sudah meneruskan `X-Forwarded-Proto` (`docs/nginx/klip-ha.conf.template:66`), tetapi backend hanya percaya bila `TRUST_PROXY` benar. | kode | Uji login lewat ALB dengan `SESSION_COOKIE_SECURE=true` dan `TRUST_PROXY=1`. Salah satu salah = cookie tidak terpasang dan login berulang. Jangan ubah saat jam kerja. | Ryan + infra |
| 4 | **Timeout dan batas body ALB.** nginx memakai `proxy_read_timeout 300s` dan `client_max_body_size 64m`; unggahan SAP/claim sampai 100 MB; ekspor besar dan cold load lama. Bawaan ALB biasanya lebih pendek, hasilnya 504 dari ALB padahal backend masih bekerja. | pola | Minta infra menyetel idle timeout dan batas body, lalu uji: ekspor Excel besar, unggahan 50 MB, cold load Shipping Performance, semuanya lewat ALB. | Infra |
| 5 | **Rahasia harus identik di kedua node:** `JWT_SECRET`, `SESSION_SECRET`, kunci master Integrations (hanya di `backend/.env`). Kunci master yang beda membuat kredensial JPS/DHM yang tersimpan terenkripsi di database tidak terbaca di node itu. | pola (kunci master: catatan Integrations) | Bandingkan hash, bukan nilai, antar node sebelum cutover. | Ryan |
| 6 | **IP keluar Zone B berbeda.** Panggilan dari Zone B keluar lewat SNAT. Allowlist di JPS, DHM, KMAPS dan relay SMTP perlu mendaftarkan IP itu, atau integrasi gagal hanya saat node Zone B memegang jadwal setelah failover. | pola | Minta IP keluar dari infra, kirim ke pemilik tiap layanan. | Infra + Ryan |
| 7 | **Deploy bergilir dan migrasi kompatibel mundur.** Saat node A sudah migrasi dan node B masih kode lama, migrasi yang menghapus atau mengganti nama kolom merusak B. | pola | Aturan: migrasi bersifat expand dulu, contract rilis berikutnya. Deploy satu node, tunggu `/health/ready`, baru node kedua dengan versi yang sama. | Ryan |
| 8 | **Impor SAP manual yang sedang berjalan** hidup di proses tempat unggahan mendarat; drain SIGTERM bawaan hanya 5 detik (bagian 8). | kode | Sebelum menghentikan node: cek `sap_data_imports` berstatus `processing`; set `SAP_STARTUP_STALE_MINUTES=30`. | Ryan |
| 9 | **Rencana cutover dan rollback belum tertulis.** Menghapus `SESSION_STORE=memory` membuat semua pengguna keluar sekali. | pola | Tulis: jam di luar kerja, TTL DNS Cloudflare diturunkan lebih dulu, jalur kembali ke vhost Zone A langsung, siapa yang memutuskan rollback dan dalam berapa menit. | Ryan + infra |
| 10 | **Aplikasi COD (port 3002)**, diperiksa 2026-12-09. **Sesi dan jadwal:** COD memakai backend, database, dan sesi yang sama dengan KLIP, jadi tidak ada state lokal tambahan; ia tidak menjalankan jadwal. **Temuan:** `frontend-commdocs/src/lib/session.tsx` menghapus token dan melempar ke login pada error apa pun saat memuat sesi, termasuk 502 (bug yang sama dengan KLIP, temuan 1 laporan pilot); retry GET hanya satu kali. **Diperbaiki di branch `ha` (belum diuji di browser):** error sementara (502/503/504, jaringan, 429) tidak lagi mengeluarkan user, sesi dimuat ulang otomatis dengan jeda 2-10 detik dan layar memberi tahu; retry GET menjadi tiga kali (1, 2, 4 detik). **Kit pilot:** FE COD, template nginx sendiri, port 8087 (host; 8085 di dalam kontainer), `/health`. **File:** unggahan COD memakai NAS yang sama; folder bersama lintas zona belum diuji (sama dengan KLIP). | kode + pilot | Server group, rule Host `cod-pilot.kpndomain.com`, lalu deploy dan uji COD lewat browser seperti KLIP. | Ryan + infra |
| 11 | **Tidak ada alarm** untuk "tidak ada pemimpin jadwal" atau "versi dua node berbeda". `diag-ha-state.cjs` manual. | pola | Jadwalkan `diag-ha-state.cjs` atau endpoint sejenis yang dipantau infra. | Ryan + infra |
| 12 | **DR untuk file.** Jalur Zone C ke Synology lewat CHR yang di Zone B hanya standby belum dibahas. | pola | Tanyakan ke infra: apakah share terjangkau dari Zone C bila Zone A mati, dan siapa yang mengalihkan. | Infra |

Catatan jujur: seluruh pekerjaan HA baru diuji dengan tes unit dan koneksi tiruan. Belum ada yang dijalankan dengan dua proses dan Postgres sungguhan, dan kit pilot belum pernah dijalankan dengan Docker. Hasil uji SIT, bukan tabel ini, yang membuktikan.
