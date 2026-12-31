/**
 * Upload foto ke Google Drive & proxy gambar.
 *
 * POST /api/uploads                         multipart: file, tanggal (yyyy-MM-dd), filename
 * GET  /api/images?id=<driveFileId>         foto asli (publik, untuk <img>)
 * GET  /api/images/thumb?id=<driveFileId>   thumbnail kecil untuk daftar
 *
 * Gambar di-cache di edge Cloudflare (Cache API) agar Drive tidak dipanggil
 * berulang untuk foto yang sama.
 */
import { Hono, type Context } from "hono"

import { requireAuth } from "../auth"
import { driveConfigured, getImage, getThumbnail, uploadFile } from "../drive"
import type { AppEnv } from "../env"
import { badRequest, HttpError, notFound } from "../http"

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/
const THUMBNAIL_SIZE = 320
const CACHE_LONG = "public, max-age=2592000, immutable"

const r = new Hono<AppEnv>()

function requireDrive(c: Context<AppEnv>, message: string) {
  if (!driveConfigured(c.env)) throw new HttpError(503, message)
}

r.post("/api/uploads", requireAuth, async (c) => {
  requireDrive(c, "Upload foto belum dikonfigurasi di server.")
  if (!(c.req.header("content-type") ?? "").startsWith("multipart/form-data")) {
    throw badRequest("Request harus multipart/form-data.")
  }
  const form = await c.req.formData()
  const file = form.get("file")
  if (!file || typeof file === "string" || file.size === 0) throw badRequest("File foto tidak ada.")
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "Ukuran foto maksimal 10 MB.")
  const tanggal = String(form.get("tanggal") ?? "")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) throw badRequest("Parameter tanggal harus berformat yyyy-MM-dd.")

  const filename = String(form.get("filename") ?? "").replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 200) || `foto_${Date.now()}.jpg`
  const mimeType = file.type.startsWith("image/") ? file.type : "image/jpeg"

  let fileId: string
  try {
    fileId = await uploadFile(c.env, { bytes: await file.arrayBuffer(), filename, mimeType, folderPath: [c.get("user").nama, tanggal] })
  } catch (err) {
    console.error("Upload ke Google Drive gagal:", err instanceof Error ? err.message : String(err))
    throw new HttpError(502, "Upload foto ke Google Drive gagal. Coba lagi atau hubungi admin.")
  }
  const base = c.env.PUBLIC_API_URL.replace(/\/+$/, "")
  return c.json({ image_url: `${base}/api/images?id=${fileId}`, file_id: fileId })
})

function imageResponse(source: Response, cacheControl: string): Response {
  const headers = new Headers({
    "Content-Type": source.headers.get("content-type") ?? "image/jpeg",
    "Cache-Control": cacheControl,
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Access-Control-Allow-Origin": "*"
  })
  const length = source.headers.get("content-length")
  if (length) headers.set("Content-Length", length)
  return new Response(source.body, { status: 200, headers })
}

async function serveImage(c: Context<AppEnv>, thumb: boolean): Promise<Response> {
  const id = c.req.query("id") ?? ""
  if (!DRIVE_FILE_ID.test(id)) throw badRequest("Input tidak valid: querystring/id tidak valid")
  requireDrive(c, "Akses Google Drive belum dikonfigurasi di server.")

  const cache = caches.default
  const cacheKey = new Request(new URL(c.req.url).toString(), { method: "GET" })
  const hit = await cache.match(cacheKey)
  if (hit) return hit

  let response: Response | null = null
  let cacheControl = CACHE_LONG
  if (thumb) {
    try {
      const t = await getThumbnail(c.env, id, THUMBNAIL_SIZE)
      if (t) response = imageResponse(t, CACHE_LONG)
    } catch (err) {
      console.warn("Thumbnail Drive gagal diambil; memakai foto asli", err instanceof Error ? err.message : err)
    }
    // Thumbnail belum dibuat Drive (mis. foto baru): kirim foto asli, cache sebentar.
    if (!response) cacheControl = "public, max-age=600"
  }
  if (!response) {
    const original = await getImage(c.env, id)
    if (!original) throw notFound("Gambar tidak ditemukan.")
    response = imageResponse(original, cacheControl)
  }
  if (cacheControl === CACHE_LONG) c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()))
  return response
}

r.get("/api/images", (c) => serveImage(c, false))
r.get("/api/images/thumb", (c) => serveImage(c, true))

export default r
