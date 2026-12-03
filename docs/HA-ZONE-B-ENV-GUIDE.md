# Panduan: memasang `.env` SIT di host Zone B

> **Hanya untuk Fase 1 (sudah dijalankan di backend Zone B, 2026-12-03).** Admin infra menyatakan uji memakai salinan produksi Zona A, bukan SIT: untuk frontend dan fase berikutnya pakai pilot `deploy/zone-b-pilot/` (`HA-ZONE-B-RUNBOOK.md` bagian 0b). **Jangan pasang `.env` SIT di host frontend.**

Untuk uji HA Zone B terhadap database SIT (lihat `HA-ZONE-B-RUNBOOK.md` bagian 0a). Hasil akhirnya: `/opt/klip/.env` dan `/opt/klip/backend/.env` di Zone B berisi pengaturan SIT, bukan klon produksi, ditambah beberapa pengaturan khusus node Zone B.

Skrip: `docs/scripts/zone-b-install-sit-env.sh`. Kata sandi dan kunci tidak pernah dicetak; skrip hanya menampilkan sidik jari 12 karakter.

## Siapa menjalankan apa, di mana

| Langkah | Host | Perintah |
|---|---|---|
| 0. Simpan salinan klon produksi | Zone B backend `172.28.96.51` | `cd /opt/klip && cp .env .env.prod-clone && cp backend/.env backend/.env.prod-clone` |
| 1. Taruh skrip di host | Zone B backend | lihat "Mengambil skrip" |
| 2. Coba tanpa mengubah apa pun | Zone B backend | `bash /tmp/zb-env.sh backend --dry-run` |
| 3. Pasang | Zone B backend | `bash /tmp/zb-env.sh backend` |
| 4. Ulangi untuk frontend | Zone B frontend `172.28.96.50` | `bash /tmp/zb-env.sh frontend` |
| 5. Deploy | masing-masing host | `cd /opt/klip && DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh backend` (atau `frontend`) |

## Mengambil skrip
Zone B belum punya branch `ha`, jadi skrip belum ada di `/opt/klip/docs/scripts`. Dua cara:

- **Dari GitHub** (bila Zone B bisa menjangkau GitHub): `cd /opt/klip && git fetch origin ha && git show origin/ha:docs/scripts/zone-b-install-sit-env.sh > /tmp/zb-env.sh`
- **Lewat WinSCP:** salin `docs/scripts/zone-b-install-sit-env.sh` dari komputer Anda ke `/tmp/zb-env.sh` di host Zone B.

## Dua cara mendapatkan berkas SIT

**A. Skrip mengambil sendiri lewat SSH (`scp`).** Dari host Zone B ke host SIT. Skrip meminta kata sandi SSH di terminal Anda, tidak lewat Claude.
```bash
bash /tmp/zb-env.sh backend --sit-host 172.28.92.57 --ssh-port 22 --ssh-user root
```
Bila port SSH SIT bukan 22, ganti `--ssh-port`. Bila gagal ("scp failed"), pakai cara B.

**B. Lewat WinSCP (bila Zone B tidak bisa SSH ke SIT).**
1. Di WinSCP buka sesi ke **host backend SIT** dan unduh `/opt/klip/.env` serta `/opt/klip/backend/.env` ke komputer Anda.
2. Ganti nama: `.env` menjadi `env.sit`, `backend/.env` menjadi `backend.env.sit`.
3. Buka sesi ke **Zone B backend** dan unggah keduanya ke satu folder, misalnya `/root/sit-env`.
4. Jalankan `bash /tmp/zb-env.sh backend --from-dir /root/sit-env`.
5. Hapus berkas itu dari komputer Anda dan dari `/root/sit-env` setelah selesai (`rm -rf /root/sit-env`): berisi kata sandi.

Untuk frontend, ambil `/opt/klip/.env` dari **host frontend SIT** (`172.28.92.56`) dengan nama `env.sit` saja.

## Yang diperiksa skrip sebelum menulis apa pun
- Host ini memiliki alamat `172.28.96.51` (backend) atau `172.28.96.50` (frontend). Dijalankan di SIT atau `ECS-DB`, skrip berhenti: kalau tidak, ia menimpa `.env` yang hidup di sana.
- Tidak ada `pgm-d9jn3khh0b3907w4` (RDS produksi) di berkas mana pun, dan tidak ada `KLIP_ENV=prod`.
- Backend: `DB_HOST` harus diawali `pgm-d9jx9o06qae8gf3h` (RDS SIT), di kedua berkas.

Bila satu pemeriksaan gagal, tidak ada yang diubah.

## Yang diubah skrip
`backend/.env` ditambah: `KLIP_NODE_NAME=klip-be-b`, `SCHEDULER_ENABLED=false`, `SKIP_DB_MIGRATIONS=true`, `SAP_STARTUP_STALE_MINUTES=30`, `TRUST_PROXY=1`, `BACKEND_API_ONLY=true`. Untuk frontend: `BACKEND_INTERNAL_URL=http://172.28.96.51:5001` dan `FRONTEND_PORT=3001`. Menjalankannya dua kali tidak menggandakan baris.

Berkas lama disimpan di sebelahnya sebagai `<nama>.before-sit-<tanggal-jam>`. Mengembalikan: `cp .env.before-sit-<waktu> .env`.

## Sesudahnya
Skrip mencetak `SIT-ENV-OK`, pengaturan yang tidak rahasia, dan sidik jari `JWT_SECRET`, `SESSION_SECRET`, `INTEGRATION_SECRETS_KEY`. Bandingkan dengan backend SIT (ketiganya harus identik di dua node supaya sesi dan kredensial integrasi terbaca di keduanya). Di host backend SIT, tanpa mencetak nilainya:
```bash
for k in JWT_SECRET SESSION_SECRET INTEGRATION_SECRETS_KEY; do printf '%s ' "$k"; grep -E "^$k=" /opt/klip/backend/.env | tail -n 1 | cut -d= -f2- | tr -d '\r\n' | sha256sum | cut -c1-12; done
```
Hasilnya harus sama dengan tiga baris fingerprint dari skrip di Zone B. Nilai tidak diatur di `.env` bila skrip mencetak `(not set)`; di SIT juga harus `e3b0c44298fc` (sidik jari string kosong).
