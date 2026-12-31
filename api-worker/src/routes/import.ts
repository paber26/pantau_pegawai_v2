/**
 * Import data dari Google Sheets. Body: { targetTable, rows: [{ kolom: nilai }] },
 * dikirim per batch oleh aplikasi. Setiap baris disimpan terpisah, jadi satu
 * baris gagal tidak menggagalkan baris lain.
 */
import { Hono } from "hono"

import { jsonBody, requireAdmin } from "../auth"
import type { AppEnv } from "../env"
import { asObject, badRequest, dbErrorMessage, isUuid, nowIso } from "../http"
import { normalizeDate } from "../time"

type ColumnType = "text" | "date" | "uuid"

interface ImportableTable {
  columns: Record<string, ColumnType>
  required: string[]
}

// Hanya tabel & kolom ini yang boleh diisi lewat import.
const IMPORTABLE: Record<string, ImportableTable> = {
  kegiatan: {
    columns: { judul: "text", deskripsi: "text", deadline: "date" },
    required: ["judul", "deadline"]
  },
  dokumentasi: {
    columns: { user_id: "uuid", proyek: "text", tanggal_kegiatan: "date", catatan: "text", link: "text", image_url: "text" },
    required: ["user_id", "proyek", "tanggal_kegiatan"]
  }
}

function prepareRow(table: ImportableTable, row: Record<string, unknown>): Record<string, string | null> {
  const values: Record<string, string | null> = {}
  for (const [column, raw] of Object.entries(row)) {
    const type = table.columns[column]
    if (!type) throw new Error(`Kolom '${column}' tidak dikenal`)
    const text = raw === null || raw === undefined ? "" : String(raw).trim()
    if (text === "") {
      values[column] = null
    } else if (type === "date") {
      const date = normalizeDate(text)
      if (!date) throw new Error(`Format tanggal tidak valid pada kolom '${column}': ${text}`)
      values[column] = date
    } else if (type === "uuid") {
      if (!isUuid(text)) throw new Error(`Data tidak valid: '${column}' harus berupa UUID`)
      values[column] = text.toLowerCase()
    } else {
      values[column] = text
    }
  }
  for (const column of table.required) {
    if (!values[column]) throw new Error(`Kolom '${column}' wajib diisi`)
  }
  return values
}

const r = new Hono<AppEnv>()

r.post("/api/import", requireAdmin, async (c) => {
  const body = asObject(await jsonBody(c))
  const targetTable = body.targetTable
  const rows = body.rows
  if (typeof targetTable !== "string") throw badRequest("Input tidak valid: body/targetTable wajib diisi")
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 1000) {
    throw badRequest("Input tidak valid: body/rows harus berisi 1-1000 baris")
  }
  const table = IMPORTABLE[targetTable]
  if (!table) {
    throw badRequest(`Import ke tabel '${targetTable}' tidak didukung. Tabel yang didukung: ${Object.keys(IMPORTABLE).join(", ")}`)
  }

  const db = c.env.DB
  const errors: { rowIndex: number; data: unknown; message: string }[] = []
  const valid: { index: number; values: Record<string, string | null> }[] = []
  for (const [index, row] of rows.entries()) {
    try {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Baris harus berupa object")
      valid.push({ index, values: prepareRow(table, row as Record<string, unknown>) })
    } catch (err) {
      errors.push({ rowIndex: index, data: row, message: (err as Error).message })
    }
  }

  // Cek user_id sekaligus (D1 Free membatasi jumlah query per request), lalu
  // simpan semua baris valid dalam satu batch.
  let toInsert = valid
  if (targetTable === "dokumentasi" && valid.length > 0) {
    const ids = [...new Set(valid.map((v) => v.values.user_id))]
    const { results } = await db.prepare("SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .all<{ id: string }>()
    const known = new Set(results.map((u) => u.id))
    toInsert = valid.filter((v) => {
      if (known.has(v.values.user_id!)) return true
      errors.push({ rowIndex: v.index, data: rows[v.index], message: "Data terkait tidak ditemukan." })
      return false
    })
  }

  const statement = ({ values }: { values: Record<string, string | null> }) => {
    const columns = ["id", ...Object.keys(values), "created_at"]
    const params: (string | null)[] = [crypto.randomUUID(), ...Object.values(values), nowIso()]
    const placeholders = columns.map(() => "?")
    if (targetTable === "dokumentasi") {
      // Isi pegawai_nama dari profil user, sama seperti input lewat aplikasi.
      columns.push("pegawai_nama")
      placeholders.push("(SELECT nama FROM users WHERE id = ?)")
      params.push(values.user_id ?? null)
    }
    // Nama kolom aman: hanya berasal dari whitelist IMPORTABLE.
    return db.prepare(`INSERT INTO ${targetTable} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`).bind(...params)
  }

  let imported = 0
  if (toInsert.length > 0) {
    try {
      await db.batch(toInsert.map(statement))
      imported = toInsert.length
    } catch {
      // Batch gagal seluruhnya (mis. satu baris melanggar constraint): ulangi per baris.
      for (const item of toInsert) {
        try {
          await statement(item).run()
          imported++
        } catch (err) {
          errors.push({ rowIndex: item.index, data: rows[item.index], message: dbErrorMessage(err)?.message ?? (err as Error).message })
        }
      }
    }
  }
  errors.sort((a, b) => a.rowIndex - b.rowIndex)
  return c.json({ success: true, imported, failed: errors.length, errors })
})

export default r
