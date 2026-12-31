/**
 * API Pawai di Cloudflare Workers + D1. Endpoint & bentuk respons sama dengan
 * API lama di VPS (server/), jadi aplikasi web & Android tidak perlu diubah.
 */
import { Hono } from "hono"
import { cors } from "hono/cors"

import type { AppEnv, Env } from "./env"
import { dbErrorMessage, HttpError } from "./http"
import { runScheduledReminders } from "./reminders"
import authRoutes from "./routes/auth"
import dashboardRoutes from "./routes/dashboard"
import dokumentasiRoutes from "./routes/dokumentasi"
import importRoutes from "./routes/import"
import kegiatanRoutes from "./routes/kegiatan"
import laporanRoutes from "./routes/laporan"
import mediaRoutes from "./routes/media"
import penugasanRoutes from "./routes/penugasan"
import pushRoutes from "./routes/push"
import userRoutes from "./routes/users"

/** Cocokkan origin dengan CORS_ORIGINS; `*` = wildcard (mis. http://localhost:*). */
export function originMatcher(patterns: string[]): (origin: string) => boolean {
  const regexes = patterns.map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`))
  return (origin) => regexes.some((r) => r.test(origin))
}

const app = new Hono<AppEnv>()

app.use("/api/*", async (c, next) => {
  // Gambar boleh diambil dari mana saja (dipakai langsung oleh <img>).
  if (c.req.path.startsWith("/api/images")) return cors({ origin: "*", allowMethods: ["GET"] })(c, next)
  const allowed = originMatcher(
    (c.env.CORS_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  )
  return cors({
    origin: (origin) => (allowed(origin) ? origin : null),
    allowMethods: ["GET", "POST", "PATCH", "DELETE"],
    allowHeaders: ["Authorization", "Content-Type"],
    maxAge: 600
  })(c, next)
})

app.get("/health", async (c) => {
  await c.env.DB.prepare("SELECT 1").first()
  return c.json({ status: "ok" })
})

for (const routes of [
  authRoutes,
  userRoutes,
  kegiatanRoutes,
  penugasanRoutes,
  laporanRoutes,
  dokumentasiRoutes,
  mediaRoutes,
  dashboardRoutes,
  importRoutes,
  pushRoutes
]) {
  app.route("/", routes)
}

app.notFound((c) => c.json({ error: `Route ${c.req.method}:${c.req.path} not found` }, 404))

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400)
  const dbErr = dbErrorMessage(err)
  if (dbErr) return c.json({ error: dbErr.message }, dbErr.status as 400)
  console.error(err)
  return c.json({ error: "Terjadi kesalahan pada server." }, 500)
})

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledReminders(env).then((msg) => console.log(msg)))
  }
} satisfies ExportedHandler<Env>
