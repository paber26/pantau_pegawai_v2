/** Binding & variabel Worker (lihat wrangler.jsonc). Secret bersifat opsional. */
export interface Env {
  DB: D1Database
  RL_LOGIN: RateLimit
  RL_SENSITIVE: RateLimit

  PUBLIC_API_URL: string
  CORS_ORIGINS: string
  APP_TIMEZONE: string
  SESSION_TTL_DAYS: string
  GOOGLE_DRIVE_ROOT_FOLDER_ID: string
  REMINDER_TIME: string
  REMINDER_DAYS: string

  GOOGLE_SA_EMAIL?: string
  GOOGLE_SA_PRIVATE_KEY?: string
  GOOGLE_OAUTH_CLIENT_ID?: string
  GOOGLE_OAUTH_CLIENT_SECRET?: string
  GOOGLE_OAUTH_REFRESH_TOKEN?: string
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
}

export interface AuthUser {
  id: string
  nama: string
  email: string
  role: "admin" | "pegawai"
  sessionId: string
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser } }
