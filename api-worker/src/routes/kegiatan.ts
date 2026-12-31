import { Hono } from "hono"

import { jsonBody, requireAdmin, requireAuth } from "../auth"
import type { AppEnv } from "../env"
import { asObject, badRequest, forbidden, isUuid, notFound, nowIso, optString, optUuid, reqDate, reqString } from "../http"

const r = new Hono<AppEnv>()

const idParam = (id: string) => {
  if (!isUuid(id)) throw badRequest("Input tidak valid: params/id harus berupa UUID")
  return id.toLowerCase()
}

function kegiatanBody(raw: unknown) {
  const b = asObject(raw)
  return {
    judul: reqString(b, "judul", { min: 1, max: 500 }).trim(),
    deskripsi: optString(b, "deskripsi", { max: 5000 }) || null,
    deadline: reqDate(b, "deadline")
  }
}

// ?assigned_to=<userId> → kegiatan yang ditugaskan ke user tersebut
// (pegawai hanya boleh melihat penugasannya sendiri).
r.get("/api/kegiatan", requireAuth, async (c) => {
  const assignedTo = optUuid(c.req.query(), "assigned_to")
  if (assignedTo) {
    const user = c.get("user")
    if (user.role !== "admin" && assignedTo !== user.id) throw forbidden()
    const { results } = await c.env.DB.prepare(
      `SELECT k.* FROM penugasan p JOIN kegiatan k ON k.id = p.kegiatan_id
        WHERE p.user_id = ? ORDER BY k.deadline ASC`
    )
      .bind(assignedTo)
      .all()
    return c.json(results)
  }
  const { results } = await c.env.DB.prepare("SELECT * FROM kegiatan ORDER BY deadline ASC").all()
  return c.json(results)
})

r.get("/api/kegiatan/:id", requireAuth, async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM kegiatan WHERE id = ?").bind(idParam(c.req.param("id"))).first()
  if (!row) throw notFound("Kegiatan tidak ditemukan.")
  return c.json(row)
})

r.post("/api/kegiatan", requireAdmin, async (c) => {
  const b = kegiatanBody(await jsonBody(c))
  const row = await c.env.DB.prepare(
    "INSERT INTO kegiatan (id, judul, deskripsi, deadline, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *"
  )
    .bind(crypto.randomUUID(), b.judul, b.deskripsi, b.deadline, nowIso())
    .first()
  return c.json(row)
})

// Tambah banyak proyek sekaligus; judul yang sudah ada dilewati.
// Didaftarkan sebelum `/:id` agar "bulk" tidak dianggap sebagai id.
r.post("/api/kegiatan/bulk", requireAdmin, async (c) => {
  const b = asObject(await jsonBody(c))
  const deadline = reqDate(b, "deadline")
  const list = b.judul_list
  if (!Array.isArray(list) || list.length > 1000 || !list.every((j) => typeof j === "string" && j.length >= 1 && j.length <= 500)) {
    throw badRequest("Input tidak valid: body/judul_list harus berupa daftar judul (maks. 1000)")
  }
  const { results } = await c.env.DB.prepare("SELECT judul FROM kegiatan").all<{ judul: string }>()
  const existing = new Set(results.map((row) => row.judul))
  const newItems = [...new Set(list as string[])].filter((judul) => !existing.has(judul))

  const now = nowIso()
  const insert = c.env.DB.prepare("INSERT INTO kegiatan (id, judul, deadline, created_at) VALUES (?, ?, ?, ?)")
  for (let i = 0; i < newItems.length; i += 100) {
    await c.env.DB.batch(newItems.slice(i, i + 100).map((judul) => insert.bind(crypto.randomUUID(), judul, deadline, now)))
  }
  return c.json({ inserted: newItems.length, skipped: list.length - newItems.length })
})

r.patch("/api/kegiatan/:id", requireAdmin, async (c) => {
  const id = idParam(c.req.param("id"))
  const b = kegiatanBody(await jsonBody(c))
  const row = await c.env.DB.prepare("UPDATE kegiatan SET judul = ?, deskripsi = ?, deadline = ? WHERE id = ? RETURNING *")
    .bind(b.judul, b.deskripsi, b.deadline, id)
    .first()
  if (!row) throw notFound("Kegiatan tidak ditemukan.")
  return c.json(row)
})

r.delete("/api/kegiatan/:id", requireAdmin, async (c) => {
  const { meta } = await c.env.DB.prepare("DELETE FROM kegiatan WHERE id = ?").bind(idParam(c.req.param("id"))).run()
  if (!meta.changes) throw notFound("Kegiatan tidak ditemukan.")
  return c.json({ success: true })
})

export default r
