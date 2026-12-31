/**
 * Error HTTP & validasi input ringan (pengganti JSON schema Fastify).
 * Format error sama dengan API lama: `{ "error": "pesan" }`.
 */

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg)
export const unauthorized = (msg = "Sesi tidak valid, silakan login ulang.") => new HttpError(401, msg)
export const forbidden = (msg = "Anda tidak punya akses untuk aksi ini.") => new HttpError(403, msg)
export const notFound = (msg = "Data tidak ditemukan.") => new HttpError(404, msg)

/** Pesan ramah untuk error constraint D1/SQLite (setara pgErrorMessage di server lama). */
export function dbErrorMessage(err: unknown): HttpError | null {
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes("UNIQUE constraint failed")) {
    if (message.includes("users_email_lower_key") || message.includes("users.email")) {
      return new HttpError(409, "Email sudah terdaftar.")
    }
    if (message.includes("penugasan.user_id")) return new HttpError(409, "Pegawai sudah ditugaskan ke kegiatan ini.")
    return new HttpError(409, "Data sudah ada.")
  }
  if (message.includes("FOREIGN KEY constraint failed")) return badRequest("Data terkait tidak ditemukan.")
  if (message.includes("NOT NULL constraint failed") || message.includes("CHECK constraint failed")) {
    return badRequest(`Data tidak valid: ${message.replace(/^.*?(NOT NULL|CHECK)/, "$1")}`)
  }
  return null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const invalid = (msg: string) => badRequest(`Input tidak valid: ${msg}`)

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value)
}

export function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("body harus berupa object")
  return body as Record<string, unknown>
}

interface StringOpts {
  min?: number
  max?: number
}

export function reqString(o: Record<string, unknown>, key: string, opts: StringOpts = {}): string {
  const v = o[key]
  if (typeof v !== "string") throw invalid(`body/${key} wajib berupa teks`)
  if (opts.min !== undefined && v.length < opts.min) throw invalid(`body/${key} minimal ${opts.min} karakter`)
  if (opts.max !== undefined && v.length > opts.max) throw invalid(`body/${key} maksimal ${opts.max} karakter`)
  return v
}

/** Teks opsional: undefined/null → null. */
export function optString(o: Record<string, unknown>, key: string, opts: StringOpts = {}): string | null {
  const v = o[key]
  if (v === undefined || v === null) return null
  return reqString(o, key, opts)
}

export function reqUuid(o: Record<string, unknown>, key: string, where = "body"): string {
  const v = o[key]
  if (!isUuid(v)) throw invalid(`${where}/${key} harus berupa UUID`)
  return v.toLowerCase()
}

export function reqDate(o: Record<string, unknown>, key: string, where = "body"): string {
  const v = o[key]
  if (typeof v !== "string" || !DATE_RE.test(v)) throw invalid(`${where}/${key} harus berformat yyyy-MM-dd`)
  return v
}

export function optDate(o: Record<string, unknown>, key: string, where = "querystring"): string | null {
  const v = o[key]
  if (v === undefined || v === null || v === "") return null
  return reqDate(o, key, where)
}

export function optUuid(o: Record<string, unknown>, key: string, where = "querystring"): string | null {
  const v = o[key]
  if (v === undefined || v === null || v === "") return null
  return reqUuid(o, key, where)
}

export function reqRole(o: Record<string, unknown>, key = "role"): "admin" | "pegawai" {
  const v = o[key]
  if (v !== "admin" && v !== "pegawai") throw invalid(`body/${key} harus admin atau pegawai`)
  return v
}

/** Waktu sekarang dalam format yang disimpan di database. */
export const nowIso = () => new Date().toISOString()

/** Waktu ISO dari input bebas (mis. filter laporan); `null` bila kosong, error bila rusak. */
export function optTimestamp(o: Record<string, unknown>, key: string): string | null {
  const v = o[key]
  if (v === undefined || v === null || v === "") return null
  if (typeof v !== "string" || v.length > 40) throw invalid(`querystring/${key} tidak valid`)
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) throw invalid(`querystring/${key} tidak valid`)
  return d.toISOString()
}
