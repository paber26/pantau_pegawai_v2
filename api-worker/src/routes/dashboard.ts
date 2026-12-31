import { Hono } from "hono"

import { requireAdmin } from "../auth"
import type { AppEnv } from "../env"
import { localTime } from "../time"

const r = new Hono<AppEnv>()

/**
 * Statistik dashboard admin. "Belum upload" = pegawai yang belum punya
 * dokumentasi dengan tanggal kegiatan hari ini (zona waktu APP_TIMEZONE).
 */
r.get("/api/dashboard/stats", requireAdmin, async (c) => {
  const today = localTime(new Date(), c.env.APP_TIMEZONE || "Asia/Makassar").date
  const row = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE role = 'pegawai') AS total_pegawai,
       (SELECT COUNT(*) FROM kegiatan) AS jumlah_proyek,
       (SELECT COUNT(*) FROM dokumentasi WHERE deleted_at IS NULL) AS total_dokumentasi,
       (SELECT COUNT(*) FROM users u
         WHERE u.role = 'pegawai'
           AND NOT EXISTS (SELECT 1 FROM dokumentasi d
                            WHERE d.user_id = u.id AND d.tanggal_kegiatan = ?1 AND d.deleted_at IS NULL)
       ) AS pegawai_belum_upload`
  )
    .bind(today)
    .first<Record<string, number>>()
  return c.json({ ...row, tanggal: today })
})

export default r
