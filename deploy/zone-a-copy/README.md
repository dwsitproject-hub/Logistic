# Salinan Zona A: latihan perubahan HA dengan skrip produksi

Dibuat 2026-12-04. Zona A produksi (172.28.80.x) **tidak disentuh sama sekali**. Infra menyiapkan salinan host Zona A; di salinan itu kita menjalankan kode cabang `ha` dengan **skrip deploy produksi yang sama** dan **nginx HA** yang sama, tetapi menghadap database salinan `klip_pilot` (RDS staging) dan dengan semua integrasi mati. Hasilnya lebih dekat ke kenyataan daripada pilot Zone B, yang memakai kit sendiri (`deploy/zone-b-pilot/`).

## Peran host
| Host | Isi | Keadaan |
|---|---|---|
| Zone B BE 172.28.96.51 | `klip-pilot-be-1` (:15051), `klip-pilot-be-2` (:15052), Mailpit | **berjalan**, terbukti |
| Salinan BE Zona A **172.28.85.51** | **diputuskan 2026-12-08: kit pilot, satu backend** `klip-pilot-be-1` di **:15051** (`PILOT_BE_NODES=1`, `PILOT_BE_BIND=172.28.85.51`), bukan `klip-backend` dari skrip deploy produksi. Port 5001 kosong tetapi tidak dipakai. Bagian "Backend salinan" di bawah hanya berlaku bila memilih jalur skrip produksi. | diperiksa 2026-12-08: rute, firewall host, RDS 5432 dan secret identik dengan Zone B; backend belum dinyalakan |
| Salinan FE Zona A 172.28.85.50 | nginx HA (`docs/nginx/klip-ha.conf.template`) + Next.js | tersedia, belum diperiksa |
| Database | `klip_pilot` di RDS staging pgm-d9jx9o06qae8gf3h | berisi salinan produksi 2026-12-03 |

Topologi yang diuji: nginx di 85.50 membagi `/api` dan `/auth` ke **dua node, satu per zona**: `BACKEND_A` = salinan BE Zona A `172.28.85.51:15051` dan `BACKEND_B` = `172.28.96.51:15051` (Zone B). Kunci pemilik jadwal, sesi, dan sinkronisasi cache memakai database yang sama, jadi kedua node saling melihat.

## Tiga jebakan yang membuat salinan mengenai produksi (semua ditangkap `check-copy.sh`)
1. **Skrip deploy produksi memasang folder NAS produksi secara baca-tulis.** `KLIP_UPLOAD_MOUNT`, `KLIP_SAP_IMPORT_MOUNT`, `KLIP_CLAIM_IMPORT_MOUNT` kosong berarti jatuh ke jalur NAS produksi. Flag `DEPLOY_WITHOUT_SHARE` dan `DEPLOY_WITHOUT_UPLOAD_SHARE` hanya bekerja bila NAS **tidak terbaca**, padahal di host salinan NAS terbaca. Jadi ketiganya harus diarahkan ke folder lokal.
2. **Penjaga host skrip itu memakai nama host (`ECS-DB`)**, dan klon biasanya mempertahankan namanya, jadi penjaga itu tidak bisa membedakan salinan dari produksi.
3. **Skrip tidak mengubah `.env`.** Apa pun yang dibawa klon (database produksi, impor SAP 06:00, DHM, JPS, KMAPS, email, SSO) itulah yang menyala. Juga `integration_settings` di database menimpa `.env` (sudah dibersihkan di `klip_pilot`).

## Urutan (jangan menyalakan apa pun sebelum `check-copy.sh` hijau)
### Backend salinan
1. Hentikan klon yang mungkin masih hidup dengan pengaturan produksi:
   ```
   docker update --restart=no klip-backend && docker stop klip-backend
   crontab -l        # baca dulu; nonaktifkan baris yang menyentuh produksi (cadangan, impor)
   ```
2. Cadangkan dan ubah dua berkas `.env` mengikuti `copy.env.example`. Buat folder lokalnya: `mkdir -p /opt/klip-copy/uploads /opt/klip-copy/sap-import /opt/klip-copy/claim-import`.
3. `bash /opt/klip/deploy/zone-a-copy/check-copy.sh be` sampai `all checks passed`. (Berkas ini ada setelah `git fetch origin ha`; bisa juga dijalankan dari checkout pilot: `KLIP_COPY_DIR=/opt/klip bash /opt/klip-pilot-src/deploy/zone-a-copy/check-copy.sh be`.)
4. Pindahkan checkout ke `ha` (skrip deploy menolak cabang lain dan pohon yang kotor): `cd /opt/klip && git status --porcelain` harus kosong (baca kolom 1), lalu `git fetch origin ha && git checkout ha`.
5. Deploy dengan skrip produksi: `DEPLOY_BRANCH=ha bash docs/scripts/deploy-prod-backend.sh` (tambahkan `DEPLOY_ALLOW_HOST=1` bila nama host bukan `ECS-DB`). Ia akan menanyakan konfirmasi "backend": itu benar, tetapi bacalah baris `DB_HOST` dan `database this backend will write to` pada keluarannya, harus `...9o06qae8gf3h...` dan `klip_pilot`.
6. Cek: `curl -s http://127.0.0.1:5001/health/ready` harus 200, dan `docker logs klip-backend | grep -i "Scheduler leader"`.

### Frontend salinan (172.28.85.50)
1. Jalankan tujuh perintah baca-saja dari panduan PuTTY (cara frontend dijalankan, isi nginx, port).
2. Render nginx HA ke berkas dan periksa:
   ```
   export BACKEND_A=172.28.85.51:15051 BACKEND_B=172.28.96.51:15051 FRONTEND_UPSTREAM=<Next.js di host ini> KLIP_SERVER_NAME=_ TRUSTED_PROXY_CIDR_A=172.28.80.0/20 TRUSTED_PROXY_CIDR_B=172.28.96.0/20
   envsubst '${BACKEND_A} ${BACKEND_B} ${FRONTEND_UPSTREAM} ${KLIP_SERVER_NAME} ${TRUSTED_PROXY_CIDR_A} ${TRUSTED_PROXY_CIDR_B}' < docs/nginx/klip-ha.conf.template > /tmp/klip-ha-copy.conf
   bash deploy/zone-a-copy/check-copy.sh fe /tmp/klip-ha-copy.conf
   ```
3. Cara memasang berkas itu (nginx di host atau di kontainer) ditentukan hasil langkah 1; jangan meniru pilot.
4. Pastikan frontend bangunan klon tidak membawa alamat produksi: `check-copy.sh fe` memeriksa `NEXT_PUBLIC_*` dan isi `.next`.

### Pengujian (dari host Zone B BE, memakai Docker Node seperti di pilot)
```
docker run --rm --network host -e HA_PASSWORD -v /opt/klip-pilot-src/docs/scripts:/s:ro node:20-alpine node /s/ha-check.cjs --fe=http://172.28.85.50:<port> --be1=http://172.28.85.51:15051 --be2=http://172.28.96.51:15051 --email=<akun>
```
Ukur juga batas koneksi idle tiap backend (harus 90 detik dengan `HTTP_KEEPALIVE_TIMEOUT_MS=90000`, lebih lama dari idle ALB 75 detik; dengan 65000 terukur 65,0 detik di Zone B pada Node 20; tanpa setelan itu 5 sampai 6 detik):
```
docker run --rm --network host -v /opt/klip-pilot-src/docs/scripts:/s:ro node:20-alpine node /s/ha-keepalive-check.cjs --url=http://172.28.85.51:15051
```
Lalu uji failover dua arah: matikan satu node (`docker stop klip-backend` di salinan, lalu `klip-pilot-be-1` di Zone B) saat `ha-check.cjs --failover=80` berjalan, dan lihat pemilik jadwal pindah lintas zona.

## Yang belum teruji (jujur)
`check-copy.sh` diuji dengan berkas `.env` palsu (benar dan salah); bagian Docker dan database belum pernah berjalan di host salinan. Skrip deploy produksi belum pernah dijalankan di bawah `DEPLOY_BRANCH=ha`. Email tidak diuji di salinan (tanpa Mailpit). Unggahan antar node memakai folder lokal per host sampai infra menyediakan folder NAS khusus pilot.

## Mundur
Kembalikan `.env` dari `*.zonea-copy-original`, `git checkout main` di checkout salinan, deploy ulang. Database `klip_pilot` dihapus bersama pilot (isinya data produksi).
