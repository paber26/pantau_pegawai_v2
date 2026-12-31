import { Hono } from "hono"

import { jsonBody, requireAdmin, requireAuth } from "../auth"
import type { AppEnv } from "../env"
import { asObject, notFound, nowIso, reqUuid } from "../http"

const r = new Hono<AppEnv>()

interface PenugasanRow {
  id: string
  user_id: string
  kegiatan_id: string
  created_at: string
  u_id: string
  u_nama: string
  u_email: string
  u_jabatan: string | null
  u_unit_kerja: string | null
  u_role: string
  u_created_at: string
}

// Bentuk respons sama dengan `penugasan.select('*, users(*)')` di Supabase.
r.get("/api/penugasan", requireAuth, async (c) => {
  const kegiatanId = reqUuid(c.req.query(), "kegiatan_id", "querystring")
  const user = c.get("user")
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, u.id AS u_id, u.nama AS u_nama, u.email AS u_email, u.jabatan AS u_jabatan,
            u.unit_kerja AS u_unit_kerja, u.role AS u_role, u.created_at AS u_created_at
       FROM penugasan p JOIN users u ON u.id = p.user_id
      WHERE p.kegiatan_id = ? AND (? OR p.user_id = ?)
      ORDER BY u.nama ASC`
  )
    .bind(kegiatanId, user.role === "admin" ? 1 : 0, user.id)
    .all<PenugasanRow>()
  return c.json(
    results.map((row) => ({
      id: row.id,
      user_id: row.user_id,
      kegiatan_id: row.kegiatan_id,
      created_at: row.created_at,
      users: {
        id: row.u_id,
        nama: row.u_nama,
        email: row.u_email,
        jabatan: row.u_jabatan,
        unit_kerja: row.u_unit_kerja,
        role: row.u_role,
        created_at: row.u_created_at
      }
    }))
  )
})

r.post("/api/penugasan", requireAdmin, async (c) => {
  const b = asObject(await jsonBody(c))
  const row = await c.env.DB.prepare(
    "INSERT INTO penugasan (id, user_id, kegiatan_id, created_at) VALUES (?, ?, ?, ?) RETURNING *"
  )
    .bind(crypto.randomUUID(), reqUuid(b, "user_id"), reqUuid(b, "kegiatan_id"), nowIso())
    .first()
  return c.json(row)
})

r.delete("/api/penugasan", requireAdmin, async (c) => {
  const q = c.req.query()
  const { meta } = await c.env.DB.prepare("DELETE FROM penugasan WHERE user_id = ? AND kegiatan_id = ?")
    .bind(reqUuid(q, "user_id", "querystring"), reqUuid(q, "kegiatan_id", "querystring"))
    .run()
  if (!meta.changes) throw notFound("Penugasan tidak ditemukan.")
  return c.json({ success: true })
})

export default r
