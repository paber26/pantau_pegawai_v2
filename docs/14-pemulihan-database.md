# Tahap 14 — Pemulihan Database (Des 2026)

Sekitar 30 Nov 2026, VPS API (`203.145.35.13`) mati total. Database PostgreSQL ikut tidak bisa diakses, dan web
`pawai.toolkitbps.my.id` tidak bisa login. Dokumen ini mencatat sumber data yang dipakai untuk membangun ulang database,
dan cara mengulangnya.

## Sumber data

| Sumber | Lokasi | Isi |
| --- | --- | --- |
| Backup harian API | Drive: `PantauPegawai/Backup Database` (`pantau_YYYYmmdd_HHMMSS.dump`, dari `src/backup-uploader.ts`) | Backup terakhir **30 Nov 2026 00:41 UTC**. Isinya sama persis dengan backup 13 Nov (tidak ada aktivitas sesudahnya) |
| AppSheet | Spreadsheet `DOKUMENTASI HARIAN` (default `SPREADSHEET_ID` di `scripts/migrate-from-sheets.ts`) | Masih dipakai sebagian pegawai paralel dengan aplikasi; berisi data sampai Des 2026 yang belum pernah disinkron |
| Foto | Drive root `PantauPegawai` (foto aplikasi) dan Drive AppSheet (link di kolom `LINK`) | Tidak terdampak, karena foto tidak disimpan di VPS |
| Supabase lama | Proyek `pawai` | Data sampai cutover (~10 Okt 2026), sudah tercakup di backup |

## Hasil (31 Des 2026)

| Tabel | Backup 30 Nov | Setelah pemulihan |
| --- | --- | --- |
| users | 28 | 30 (+2 pegawai AppSheet yang belum punya akun) |
| kegiatan | 65 | 65 |
| dokumentasi | 1.721 | 3.395 (+1.674 dari AppSheet; 3.393 aktif) |
| laporan / penugasan | 0 | 0 |

Dari 3.071 baris AppSheet, 1.397 dilewati karena sudah ada: 1.342 fotonya sama, dan 55 pegawai, tanggal, proyek, serta
catatannya sama. Tidak ada error parse.

Baris dari AppSheet tidak punya waktu input asli, jadi `created_at`-nya adalah waktu impor. `tanggal_kegiatan` tetap
sesuai sheet.

Kedua akun baru dibuat **tanpa password**. Admin perlu mereset password-nya dari menu Pegawai.

## Cara mengulang

Dari folder `server/`, dengan PostgreSQL kosong di `DATABASE_URL`:

```bash
export GOOGLE_SERVICE_ACCOUNT_FILE=/path/ke/service-account.json   # SA yang punya akses ke folder & spreadsheet
export GOOGLE_DRIVE_ROOT_FOLDER_ID=<ID folder PantauPegawai>

# 1. Unduh dan pulihkan backup terakhir
npx tsx scripts/download-drive-backup.ts --list
npx tsx scripts/download-drive-backup.ts --out ../recovery
pg_restore --no-owner --dbname="$DATABASE_URL" ../recovery/pantau_20261130_004140.dump

# 2. Akun pegawai AppSheet yang belum ada
PEGAWAI_NAMA="Daniel Albert Manaf" PEGAWAI_EMAIL=danielmanaf-pppk@bps.go.id \
  PEGAWAI_JABATAN="Operator Layanan Operasional" npx tsx scripts/create-pegawai.ts
PEGAWAI_NAMA="Frensix Katihokang" PEGAWAI_EMAIL=frensixk-pppk@bps.go.id \
  PEGAWAI_JABATAN="Operator Layanan Operasional" npx tsx scripts/create-pegawai.ts

# 3. Gabungkan AppSheet (cek dulu dengan --dry-run)
npx tsx scripts/migrate-from-sheets.ts --dry-run
npx tsx scripts/migrate-from-sheets.ts
```

Langkah 3 aman diulang, karena baris yang sudah ada dilewati. Gunakan juga untuk sinkronisasi berkala selama AppSheet
masih dipakai.
