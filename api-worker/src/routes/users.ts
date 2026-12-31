/** Data pegawai (tabel users), termasuk tambah/ubah/hapus/reset password oleh admin. */
import { Hono } from "hono"

import { jsonBody, MIN_PASSWORD_LENGTH, requireAdmin, requireAuth, USER_COLUMNS } from "../auth"
import { hashPassword } from "../crypto"
import type { AppEnv } from "../env"
import { asObject, badRequest, isUuid, notFound, nowIso, optString, reqRole, reqString } from "../http"

const r = new Hono<AppEnv>()

const idParam = (id: string) => {
  if (!isUuid(id)) throw badRequest("Input tidak valid: params/id harus berupa UUID")
  return id.toLowerCase()
}

// Semua user yang login boleh membaca daftar pegawai (dipakai untuk filter dokumentasi).
r.get("/api/users", requireAuth, async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY nama ASC`).all()
  return c.json(results)
})

r.get("/api/users/:id", requireAuth, async (c) => {
  const user = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).bind(idParam(c.req.param("id"))).first()
  if (!user) throw notFound("Pegawai tidak ditemukan.")
  return c.json(user)
})

r.post("/api/users", requireAdmin, async (c) => {
  const b = asObject(await jsonBody(c))
  const nama = reqString(b, "nama", { min: 1, max: 200 }).trim()
  const email = reqString(b, "email", { min: 3, max: 320 }).trim()
  const password = reqString(b, "password", { min: MIN_PASSWORD_LENGTH, max: 200 })
  const jabatan = optString(b, "jabatan", { max: 500 }) || null
  const unitKerja = optString(b, "unit_kerja", { max: 500 }) || null
  const role = b.role === undefined ? "pegawai" : reqRole(b)
  if (!email.includes("@")) throw badRequest("Format email tidak valid.")

  const user = await c.env.DB.prepare(
    `INSERT INTO users (id, nama, email, jabatan, unit_kerja, role, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${USER_COLUMNS}`
  )
    .bind(crypto.randomUUID(), nama, email, jabatan, unitKerja, role, await hashPassword(password), nowIso())
    .first()
  return c.json({ success: true, user })
})

// Hanya admin: mencegah pegawai mengubah role dirinya sendiri menjadi admin.
r.patch("/api/users/:id", requireAdmin, async (c) => {
  const id = idParam(c.req.param("id"))
  const b = asObject(await jsonBody(c))
  const user = await c.env.DB.prepare(
    `UPDATE users SET nama = ?, jabatan = ?, unit_kerja = ?, role = ? WHERE id = ? RETURNING ${USER_COLUMNS}`
  )
    .bind(
      reqString(b, "nama", { min: 1, max: 200 }).trim(),
      optString(b, "jabatan", { max: 500 }) || null,
      optString(b, "unit_kerja", { max: 500 }) || null,
      reqRole(b),
      id
    )
    .first()
  if (!user) throw notFound("Pegawai tidak ditemukan.")
  return c.json(user)
})

r.delete("/api/users/:id", requireAdmin, async (c) => {
  const id = idParam(c.req.param("id"))
  if (id === c.get("user").id) throw badRequest("Tidak bisa menghapus akun sendiri.")
  // Cascade: sesi, penugasan, laporan, dan dokumentasi user ikut terhapus.
  const { meta } = await c.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run()
  if (!meta.changes) throw notFound("Pegawai tidak ditemukan.")
  return c.json({ success: true })
})

r.post("/api/users/:id/reset-password", requireAdmin, async (c) => {
  const id = idParam(c.req.param("id"))
  const password = reqString(asObject(await jsonBody(c)), "new_password", { max: 200 })
  if (password.length < MIN_PASSWORD_LENGTH) throw badRequest(`Password minimal ${MIN_PASSWORD_LENGTH} karakter.`)
  const [update] = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(password), id),
    // Paksa login ulang di semua perangkat dengan password baru.
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id)
  ])
  if (!update?.meta.changes) throw notFound("Pegawai tidak ditemukan.")
  return c.json({ success: true, message: "Password berhasil diubah" })
})

export default r
