/**
 * Sinkronisasi data dari Google Spreadsheet (AppSheet) ke database.
 * Aman dijalankan berkali-kali. Baris dianggap sudah ada bila:
 *   1. ID file foto Drive di kolom LINK sudah dipakai dokumentasi lain
 *      (di image_url atau link), atau
 *   2. (pegawai, tanggal, proyek, catatan) sama persis (spasi & huruf besar diabaikan).
 * Dokumentasi yang sudah dihapus (soft delete) ikut dihitung, jadi tidak
 * muncul lagi. Beberapa kegiatan berbeda di hari & proyek yang sama tetap
 * masuk semua.
 *
 * Cara jalankan (dari folder server/, atau lewat ./sync.sh di root repo):
 *   DATABASE_URL=postgres://... GOOGLE_SHEETS_API_KEY=xxx npx tsx scripts/migrate-from-sheets.ts [--dry-run]
 * Atau dengan service account yang punya akses baca ke spreadsheet:
 *   DATABASE_URL=... GOOGLE_SERVICE_ACCOUNT_FILE=/path/sa.json npx tsx scripts/migrate-from-sheets.ts
 *
 * --dry-run: hanya tampilkan ringkasan (per pegawai, per bulan, alasan dilewati).
 */
import { readFileSync } from "node:fs"

import { JWT } from "google-auth-library"
import pg from "pg"

pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

const SPREADSHEET_ID = process.env.SPREADSHEET_ID ?? "1IvEhH5DvIDKKg7U61StDUAr6hYlyeYQYjzibnC4Bxj4"
const GOOGLE_SHEETS_API_KEY = process.env.GOOGLE_SHEETS_API_KEY ?? ""
const GOOGLE_SERVICE_ACCOUNT_FILE = process.env.GOOGLE_SERVICE_ACCOUNT_FILE ?? ""
const DATABASE_URL = process.env.DATABASE_URL ?? ""
const DRY_RUN = process.argv.includes("--dry-run")

if (!DATABASE_URL || (!GOOGLE_SHEETS_API_KEY && !GOOGLE_SERVICE_ACCOUNT_FILE)) {
  console.error("❌ Set DATABASE_URL dan GOOGLE_SHEETS_API_KEY (atau GOOGLE_SERVICE_ACCOUNT_FILE) terlebih dahulu")
  process.exit(1)
}

const db = new pg.Pool({ connectionString: DATABASE_URL })

interface UserRow {
  id: string
  nama: string
  email: string
}

// Mapping nama lengkap di spreadsheet → email akun pegawai
const NAMA_MAPPING: Record<string, string | null> = {
  "Irena Listianawati SST, SE., M.Si": "irena@bps.go.id",
  "Sri Endang T Karim SE": "srikarim@bps.go.id",
  "Johanes S.ST": "johanes@bps.go.id",
  "Jimmy Ferdinan Mamahani SE": "jimmy@bps.go.id",
  "Frenly Wongkar S.Si": "frenlyw@bps.go.id",
  "Ireyne Tamburian S.Sos": "ireyne@bps.go.id",
  "Widhita Krisnahapsari S.ST., M.SE.": "dhitakrisna@bps.go.id",
  "Diane Roosjefien Rondonuwu S.P.": "diane.rondonuwu@bps.go.id",
  "Meity Chintya Sinadia SE": "meity.sinadia@bps.go.id",
  "Dodik Setyawan S.Tr.Stat.": "dodik.setayawan@bps.go.id",
  "Afwin Fauzy Akhsan S.Tr.Stat.": "afwinfzy@bps.go.id",
  "Yunanda Angelia Sinurat S.Tr.Stat.": "yeaes@bps.go.id",
  "Artha Gumelar Suharsa S.Tr.Stat.": "artha.suharsa@bps.go.id",
  "Syahfianti Inung Pratiwi S.Tr.Stat.": "inung.pratiwi@bps.go.id",
  "Melati Sukmaningtyas S.Tr.Stat.": "melati.sukma@bps.go.id",
  "Pidyatama Putri Situmorang S.Tr.Stat.": "putri.situmorang@bps.go.id",
  "Vincentius Agra Ananta Gunito S.Tr.Stat.": "vincagra@bps.go.id",
  "Steven Bonny Reppi S.E.": "steven.repi@bps.go.id",
  "Kurniawan Winston Walangitan SE": "wanlyraffa@bps.go.id",
  "Alfie Gustaf Paul Sunkudon S.Pd": "alfie.sunkudon@bps.go.id",
  "Joice Rorimpandey A.Md": "jho_luvjc@bps.go.id",
  "Jelly Jevry Tapada A.Md": "jellyjevry-pppk@bps.go.id",
  "Hendra Peddro Riekho Sunkudon": "hendrapeddro-pppk@bps.go.id",
  "Sem Ham Lumempow": "semlumempow@gmail.com",
  "Bernaldo Napitupulu S.Tr.Stat.": "bernaldon@bps.go.id",
  // Belum punya email kantor; akun dibuat lewat scripts/create-pegawai.ts.
  "Daniel Albert Manaf": "daniel.manaf@pawai.local",
  "Frensix Katihokang": "frensix.katihokang@pawai.local"
}

async function fetchSheetData(sheetName: string): Promise<string[][]> {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/${encodeURIComponent(sheetName)}`
  if (GOOGLE_SERVICE_ACCOUNT_FILE) {
    const sa = JSON.parse(readFileSync(GOOGLE_SERVICE_ACCOUNT_FILE, "utf8")) as { client_email: string; private_key: string }
    const jwt = new JWT({
      email: sa.client_email,
      key: sa.private_key,
      scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"]
    })
    return (await jwt.request<{ values?: string[][] }>({ url: base })).data.values || []
  }
  const res = await fetch(`${base}?key=${GOOGLE_SHEETS_API_KEY}`)
  if (!res.ok) throw new Error(`Gagal fetch "${sheetName}": ${res.status}`)
  return (await res.json()).values || []
}

/** ID file Google Drive dari URL (sama dengan lib/core/utils/image_url_utils.dart). */
export function extractDriveFileId(url: string | null | undefined): string | null {
  if (!url) return null
  const m =
    /[?&]id=([a-zA-Z0-9_-]+)/.exec(url) ??
    /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/.exec(url) ??
    /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/.exec(url)
  return m ? m[1] : null
}

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase()
const contentKey = (userId: string, tanggal: string, proyek: string, catatan: string | null) =>
  `${userId}|${tanggal}|${norm(proyek)}|${norm(catatan)}`

function countBy<T>(items: T[], key: (item: T) => string): [string, number][] {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

function rowsToObjects(rows: string[][]): Record<string, string>[] {
  if (rows.length < 2) return []
  const headers = rows[0]
  return rows.slice(1).map((row) => {
    const obj: Record<string, string> = {}
    headers.forEach((h, i) => {
      obj[h] = row[i] || ""
    })
    return obj
  })
}

function parseDate(s: string | undefined): string | null {
  if (!s) return null
  if (s.includes("-") && !isNaN(new Date(s).getTime())) return new Date(s).toISOString().split("T")[0]
  const p = s.split("/")
  if (p.length === 3) return `${p[2]}-${p[0].padStart(2, "0")}-${p[1].padStart(2, "0")}`
  return null
}

async function main() {
  console.log("🚀 Sinkronisasi data dari Google Spreadsheet ke database...\n")

  // Ambil semua user yang sudah ada
  const { rows: userMap } = await db.query<UserRow>("SELECT id, nama, email FROM users")
  console.log(`👥 ${userMap.length} pegawai sudah ada di database`)
  userMap.forEach((u) => console.log(`   - ${u.nama} | ${u.email}`))

  // Baca DOKUMENTASI HARIAN
  console.log("\n📋 Membaca DOKUMENTASI HARIAN...")
  const rows = await fetchSheetData("DOKUMENTASI HARIAN")
  const records = rowsToObjects(rows)
  console.log(`   ${records.length} baris ditemukan`)

  // Dokumentasi yang sudah ada (termasuk yang di-soft-delete) untuk skip duplikat
  const { rows: existingDok } = await db.query<{
    user_id: string
    tanggal_kegiatan: string
    proyek: string
    catatan: string | null
    image_url: string | null
    link: string | null
  }>("SELECT user_id, tanggal_kegiatan, proyek, catatan, image_url, link FROM dokumentasi")
  const existingFileIds = new Set<string>()
  const existingKeys = new Set<string>()
  for (const d of existingDok) {
    for (const url of [d.image_url, d.link]) {
      const id = extractDriveFileId(url)
      if (id) existingFileIds.add(id)
    }
    existingKeys.add(contentKey(d.user_id, d.tanggal_kegiatan, d.proyek, d.catatan))
  }
  console.log(`   ${existingDok.length} dokumentasi sudah ada di database (${existingFileIds.size} ID foto)`)

  // Proses semua baris
  const toInsert: {
    user_id: string
    pegawai_nama: string
    proyek: string
    tanggal_kegiatan: string
    catatan: string | null
    link: string | null
    image_url: string | null
  }[] = []
  let dilewati = 0
  let errorParse = 0
  const parseErrors: string[] = []
  const skipReasons = new Map<string, number>()
  const skip = (reason: string) => {
    dilewati++
    skipReasons.set(reason, (skipReasons.get(reason) ?? 0) + 1)
  }

  for (const [i, record] of records.entries()) {
    const namaPegawai = record["PEGAWAI"]?.trim()
    const proyek = record["PROYEK"]?.trim()
    const tanggalStr = record["TANGGAL KEGIATAN"]?.trim()
    const catatan = record["CATATAN"]?.trim() || null
    const link = record["LINK"]?.trim() || null

    if (!namaPegawai && !proyek) {
      skip("baris kosong")
      continue
    }

    // Cari user via mapping
    const mappedEmail = NAMA_MAPPING[namaPegawai]
    if (mappedEmail === null) {
      skip("pegawai sengaja dilewati")
      continue
    }

    let user: UserRow | undefined
    if (mappedEmail) {
      user = userMap.find((u) => u.email?.toLowerCase() === mappedEmail.toLowerCase())
    }
    // Fallback fuzzy match
    if (!user && namaPegawai) {
      user = userMap.find(
        (u) =>
          u.nama?.toLowerCase().includes(namaPegawai.toLowerCase()) ||
          namaPegawai.toLowerCase().includes(u.nama?.toLowerCase() ?? "")
      )
    }

    if (!user) {
      parseErrors.push(`Baris ${i + 2}: "${namaPegawai}" tidak ditemukan`)
      errorParse++
      continue
    }

    const tanggal = parseDate(tanggalStr)
    if (!tanggal) {
      parseErrors.push(`Baris ${i + 2}: tanggal tidak valid "${tanggalStr}"`)
      errorParse++
      continue
    }

    if (!proyek) {
      parseErrors.push(`Baris ${i + 2}: proyek kosong`)
      errorParse++
      continue
    }

    // Skip duplikat: foto yang sama, atau isi yang sama persis
    const fileId = extractDriveFileId(link)
    if (fileId && existingFileIds.has(fileId)) {
      skip("sudah ada (foto sama)")
      continue
    }
    const key = contentKey(user.id, tanggal, proyek, catatan)
    if (existingKeys.has(key)) {
      skip("sudah ada (pegawai, tanggal, proyek & catatan sama)")
      continue
    }
    if (fileId) existingFileIds.add(fileId)
    existingKeys.add(key)

    toInsert.push({ user_id: user.id, pegawai_nama: user.nama, proyek, tanggal_kegiatan: tanggal, catatan, link, image_url: link })
  }

  console.log(`\n   Siap insert: ${toInsert.length} baris baru`)
  console.log(`   Dilewati   : ${dilewati}`)
  for (const [reason, n] of skipReasons) console.log(`     - ${reason}: ${n}`)
  console.log(`   Error parse: ${errorParse}`)

  if (DRY_RUN) {
    console.log("\n🔎 DRY RUN — tidak ada yang ditulis ke database.")
    console.log("\nBaris baru per pegawai:")
    for (const [nama, n] of countBy(toInsert, (r) => r.pegawai_nama)) console.log(`   ${String(n).padStart(4)}  ${nama}`)
    console.log("\nBaris baru per bulan kegiatan:")
    for (const [bulan, n] of countBy(toInsert, (r) => r.tanggal_kegiatan.slice(0, 7))) console.log(`   ${bulan}  ${n}`)
    if (parseErrors.length > 0) {
      console.log(`\nError parse (${parseErrors.length}):`)
      parseErrors.forEach((e) => console.log(`  - ${e}`))
    }
    return
  }

  if (toInsert.length === 0) {
    console.log("\n✅ Tidak ada data baru untuk diinsert.")
    return
  }

  // Batch insert 200 baris sekaligus
  const BATCH = 200
  let berhasil = 0
  let gagalInsert = 0
  const insertErrors: string[] = []

  for (let i = 0; i < toInsert.length; i += BATCH) {
    const chunk = toInsert.slice(i, i + BATCH)
    const batchNum = Math.floor(i / BATCH) + 1
    const totalBatch = Math.ceil(toInsert.length / BATCH)
    process.stdout.write(`   Batch ${batchNum}/${totalBatch}... `)

    try {
      await db.query(
        `INSERT INTO dokumentasi (user_id, pegawai_nama, proyek, tanggal_kegiatan, catatan, link, image_url)
         SELECT user_id, pegawai_nama, proyek, tanggal_kegiatan, catatan, link, image_url
           FROM json_populate_recordset(NULL::dokumentasi, $1::json)`,
        [JSON.stringify(chunk)]
      )
      berhasil += chunk.length
      console.log(`✅ ${berhasil}/${toInsert.length}`)
    } catch (error) {
      const message = (error as Error).message
      console.log(`❌ ${message}`)
      insertErrors.push(`Batch ${batchNum}: ${message}`)
      gagalInsert += chunk.length
    }
  }

  // Laporan akhir
  console.log("\n" + "=".repeat(50))
  console.log("📊 LAPORAN MIGRASI")
  console.log("=".repeat(50))
  console.log(`✅ Berhasil diinsert : ${berhasil}`)
  console.log(`⏭️  Dilewati          : ${dilewati}`)
  console.log(`❌ Error parse       : ${errorParse}`)
  console.log(`❌ Error insert      : ${gagalInsert}`)

  if (parseErrors.length > 0) {
    console.log("\nError parse (max 10):")
    parseErrors.slice(0, 10).forEach((e) => console.log(`  - ${e}`))
  }
  if (insertErrors.length > 0) {
    console.log("\nError insert:")
    insertErrors.forEach((e) => console.log(`  - ${e}`))
  }

  console.log("\n✅ Selesai!")
}

main()
  .catch((err) => {
    console.error("❌", err.message)
    process.exitCode = 1
  })
  .finally(() => db.end())
