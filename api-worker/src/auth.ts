/**
 * Login berbasis token sesi (opaque), sama dengan API lama: token acak dikirim
 * ke client, database hanya menyimpan hash SHA-256-nya. Sesi berlaku
 * SESSION_TTL_DAYS hari dan diperpanjang paling sering sekali per jam.
 */
import type { Context, MiddlewareHandler } from "hono"

import { randomToken, sha256Hex } from "./crypto"
import type { AppEnv, AuthUser } from "./env"
import { badRequest, forbidden, nowIso, unauthorized } from "./http"

/** Kolom profil user yang boleh dikirim ke client (tanpa password_hash). */
export const USER_COLUMNS = "id, nama, email, jabatan, unit_kerja, role, created_at"

export const MIN_PASSWORD_LENGTH = 6

const ttlDays = (c: Context<AppEnv>) => Number(c.env.SESSION_TTL_DAYS || 30)
const addDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

export async function createSession(c: Context<AppEnv>, userId: string): Promise<string> {
  const token = randomToken()
  const now = nowIso()
  await c.env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at, last_used_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(crypto.randomUUID(), userId, await sha256Hex(token), addDays(ttlDays(c)), now, now)
    .run()
  return token
}

function bearerToken(c: Context<AppEnv>): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(c.req.header("authorization") ?? "")
  return match ? match[1]!.trim() : null
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearerToken(c)
  if (!token) throw unauthorized()

  const row = await c.env.DB.prepare(
    `SELECT u.id, u.nama, u.email, u.role, s.id AS sessionId, s.last_used_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`
  )
    .bind(await sha256Hex(token), nowIso())
    .first<AuthUser & { last_used_at: string }>()
  if (!row) throw unauthorized()

  if (Date.now() - Date.parse(row.last_used_at) > 60 * 60 * 1000) {
    const extend = c.env.DB.prepare("UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?")
      .bind(nowIso(), addDays(ttlDays(c)), row.sessionId)
      .run()
    c.executionCtx.waitUntil(extend)
  }

  c.set("user", { id: row.id, nama: row.nama, email: row.email, role: row.role, sessionId: row.sessionId })
  await next()
}

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  await requireAuth(c, async () => {
    if (c.get("user").role !== "admin") throw forbidden("Hanya admin yang dapat melakukan aksi ini.")
    await next()
  })
}

/** Body JSON; body kosong dianggap `{}` (aplikasi lama mengirim Content-Type JSON tanpa body). */
export async function jsonBody(c: Context<AppEnv>): Promise<unknown> {
  const text = await c.req.text()
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest("Body JSON tidak valid.")
  }
}
