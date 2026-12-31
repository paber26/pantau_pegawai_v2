/**
 * Web Push (RFC 8291 aes128gcm + VAPID RFC 8292) dengan Web Crypto,
 * pengganti pustaka `web-push` yang butuh Node.
 */
import { base64Url, fromBase64Url } from "./crypto"

export interface PushTarget {
  endpoint: string
  p256dh: string
  auth: string
}

/** Isi notifikasi; dibaca service worker `web/pawai-push-sw.js`. */
export interface PushMessage {
  title: string
  body: string
  url: string
  tag: string
}

export interface VapidKeys {
  publicKey: string
  privateKey: string
  subject: string
}

/** Layanan push menyatakan langganan sudah tidak ada (404/410): hapus dari database. */
export class PushGoneError extends Error {}

const enc = new TextEncoder()

const PUSH_SERVICE_HOSTS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"]

/** Hanya endpoint layanan push yang dikenal (mencegah request ke alamat sembarang). */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== "https:" || url.port !== "") return false
  return PUSH_SERVICE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8))
}

/** JWT VAPID ES256 untuk origin layanan push. */
async function vapidAuthorization(endpoint: string, vapid: VapidKeys): Promise<string> {
  const pub = fromBase64Url(vapid.publicKey)
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    d: vapid.privateKey,
    x: base64Url(pub.slice(1, 33)),
    y: base64Url(pub.slice(33, 65)),
    ext: true
  }
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const header = base64Url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })))
  const claims = base64Url(
    enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject }))
  )
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`)))
  return `vapid t=${header}.${claims}.${base64Url(signature)}, k=${vapid.publicKey}`
}

/** Enkripsi payload aes128gcm (satu record). */
async function encrypt(target: PushTarget, payload: Uint8Array): Promise<Uint8Array> {
  const uaPublic = fromBase64Url(target.p256dh)
  const authSecret = fromBase64Url(target.auth)

  const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", local.publicKey)) as ArrayBuffer)
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, [])
  // Tipe Workers menamai parameter ini `$public`; runtime membaca `public` (standar Web Crypto).
  const ecdhParams = { name: "ECDH", public: uaKey, $public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams, local.privateKey, 256))

  const ikm = await hkdf(authSecret, ecdhSecret, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16)
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12)

  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"])
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, concat(payload, new Uint8Array([2]))))

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, 4096)
  header[20] = asPublic.length
  header.set(asPublic, 21)
  return concat(header, ciphertext)
}

export async function sendPush(target: PushTarget, message: PushMessage, vapid: VapidKeys): Promise<void> {
  const body = await encrypt(target, enc.encode(JSON.stringify(message)))
  const res = await fetch(target.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(target.endpoint, vapid),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      // Pengingat yang belum terkirim (HP mati) tidak berguna setelah 4 jam.
      TTL: String(4 * 60 * 60),
      Urgency: "normal"
    },
    body
  })
  if (res.status === 404 || res.status === 410) throw new PushGoneError(`Langganan push tidak berlaku lagi (${res.status})`)
  if (!res.ok) throw new Error(`Push gagal (${res.status}): ${await res.text()}`)
}
