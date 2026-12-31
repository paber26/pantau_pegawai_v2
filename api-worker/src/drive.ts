/**
 * Akses Google Drive dari Worker (tanpa google-auth-library).
 *
 * - Membaca gambar: service account (GOOGLE_SA_EMAIL + GOOGLE_SA_PRIVATE_KEY),
 *   token didapat dengan JWT RS256 yang ditandatangani Web Crypto.
 * - Menulis (folder & upload): OAuth akun Gmail pemilik folder
 *   (GOOGLE_OAUTH_*), karena service account tidak punya kuota penyimpanan
 *   di My Drive Gmail biasa. Tanpa OAuth, penulisan memakai service account.
 *
 * Token di-cache per isolate sampai hampir kedaluwarsa.
 */
import { base64Url, fromBase64 } from "./crypto"
import type { Env } from "./env"

const DRIVE_API = "https://www.googleapis.com/drive/v3"
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const FOLDER_MIME = "application/vnd.google-apps.folder"

interface CachedToken {
  token: string
  expires: number
}
const tokenCache = new Map<string, CachedToken>()
const folderCache = new Map<string, { id: string; expires: number }>()

export function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
}

export function driveConfigured(env: Env): boolean {
  return Boolean(env.GOOGLE_SA_EMAIL && env.GOOGLE_SA_PRIVATE_KEY && env.GOOGLE_DRIVE_ROOT_FOLDER_ID)
}

async function cached(key: string, fetchToken: () => Promise<{ access_token: string; expires_in: number }>) {
  const hit = tokenCache.get(key)
  if (hit && hit.expires > Date.now() + 60_000) return hit.token
  const res = await fetchToken()
  tokenCache.set(key, { token: res.access_token, expires: Date.now() + res.expires_in * 1000 })
  return res.access_token
}

async function postToken(body: URLSearchParams) {
  const res = await fetch(TOKEN_URL, { method: "POST", body })
  if (!res.ok) throw new Error(`Token Google gagal (${res.status}): ${await res.text()}`)
  return (await res.json()) as { access_token: string; expires_in: number }
}

async function serviceAccountToken(env: Env): Promise<string> {
  return cached("sa", async () => {
    const pem = (env.GOOGLE_SA_PRIVATE_KEY ?? "").replace(/\\n/g, "\n")
    const der = fromBase64(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""))
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"])
    const now = Math.floor(Date.now() / 1000)
    const enc = new TextEncoder()
    const header = base64Url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))
    const claims = base64Url(
      enc.encode(
        JSON.stringify({ iss: env.GOOGLE_SA_EMAIL, scope: "https://www.googleapis.com/auth/drive", aud: TOKEN_URL, iat: now, exp: now + 3600 })
      )
    )
    const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${header}.${claims}`)))
    return postToken(
      new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${base64Url(signature)}` })
    )
  })
}

async function writerToken(env: Env): Promise<string> {
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET || !env.GOOGLE_OAUTH_REFRESH_TOKEN) {
    return serviceAccountToken(env)
  }
  return cached("oauth", () =>
    postToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: env.GOOGLE_OAUTH_CLIENT_ID!,
        client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET!,
        refresh_token: env.GOOGLE_OAUTH_REFRESH_TOKEN!
      })
    )
  )
}

async function findOrCreateFolder(env: Env, token: string, name: string, parentId: string): Promise<string> {
  const cacheKey = `${parentId}/${name}`
  const hit = folderCache.get(cacheKey)
  if (hit && hit.expires > Date.now()) return hit.id

  const headers = { Authorization: `Bearer ${token}` }
  const search = new URL(`${DRIVE_API}/files`)
  search.searchParams.set(
    "q",
    `name='${escapeDriveQuery(name)}' and mimeType='${FOLDER_MIME}' and '${escapeDriveQuery(parentId)}' in parents and trashed=false`
  )
  search.searchParams.set("fields", "files(id)")
  search.searchParams.set("supportsAllDrives", "true")
  search.searchParams.set("includeItemsFromAllDrives", "true")
  const found = await fetch(search, { headers })
  if (!found.ok) throw new Error(`Gagal mencari folder '${name}': ${await found.text()}`)
  let id = ((await found.json()) as { files?: { id: string }[] }).files?.[0]?.id

  if (!id) {
    const created = await fetch(`${DRIVE_API}/files?supportsAllDrives=true&fields=id`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
    })
    if (!created.ok) throw new Error(`Gagal membuat folder '${name}': ${await created.text()}`)
    id = ((await created.json()) as { id: string }).id
  }
  folderCache.set(cacheKey, { id, expires: Date.now() + 60 * 60 * 1000 })
  return id
}

/** Upload ke ROOT/{folderPath...}/filename, lalu bagikan "siapa pun yang punya link". Mengembalikan file ID. */
export async function uploadFile(
  env: Env,
  params: { bytes: ArrayBuffer; filename: string; mimeType: string; folderPath: string[] }
): Promise<string> {
  const token = await writerToken(env)
  let parentId = env.GOOGLE_DRIVE_ROOT_FOLDER_ID
  for (const name of params.folderPath) parentId = await findOrCreateFolder(env, token, name, parentId)

  const boundary = `pawai_${crypto.randomUUID()}`
  const metadata = JSON.stringify({ name: params.filename, parents: [parentId] })
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${params.mimeType}\r\n\r\n`
  const body = new Blob([head, params.bytes, `\r\n--${boundary}--`])
  const res = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id&supportsAllDrives=true`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body
  })
  if (!res.ok) throw new Error(`Upload ke Drive gagal: ${await res.text()}`)
  const fileId = ((await res.json()) as { id: string }).id

  const perm = await fetch(`${DRIVE_API}/files/${fileId}/permissions?supportsAllDrives=true`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ role: "reader", type: "anyone" })
  })
  if (!perm.ok) console.warn(`Gagal set permission file ${fileId}: ${await perm.text()}`)
  return fileId
}

/** Isi gambar dari Drive; `null` bila tidak ada / bukan gambar. */
export async function getImage(env: Env, fileId: string): Promise<Response | null> {
  const token = await serviceAccountToken(env)
  const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` }
  })
  if (res.status === 404 || res.status === 403) {
    await res.body?.cancel()
    return null
  }
  if (!res.ok) throw new Error(`Drive error: ${res.status}`)
  return imageOnly(res)
}

/** Thumbnail buatan Drive (sisi terpanjang `size` px); `null` bila belum tersedia. */
export async function getThumbnail(env: Env, fileId: string, size: number): Promise<Response | null> {
  const token = await serviceAccountToken(env)
  const headers = { Authorization: `Bearer ${token}` }
  const meta = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=thumbnailLink,mimeType&supportsAllDrives=true`, { headers })
  if (!meta.ok) {
    await meta.body?.cancel()
    return null
  }
  const { thumbnailLink, mimeType } = (await meta.json()) as { thumbnailLink?: string; mimeType?: string }
  if (!thumbnailLink || !mimeType?.startsWith("image/")) return null
  const res = await fetch(thumbnailLink.replace(/=s\d+(-[a-z0-9-]+)?$/i, `=s${size}`), { headers })
  if (!res.ok) {
    await res.body?.cancel()
    return null
  }
  return imageOnly(res)
}

async function imageOnly(res: Response): Promise<Response | null> {
  const contentType = res.headers.get("content-type") ?? ""
  if (!res.body || !contentType.startsWith("image/")) {
    await res.body?.cancel()
    return null
  }
  return res
}
