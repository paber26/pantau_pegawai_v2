/**
 * Pengingat harian: pada REMINDER_TIME di hari REMINDER_DAYS, pegawai yang
 * belum punya dokumentasi hari itu mendapat notifikasi di perangkat yang
 * mengaktifkan pengingat. Dipanggil Cron Trigger tiap 30 menit.
 */
import type { Env } from "./env"
import { nowIso } from "./http"
import { PushGoneError, sendPush, type PushMessage, type VapidKeys } from "./push"
import { localTime } from "./time"

/** Lewati pengingat bila terlambat lebih dari 3 jam (agar tidak masuk malam hari). */
const LATE_LIMIT_MINUTES = 180

export interface ReminderConfig {
  time: string
  days: number[]
}

/** REMINDER_TIME="15:00", REMINDER_DAYS="1-5" atau "1,2,3" (1 = Senin). Nilai rusak → default. */
export function reminderConfig(env: Env): ReminderConfig {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(env.REMINDER_TIME ?? "") ? env.REMINDER_TIME : "15:00"
  const days = new Set<number>()
  for (const part of (env.REMINDER_DAYS || "1-5").split(",").map((p) => p.trim())) {
    const range = /^([1-7])(?:-([1-7]))?$/.exec(part)
    if (!range) return { time, days: [1, 2, 3, 4, 5] }
    for (let d = Number(range[1]); d <= Number(range[2] ?? range[1]); d++) days.add(d)
  }
  return { time, days: days.size > 0 ? [...days].sort((a, b) => a - b) : [1, 2, 3, 4, 5] }
}

export function vapidKeys(env: Env): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim()
  const privateKey = env.VAPID_PRIVATE_KEY?.trim()
  if (!publicKey || !privateKey) return null
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT?.trim() || env.PUBLIC_API_URL }
}

const HARI = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"]

/** [1,2,3,4,5] → "Senin–Jumat"; hari tidak berurutan → "Senin, Rabu, Jumat". */
export function describeDays(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b)
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1)
  if (sorted.length > 2 && consecutive) return `${HARI[sorted[0]! - 1]}–${HARI[sorted[sorted.length - 1]! - 1]}`
  return sorted.map((d) => HARI[d - 1]).join(", ")
}

/** Tanggal lokal bila pengingat hari ini sudah waktunya dikirim; selain itu `null`. */
export function reminderDueDate(now: Date, timeZone: string, reminder: ReminderConfig): string | null {
  const local = localTime(now, timeZone)
  const [hour, minute] = reminder.time.split(":").map(Number)
  const due = hour! * 60 + minute!
  if (!reminder.days.includes(local.weekday)) return null
  if (local.minutes < due || local.minutes >= due + LATE_LIMIT_MINUTES) return null
  return local.date
}

export function reminderMessage(nama: string, tanggal: string): PushMessage {
  const hari = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${tanggal}T00:00:00Z`)
  )
  const sapaan = nama.trim().split(/\s+/)[0] || "Anda"
  return {
    title: "Pengingat Dokumentasi",
    body: `Halo ${sapaan}, dokumentasi hari ini (${hari}) belum ada. Ketuk untuk mengunggah.`,
    url: "/#/pegawai/dokumentasi",
    tag: "pengingat-harian"
  }
}

/** Jalankan dari Cron Trigger. Sekali per tanggal (dicatat di reminder_runs). */
export async function runScheduledReminders(env: Env, now = new Date()): Promise<string> {
  const vapid = vapidKeys(env)
  if (!vapid) return "VAPID belum diisi; pengingat tidak aktif."
  const tanggal = reminderDueDate(now, env.APP_TIMEZONE || "Asia/Makassar", reminderConfig(env))
  if (!tanggal) return "Belum waktunya."

  const db = env.DB
  const run = await db.prepare("INSERT INTO reminder_runs (tanggal, started_at) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(tanggal, nowIso()).run()
  if (!run.meta.changes) return `Pengingat ${tanggal} sudah dikirim.`

  const { results } = await db
    .prepare(
      `SELECT ps.id, u.nama, ps.endpoint, ps.p256dh, ps.auth
         FROM push_subscriptions ps
         JOIN users u ON u.id = ps.user_id
         JOIN sessions s ON s.id = ps.session_id AND s.expires_at > ?2
        WHERE u.role = 'pegawai'
          AND NOT EXISTS (SELECT 1 FROM dokumentasi d
                           WHERE d.user_id = u.id AND d.tanggal_kegiatan = ?1 AND d.deleted_at IS NULL)`
    )
    .bind(tanggal, nowIso())
    .all<{ id: string; nama: string; endpoint: string; p256dh: string; auth: string }>()

  let sent = 0
  let failed = 0
  const gone: string[] = []
  for (const row of results) {
    try {
      await sendPush(row, reminderMessage(row.nama, tanggal), vapid)
      sent++
    } catch (err) {
      if (err instanceof PushGoneError) gone.push(row.id)
      else {
        failed++
        console.warn(`Pengingat untuk ${row.nama} gagal:`, err instanceof Error ? err.message : err)
      }
    }
  }
  const statements = [db.prepare("UPDATE reminder_runs SET sent = ?, failed = ? WHERE tanggal = ?").bind(sent, failed, tanggal)]
  if (gone.length > 0) {
    statements.push(db.prepare("DELETE FROM push_subscriptions WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(gone)))
  }
  await db.batch(statements)
  return `Pengingat ${tanggal}: ${sent} terkirim, ${failed} gagal, ${gone.length} langganan dihapus.`
}
