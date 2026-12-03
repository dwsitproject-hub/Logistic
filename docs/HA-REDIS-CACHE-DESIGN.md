# KLIP: Redis untuk cache halaman (desain, branch `ha`)

Dibuat 2026-12-03. Keputusan Ryan: cache di memori backend yang bekerja saat loading halaman dipindahkan ke Redis; dikerjakan **setelah** HA + ALB berjalan, dan diuji di Zone B. Dokumen ini hanya desain dan inventarisasi: belum ada kode Redis, belum ada dependensi `redis`/`ioredis`.

Tanda: **[kode]** terbukti dari kode, **[ukur]** harus diukur sebelum diputuskan, **[infra]** menunggu jawaban infra.

## 1. Mengapa dan apa yang dipindah

Sekarang tiap node punya cache sendiri di memori proses. Dengan dua node (HA) akibatnya:
1. **Setiap node memanaskan cache-nya sendiri saat boot** dan pemanas tidak punya saklar [kode `server.ts` ~348, ~439]. Node Zone B yang baru hidup menjalankan ulang query berat (row set Shipments pernah 206 detik) terhadap database yang sama.
2. **Cold load dihitung dua kali** (sekali per node) dan masing-masing menahan memori backend.
3. Pembersihan cache antar node bergantung pada sinyal `pg_notify` [kode `cacheSync.service.ts`], yang hilang bila koneksi pendengar putus (sistem membersihkan semua cache sekali saat tersambung ulang).

Redis memberi **satu cache bersama**: satu node (pemimpin) memanaskan, semua node membaca.

## 2. Inventarisasi cache di memori [kode]

| Kelompok | Berkas | TTL | Batas entri | Catatan |
|---|---|---|---|---|
| Row set Shipments | `services/shipmentListRowSetCache.ts` | 60 mnt, perbarui sebelum habis | 8 | terbesar dan termahal; query dasar ratusan detik |
| Halaman, hitungan, ringkasan, qty outstanding, kartu status, ETC tanpa ATC (Shipments) | `services/shipmentList.service.ts` | 60 mnt | `evictMapIfNeeded` | kunci per kombinasi filter |
| Daftar hybrid / unplanned Shipments | `services/shipmentUnplannedHybridList.service.ts` | 60 mnt | | terdaftar di `listCacheRegistry` |
| Trucking: halaman, hitungan, ringkasan, backlog, respons penuh | `services/truckingList.service.ts` | 5 mnt | 80 per peta | |
| Trucking hybrid breakdown | `services/truckingUnplannedHybridList.service.ts` | 5 mnt | | |
| Shipping Performance (baris) | `services/shippingPerformance.service.ts` | 5 mnt | | ada pemanas tetap-hangat sampai 90 mnt tak terpakai |
| Oil Loss (payload) | `services/oilLoss.service.ts` | 30 mnt | 1 | dibandingkan dengan `refreshed_at` di database; ada pemanas |
| Daftar Contracts | `controllers/contract.controller.ts` | 60 dtk | | terdaftar di `listCacheRegistry` |
| Late Performance | `services/latePerformance.service.ts` | 5 mnt | | terdaftar di `listCacheRegistry` |
| Grup/plant, produk, incoterm | `services/agentGroupPlant.service.ts` | 10 mnt | | kecil |
| Katalog DHM, peta discharge port, embed mitra | `dhm/catalog.ts`, `services/dischargePortMap.service.ts`, `partner/embedAvailable.ts` | 5-10 mnt (embed 5+30) | | kecil |
| Sedang berjalan (single-flight) | banyak `*_IN_FLIGHT` / `HEAVY_INFLIGHT` | selama query | | per proses, bukan cache |

Bukan cache dan tidak pindah: tabel snapshot di database (`oil_loss_snapshot`, snapshot Contract Performance dan Trucking), sesi (`http_sessions`), kunci jadwal.

## 3. Pembagian: apa ke Redis, apa tetap lokal

| Tingkat | Isi | Alasan |
|---|---|---|
| **A: Redis dulu** | Row set Shipments, payload Oil Loss, baris Shipping Performance, respons penuh Trucking, daftar Contracts | mahal dihitung, dipakai semua node, paling terbantu dari pemanasan satu kali |
| **B: Redis setelah A terbukti** | halaman/hitungan/ringkasan Shipments dan Trucking per kombinasi filter | banyak kunci kecil sampai sedang; pengaruh ke memori Redis perlu diukur dulu |
| **C: tetap lokal** | grup/plant, produk, incoterm, katalog DHM, peta discharge port, embed mitra, peta in-flight | kecil dan sering dibaca; kecepatan memori proses lebih baik dari satu round-trip |

Pola bacaan tingkat A: L1 (memori proses, TTL pendek 5-10 detik) di depan L2 (Redis). L1 mencegah satu halaman yang dibuka seratus kali per menit menembus Redis dan mengurai JSON ulang.

## 4. Aturan desain

1. **Invalidasi O(1) dengan nomor generasi.** Kunci memuat generasi: `klip:<lingkungan>:<kelompok>:g<N>:<hash filter>`. `invalidateRegisteredListCaches()` menaikkan `INCR klip:<lingkungan>:<kelompok>:gen`. Tidak ada `SCAN` atau `KEYS`. Entri generasi lama kedaluwarsa sendiri lewat TTL. Pintu invalidasi sudah satu (`listCacheRegistry`), jadi titik sambungnya jelas. Sinyal `pg_notify` tetap dipakai untuk L1 antar node.
2. **Redis mati = cache meleset, bukan halaman gagal.** Setiap perintah dengan batas waktu pendek (misalnya 200 ms), tanpa retry yang menahan request, dengan pemutus sirkuit (setelah N gagal beruntun, lewati Redis selama beberapa detik).
3. **Perlindungan cold load lintas node.** Catatan KLIP: cold load pernah membuat RDS kehabisan memori. Peta in-flight sekarang per proses, jadi dua node bisa menghitung hal yang sama bersamaan. Pakai kunci Redis `SET NX PX` per kunci cache: yang tidak mendapat kunci menunggu sebentar lalu membaca hasilnya, atau menyajikan versi lama (stale) bila ada.
4. **Satu pemanas.** Pemanas (`startShipment*Warmer`, `startOilLossCacheWarmer`, `startTruckingListCacheWarmer`, `startShippingPerformanceCacheWarmer`) hanya jalan di pemimpin jadwal untuk kelompok yang sudah di Redis. Node lain membaca. Pemimpin baru setelah failover tidak perlu memanaskan ulang bila Redis masih berisi.
5. **Serialisasi.** JSON mengubah `Date` menjadi teks dan tidak membawa `bigint`; baris dari `pg` memuat `numeric` sebagai teks dan `timestamp` sebagai `Date`. **[ukur]** Setiap kelompok perlu tes bolak-balik (simpan, baca, bandingkan dengan asli) sebelum dipakai. Payload lebih dari ~100 KB dimampatkan (gzip) dan diberi batas ukuran.
6. **Saklar bertahap, bawaan = perilaku hari ini.**
   - `CACHE_BACKEND=memory` (bawaan) | `redis` | `shadow`.
   - `REDIS_CACHE_FAMILIES=oilloss,rowset,...` memilih kelompok.
   - Mode `shadow`: tetap melayani dari memori, tetapi menulis ke Redis, membaca balik, membandingkan, dan mencatat selisih. Dua puluh empat jam tanpa selisih sebelum `redis` dihidupkan per kelompok.
7. **Namespace.** Awalan `klip:<lingkungan>:` (lingkungan = `sit` atau `prod`), nomor database sendiri. Redis kemungkinan dipakai bersama aplikasi lain **[infra]**.
8. **Kebijakan memori Redis.** `maxmemory-policy` harus `allkeys-lru` atau `volatile-lru` (semua kunci kita memakai TTL). `noeviction` membuat penulisan gagal saat penuh **[infra]**.
9. **Pustaka.** `ioredis` (dukung Sentinel/Cluster dan TLS). Satu endpoint dari Apsara dipakai apa adanya; perpindahan master/replika ditangani Redis.

## 5. Yang harus diukur dulu (sebelum satu baris kode Redis)

Skrip baca-saja di SIT yang memanggil tiap halaman besar dan melaporkan ukuran hasil serialisasi JSON (dan setelah gzip) per kelompok tingkat A dan B, jumlah kunci per kombinasi filter yang terlihat dalam sehari, dan waktu penguraian JSON-nya. Dari angka itu: ukuran memori Redis yang diminta ke infra, apakah L1 diperlukan, dan apakah kelompok B layak.

## 6. Yang diminta dari infra [infra]

Host, port, kata sandi, TLS atau tidak, versi, mode (standar atau cluster), ukuran memori, `maxmemory-policy`, nomor database atau awalan yang boleh dipakai KLIP, dan apakah Redis dapat dijangkau dari Zone A dan B (dan SIT).

## 7. Urutan kerja

1. Ukur ukuran dan jumlah kunci di SIT (bagian 5).
2. Modul `redisCache` kecil: koneksi, perintah dengan batas waktu, pemutus sirkuit, generasi, kunci kunci-hitung, tes dengan Redis tiruan.
3. Oil Loss lebih dulu (satu kunci, satu payload, sudah punya pembanding `refreshed_at`): mode `shadow`, lalu `redis`.
4. Row set Shipments dan pemanas tunggal.
5. Tingkat A sisanya, lalu tingkat B bila angka mendukung.
6. Pengukuran akhir di Zone B: cold load dari dua node, boot node kedua tanpa lonjakan RDS, Redis dimatikan sebentar (halaman tetap terbuka, tidak ada badai query).

Rate limiter (`express-rate-limit`, penyimpanan memori) dan sesi bisa memakai Redis juga, tetapi tidak ada alasan mendesak: keduanya sudah aman di dua node (sesi di Postgres), dan rate limiter per-node hanya melonggarkan batas.
