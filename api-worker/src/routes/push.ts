/**
 * Pengaturan pengingat harian dari aplikasi (notifikasi web).
 *
 * GET  /api/push/config          kunci publik VAPID + jadwal pengingat
 * POST /api/push/subscriptions   aktifkan pengingat di perangkat ini
 * POST /api/push/unsubscribe     matikan pengingat di perangkat ini
 * POST /api/push/test            kirim notifikasi uji ke perangkat ini
 */
import { Hono } from "hono"

import { jsonBody, requireAuth } from "../auth"
import type { AppEnv } from "../env"
import { asObject, badRequest, HttpError, nowIso, reqString } from "../http"
import { isAllowedPushEndpoint, PushGoneError, sendPush } from "../push"
import { describeDays, reminderConfig, vapidKeys } from "../reminders"

const r = new Hono<AppEnv>()

r.get("/api/push/config", requireAuth, (c) => {
  const vapid = vapidKeys(c.env)
  const reminder = reminderConfig(c.env)
  return c.json({
    enabled: vapid !== null,
    public_key: vapid?.publicKey ?? null,
    reminder_time: reminder.time,
    reminder_days: reminder.days,
    reminder_days_label: describeDays(reminder.days)
  })
})

r.post("/api/push/subscriptions", requireAuth, async (c) => {
  if (!vapidKeys(c.env)) throw new HttpError(503, "Pengingat harian belum diaktifkan di server.")
  const user = c.get("user")
  const b = asObject(await jsonBody(c))
  const endpoint = reqString(b, "endpoint", { max: 1000 })
  const keys = asObject(b.keys)
  const p256dh = reqString(keys, "p256dh", { min: 1, max: 200 })
  const auth = reqString(keys, "auth", { min: 1, max: 100 })
  if (!isAllowedPushEndpoint(endpoint)) throw badRequest("Alamat layanan notifikasi tidak dikenal.")

  // Satu perangkat (endpoint) hanya milik satu sesi: login ulang/ganti akun memindahkan langganannya.
  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth`
  )
    .bind(crypto.randomUUID(), user.id, user.sessionId, endpoint, p256dh, auth, nowIso())
    .run()
  return c.json({ success: true })
})

r.post("/api/push/unsubscribe", requireAuth, async (c) => {
  const endpoint = reqString(asObject(await jsonBody(c)), "endpoint", { max: 1000 })
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(endpoint, c.get("user").id).run()
  return c.json({ success: true })
})

r.post("/api/push/test", requireAuth, async (c) => {
  const vapid = vapidKeys(c.env)
  if (!vapid) throw new HttpError(503, "Pengingat harian belum diaktifkan di server.")
  const user = c.get("user")
  const { success } = await c.env.RL_SENSITIVE.limit({ key: `push-test|${user.sessionId}` })
  if (!success) throw new HttpError(429, "Terlalu sering. Coba lagi sebentar lagi.")

  const { results } = await c.env.DB.prepare("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE session_id = ?")
    .bind(user.sessionId)
    .all<{ id: string; endpoint: string; p256dh: string; auth: string }>()
  if (results.length === 0) throw badRequest("Pengingat belum aktif di perangkat ini.")

  const reminder = reminderConfig(c.env)
  let sent = 0
  for (const row of results) {
    try {
      await sendPush(
        row,
        {
          title: "Notifikasi Pawai aktif",
          body: `Pengingat dikirim ${describeDays(reminder.days)} pukul ${reminder.time.replace(":", ".")} bila belum ada dokumentasi hari itu.`,
          url: "/#/pegawai/dokumentasi",
          tag: "pengingat-uji"
        },
        vapid
      )
      sent++
    } catch (err) {
      if (err instanceof PushGoneError) await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(row.id).run()
      else console.warn("Notifikasi uji gagal:", err instanceof Error ? err.message : err)
    }
  }
  if (sent === 0) throw new HttpError(502, "Notifikasi uji gagal dikirim. Matikan lalu aktifkan lagi pengingat, kemudian coba lagi.")
  return c.json({ sent })
})

export default r
