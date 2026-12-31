/**
 * Ekspor data PostgreSQL ke file SQL untuk D1 (api-worker/migrations/0001_init.sql).
 * Hanya data inti: users, kegiatan, penugasan, laporan, dokumentasi. Sesi,
 * langganan push, dan riwayat pengingat tidak ikut (pegawai cukup login ulang).
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/export-d1-sql.ts > data.sql
 *   cd ../api-worker && npx wrangler d1 execute pawai-db --remote --file=../server/data.sql
 *
 * Waktu ditulis sebagai ISO 8601 UTC dengan milidetik (format yang dipakai Worker).
 */
import pg from "pg"

pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

const TS = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`

const TABLES: { name: string; columns: string[]; select: string }[] = [
  {
    name: "users",
    columns: ["id", "nama", "email", "jabatan", "unit_kerja", "role", "password_hash", "created_at"],
    select: `SELECT id, nama, email, jabatan, unit_kerja, role, password_hash, ${TS("created_at")} FROM users ORDER BY created_at, id`
  },
  {
    name: "kegiatan",
    columns: ["id", "judul", "deskripsi", "deadline", "created_at"],
    select: `SELECT id, judul, deskripsi, deadline, ${TS("created_at")} FROM kegiatan ORDER BY created_at, id`
  },
  {
    name: "penugasan",
    columns: ["id", "user_id", "kegiatan_id", "created_at"],
    select: `SELECT id, user_id, kegiatan_id, ${TS("created_at")} FROM penugasan ORDER BY created_at, id`
  },
  {
    name: "laporan",
    columns: ["id", "user_id", "kegiatan_id", "image_url", "deskripsi", "created_at"],
    select: `SELECT id, user_id, kegiatan_id, image_url, deskripsi, ${TS("created_at")} FROM laporan ORDER BY created_at, id`
  },
  {
    name: "dokumentasi",
    columns: ["id", "user_id", "pegawai_nama", "proyek", "tanggal_kegiatan", "image_url", "catatan", "link", "created_at", "deleted_at", "deleted_by"],
    select: `SELECT id, user_id, pegawai_nama, proyek, tanggal_kegiatan, image_url, catatan, link, ${TS("created_at")},
                    CASE WHEN deleted_at IS NULL THEN NULL ELSE to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS deleted_at,
                    deleted_by
               FROM dokumentasi ORDER BY created_at, id`
  }
]

const literal = (v: unknown) => (v === null || v === undefined ? "NULL" : `'${String(v).replace(/'/g, "''")}'`)

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error("DATABASE_URL belum diset")
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    const out: string[] = []
    for (const table of TABLES) {
      const { rows } = await db.query(table.select)
      console.error(`${table.name}: ${rows.length} baris`)
      // Satu INSERT per 50 baris agar tidak melebihi batas panjang statement D1.
      for (let i = 0; i < rows.length; i += 50) {
        const values = rows
          .slice(i, i + 50)
          .map((row) => `(${table.columns.map((c) => literal(row[c])).join(", ")})`)
          .join(",\n  ")
        out.push(`INSERT INTO ${table.name} (${table.columns.join(", ")}) VALUES\n  ${values};`)
      }
    }
    process.stdout.write(out.join("\n") + "\n")
  } finally {
    await db.end()
  }
}

main().catch((err) => {
  console.error(`❌ ${(err as Error).message}`)
  process.exitCode = 1
})
