# KLIP HA: runbook Zone B (branch `ha`)

Dibuat 2026-12-03. Keputusan Ryan: **Zone B langsung memakai RDS Apsara yang sama dengan Zone A** (Apsara memilih zona sendiri), semua pengujian di Zone B sampai mapan, baru disalin ke Zone A. Kode HA dan Redis dikerjakan di branch **`ha`** (dari `main` 63090821); `SIT` dan `main` tidak disentuh sampai Zone B terbukti.

Tanda: **[kode]** terbukti dari kode, **[skrip]** dari skrip deploy yang ada, **[konfirmasi]** harus dijawab infra atau Ryan, **[belum teruji]** belum pernah dijalankan dengan Postgres sungguhan.

## 0a. Pembaruan 2026-12-03 (Ryan): uji Zone B dulu ke database SIT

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
