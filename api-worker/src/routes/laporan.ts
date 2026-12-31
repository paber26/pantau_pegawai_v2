import { Hono } from "hono"

import { jsonBody, requireAuth } from "../auth"
import type { AppEnv } from "../env"
import { asObject, badRequest, isUuid, notFound, nowIso, optString, optTimestamp, optUuid, reqString, reqUuid } from "../http"

const r = new Hono<AppEnv>()

// Bentuk respons sama dengan `laporan.select('*, users(nama), kegiatan(judul)')`.
const SELECT_LAPORAN = `
  SELECT l.*, u.nama AS u_nama, k.judul AS k_judul
    FROM laporan l
    LEFT JOIN users u ON u.id = l.user_id
    LEFT JOIN kegiatan k ON k.id = l.kegiatan_id`

type LaporanRow = Record<string, unknown> & { u_nama: string | null; k_judul: string | null }

function shape({ u_nama, k_judul, ...row }: LaporanRow) {
  return { ...row, users: { nama: u_nama }, kegiatan: { judul: k_judul } }
}

// Pegawai hanya bisa melihat laporannya sendiri; admin bisa semua.
r.get("/api/laporan", requireAuth, async (c) => {
  const user = c.get("user")
  const q = c.req.query()
  const userId = user.role === "admin" ? optUuid(q, "user_id") : user.id
  const kegiatanId = optUuid(q, "kegiatan_id")
  const from = optTimestamp(q, "from")
  const to = optTimestamp(q, "to")
  const { results } = await c.env.DB.prepare(
    `${SELECT_LAPORAN}
      WHERE (?1 IS NULL OR l.user_id = ?1)
        AND (?2 IS NULL OR l.kegiatan_id = ?2)
        AND (?3 IS NULL OR l.created_at >= ?3)
        AND (?4 IS NULL OR l.created_at <= ?4)
      ORDER BY l.created_at DESC`
  )
    .bind(userId, kegiatanId, from, to)
    .all<LaporanRow>()
  return c.json(results.map(shape))
})

r.get("/api/laporan/:id", requireAuth, async (c) => {
  const id = c.req.param("id")
  if (!isUuid(id)) throw badRequest("Input tidak valid: params/id harus berupa UUID")
  const user = c.get("user")
  const row = await c.env.DB.prepare(`${SELECT_LAPORAN} WHERE l.id = ? AND (? OR l.user_id = ?)`)
    .bind(id.toLowerCase(), user.role === "admin" ? 1 : 0, user.id)
    .first<LaporanRow>()
  if (!row) throw notFound("Laporan tidak ditemukan.")
  return c.json(shape(row))
})

r.post("/api/laporan", requireAuth, async (c) => {
  const b = asObject(await jsonBody(c))
  const id = crypto.randomUUID()
  await c.env.DB.prepare(
    "INSERT INTO laporan (id, user_id, kegiatan_id, image_url, deskripsi, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(
      id,
      c.get("user").id,
      reqUuid(b, "kegiatan_id"),
      reqString(b, "image_url", { min: 1, max: 2000 }),
      optString(b, "deskripsi", { max: 5000 }) || null,
      nowIso()
    )
    .run()
  const row = await c.env.DB.prepare(`${SELECT_LAPORAN} WHERE l.id = ?`).bind(id).first<LaporanRow>()
  return c.json(shape(row!))
})

export default r
