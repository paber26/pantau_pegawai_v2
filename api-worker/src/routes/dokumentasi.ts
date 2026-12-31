import { Hono } from "hono"

import { jsonBody, requireAdmin, requireAuth } from "../auth"
import type { AppEnv } from "../env"
import { asObject, badRequest, forbidden, isUuid, notFound, nowIso, optDate, optString, optUuid, reqDate, reqString } from "../http"

const r = new Hono<AppEnv>()

// Bentuk respons sama dengan `dokumentasi.select('*, users(nama, jabatan, unit_kerja)')`,
// ditambah `deleted_by_nama` (nama yang menghapus; null bila tidak terhapus).
const SELECT_DOKUMENTASI = `
  SELECT d.*, u.nama AS u_nama, u.jabatan AS u_jabatan, u.unit_kerja AS u_unit_kerja, du.nama AS deleted_by_nama
    FROM dokumentasi d
    LEFT JOIN users u ON u.id = d.user_id
    LEFT JOIN users du ON du.id = d.deleted_by`

type DokRow = Record<string, unknown> & { u_nama: string | null; u_jabatan: string | null; u_unit_kerja: string | null }

function shape({ u_nama, u_jabatan, u_unit_kerja, ...row }: DokRow) {
  return { ...row, users: { nama: u_nama, jabatan: u_jabatan, unit_kerja: u_unit_kerja } }
}

const idParam = (id: string) => {
  if (!isUuid(id)) throw badRequest("Input tidak valid: params/id harus berupa UUID")
  return id.toLowerCase()
}

function dokumentasiBody(raw: unknown) {
  const b = asObject(raw)
  return {
    proyek: reqString(b, "proyek", { min: 1, max: 500 }).trim(),
    tanggal_kegiatan: reqDate(b, "tanggal_kegiatan"),
    image_url: optString(b, "image_url", { max: 2000 }) || null,
    catatan: optString(b, "catatan", { max: 10000 }) || null,
    link: optString(b, "link", { max: 2000 }) || null
  }
}

function parseBoolean(value: string | undefined, key: string): boolean | null {
  if (value === undefined || value === "") return null
  if (value === "true") return true
  if (value === "false") return false
  throw badRequest(`Input tidak valid: querystring/${key} harus boolean`)
}

/**
 * Semua user yang login bisa membaca semua dokumentasi (tanpa batas jumlah).
 * Dokumentasi yang dihapus tidak ikut; admin melihatnya lewat `?deleted=true`.
 * Urutan: per user → terbaru ditambahkan; dihapus → terbaru dihapus;
 * selain itu → tanggal kegiatan terbaru, lalu waktu penambahan terbaru.
 */
r.get("/api/dokumentasi", requireAuth, async (c) => {
  const q = c.req.query()
  const deleted = parseBoolean(q.deleted, "deleted") === true
  if (deleted && c.get("user").role !== "admin") throw forbidden("Hanya admin yang dapat melihat dokumentasi yang dihapus.")

  let year: number | null = null
  if (q.year !== undefined && q.year !== "") {
    year = Number(q.year)
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("Input tidak valid: querystring/year tidak valid")
  }
  const userId = optUuid(q, "user_id")
  const order = deleted ? "d.deleted_at DESC" : userId ? "d.created_at DESC" : "d.tanggal_kegiatan DESC, d.created_at DESC"

  const { results } = await c.env.DB.prepare(
    `${SELECT_DOKUMENTASI}
      WHERE d.deleted_at IS ${deleted ? "NOT NULL" : "NULL"}
        AND (?1 IS NULL OR d.tanggal_kegiatan >= ?1)
        AND (?2 IS NULL OR d.tanggal_kegiatan <= ?2)
        AND (?3 IS NULL OR d.user_id = ?3)
        AND (?4 IS NULL OR d.tanggal_kegiatan BETWEEN ?4 || '-01-01' AND ?4 || '-12-31')
      ORDER BY ${order}`
  )
    .bind(optDate(q, "from"), optDate(q, "to"), userId, year === null ? null : String(year))
    .all<DokRow>()
  return c.json(results.map(shape))
})

async function selectOne(db: D1Database, id: string) {
  const row = await db.prepare(`${SELECT_DOKUMENTASI} WHERE d.id = ?`).bind(id).first<DokRow>()
  return row ? shape(row) : null
}

// user_id dan pegawai_nama selalu diambil dari sesi login, bukan dari client.
r.post("/api/dokumentasi", requireAuth, async (c) => {
  const user = c.get("user")
  const b = dokumentasiBody(await jsonBody(c))
  const id = crypto.randomUUID()
  await c.env.DB.prepare(
    `INSERT INTO dokumentasi (id, user_id, pegawai_nama, proyek, tanggal_kegiatan, image_url, catatan, link, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, user.id, user.nama, b.proyek, b.tanggal_kegiatan, b.image_url, b.catatan, b.link, nowIso())
    .run()
  return c.json(await selectOne(c.env.DB, id))
})

// Dokumentasi yang sudah dihapus dianggap tidak ada (tidak bisa diubah/dihapus lagi).
async function assertOwner(db: D1Database, id: string, userId: string, isAdmin: boolean) {
  const row = await db.prepare("SELECT user_id FROM dokumentasi WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ user_id: string }>()
  if (!row) throw notFound("Dokumentasi tidak ditemukan.")
  if (!isAdmin && row.user_id !== userId) throw forbidden("Hanya pemilik yang dapat mengubah dokumentasi ini.")
}

// Hanya pemilik yang boleh mengubah (admin pun tidak, sama seperti aturan lama).
r.patch("/api/dokumentasi/:id", requireAuth, async (c) => {
  const id = idParam(c.req.param("id"))
  const b = dokumentasiBody(await jsonBody(c))
  await assertOwner(c.env.DB, id, c.get("user").id, false)
  await c.env.DB.prepare("UPDATE dokumentasi SET proyek = ?, tanggal_kegiatan = ?, image_url = ?, catatan = ?, link = ? WHERE id = ?")
    .bind(b.proyek, b.tanggal_kegiatan, b.image_url, b.catatan, b.link, id)
    .run()
  return c.json(await selectOne(c.env.DB, id))
})

// Pemilik atau admin boleh menghapus (soft delete; foto di Drive tidak disentuh).
r.delete("/api/dokumentasi/:id", requireAuth, async (c) => {
  const id = idParam(c.req.param("id"))
  const user = c.get("user")
  await assertOwner(c.env.DB, id, user.id, user.role === "admin")
  await c.env.DB.prepare("UPDATE dokumentasi SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL")
    .bind(nowIso(), user.id, id)
    .run()
  return c.json({ success: true })
})

// Mengembalikan dokumentasi yang dihapus (admin saja).
r.post("/api/dokumentasi/:id/restore", requireAdmin, async (c) => {
  const id = idParam(c.req.param("id"))
  const { meta } = await c.env.DB.prepare(
    "UPDATE dokumentasi SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL"
  )
    .bind(id)
    .run()
  if (!meta.changes) throw notFound("Dokumentasi yang dihapus tidak ditemukan.")
  return c.json(await selectOne(c.env.DB, id))
})

export default r
