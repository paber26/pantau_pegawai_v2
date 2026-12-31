import { Hono } from "hono"

import { createSession, jsonBody, MIN_PASSWORD_LENGTH, requireAuth, USER_COLUMNS } from "../auth"
import { hashPassword, needsRehash, verifyPassword } from "../crypto"
import type { AppEnv } from "../env"
import { asObject, badRequest, HttpError, notFound, nowIso, reqString } from "../http"

const r = new Hono<AppEnv>()

r.post("/api/auth/login", async (c) => {
  const body = asObject(await jsonBody(c))
  const email = reqString(body, "email", { min: 1, max: 320 }).trim()
  const password = reqString(body, "password", { min: 1, max: 200 })

  // Pegawai satu kantor biasanya berbagi satu IP publik: batasi per IP + email.
  const ip = c.req.header("cf-connecting-ip") ?? "local"
  const { success } = await c.env.RL_LOGIN.limit({ key: `${ip}|${email.toLowerCase()}` })
  if (!success) throw new HttpError(429, "Terlalu banyak percobaan login. Coba lagi sebentar lagi.")

  const row = await c.env.DB.prepare(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE lower(email) = lower(?)`)
    .bind(email)
    .first<Record<string, unknown> & { id: string; password_hash: string | null }>()
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    throw new HttpError(401, "Email atau kata sandi salah.")
  }
  const { password_hash, ...user } = row

  const db = c.env.DB
  const tasks: Promise<unknown>[] = [db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(user.id, nowIso()).run()]
  if (needsRehash(password_hash)) {
    tasks.push(db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(password), user.id).run())
  }
  c.executionCtx.waitUntil(Promise.all(tasks))

  const token = await createSession(c, user.id)
  return c.json({ token, user })
})

r.get("/api/auth/me", requireAuth, async (c) => {
  const user = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).bind(c.get("user").id).first()
  if (!user) throw notFound("User tidak ditemukan.")
  return c.json({ user })
})

// Ganti password sendiri. Sesi perangkat ini tetap; sesi lain dimatikan.
r.post("/api/auth/change-password", requireAuth, async (c) => {
  const user = c.get("user")
  const { success } = await c.env.RL_SENSITIVE.limit({ key: `ganti-password|${user.id}` })
  if (!success) throw new HttpError(429, "Terlalu banyak percobaan. Coba lagi sebentar lagi.")

  const body = asObject(await jsonBody(c))
  const current = reqString(body, "current_password", { max: 200 })
  const next = reqString(body, "new_password", { max: 200 })
  if (next.length < MIN_PASSWORD_LENGTH) throw badRequest(`Password baru minimal ${MIN_PASSWORD_LENGTH} karakter.`)

  const row = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string | null }>()
  // 400, bukan 401: aplikasi menganggap 401 sebagai sesi habis lalu logout.
  if (!(await verifyPassword(current, row?.password_hash ?? null))) throw badRequest("Password lama salah.")
  if (next === current) throw badRequest("Password baru harus berbeda dari password lama.")

  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(next), user.id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?").bind(user.id, user.sessionId)
  ])
  return c.json({ success: true, message: "Password berhasil diubah" })
})

r.post("/api/auth/logout", requireAuth, async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(c.get("user").sessionId).run()
  return c.json({ success: true })
})

export default r
