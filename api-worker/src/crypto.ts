/**
 * Password & token sesi dengan Web Crypto.
 *
 * Password baru: `pbkdf2_sha256$<iterasi>$<salt_b64>$<hash_b64>`.
 * Iterasi moderat agar muat di batas CPU Workers; nilainya tersimpan di hash
 * sehingga bisa dinaikkan nanti (rehash otomatis saat login).
 *
 * Hash bcrypt lama ($2a$...) dari VPS/Supabase tetap diverifikasi dengan
 * bcryptjs, lalu diganti PBKDF2 saat login berhasil. Sebagian besar akun
 * memakai cost 6 (±7 ms CPU), jadi masih muat.
 */
import bcrypt from "bcryptjs"

const enc = new TextEncoder()

export const PBKDF2_ITERATIONS = 10_000

export function toBase64(bytes: Uint8Array): string {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function base64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function fromBase64Url(s: string): Uint8Array {
  return fromBase64(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4))
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** Token sesi acak 32 byte (base64url), sama dengan API lama. */
export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)))
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256)
  return new Uint8Array(bits)
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS)
  return ["pbkdf2_sha256", PBKDF2_ITERATIONS, toBase64(salt), toBase64(hash)].join("$")
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false
  try {
    if (stored.startsWith("pbkdf2_sha256$")) {
      const [, iter, salt, hash] = stored.split("$")
      if (!iter || !salt || !hash) return false
      return timingSafeEqual(await pbkdf2(password, fromBase64(salt), Number(iter)), fromBase64(hash))
    }
    if (/^\$2[aby]\$/.test(stored)) return await bcrypt.compare(password, stored)
  } catch {
    return false
  }
  return false
}

/** Hash lama (bcrypt) atau iterasi PBKDF2 yang lebih rendah → perlu diganti setelah login. */
export function needsRehash(stored: string | null): boolean {
  if (!stored) return false
  if (!stored.startsWith("pbkdf2_sha256$")) return true
  return Number(stored.split("$")[1]) < PBKDF2_ITERATIONS
}
