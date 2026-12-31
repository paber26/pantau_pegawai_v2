-- ============================================================
-- Pawai - skema D1 (SQLite), setara server/migrations/001-003 (PostgreSQL).
--   - UUID dibuat oleh Worker (crypto.randomUUID), disimpan sebagai TEXT.
--   - Waktu disimpan sebagai TEXT ISO 8601 UTC "YYYY-MM-DDTHH:MM:SS.sssZ"
--     (sama dengan JSON dari API lama), tanggal sebagai "YYYY-MM-DD".
--   - D1 menegakkan foreign key secara default.
-- ============================================================

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  email TEXT NOT NULL,
  jabatan TEXT,
  unit_kerja TEXT,
  role TEXT NOT NULL DEFAULT 'pegawai' CHECK (role IN ('admin', 'pegawai')),
  -- bcrypt ($2a$...) dari VPS/Supabase, atau pbkdf2_sha256$... (baru).
  -- NULL = belum punya password (harus di-reset admin dulu).
  password_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);

CREATE TABLE kegiatan (
  id TEXT PRIMARY KEY,
  judul TEXT NOT NULL,
  deskripsi TEXT,
  deadline TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE penugasan (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kegiatan_id TEXT NOT NULL REFERENCES kegiatan(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, kegiatan_id)
);
CREATE INDEX idx_penugasan_user_id ON penugasan(user_id);
CREATE INDEX idx_penugasan_kegiatan_id ON penugasan(kegiatan_id);

CREATE TABLE laporan (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kegiatan_id TEXT NOT NULL REFERENCES kegiatan(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  deskripsi TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_laporan_user_id ON laporan(user_id);
CREATE INDEX idx_laporan_kegiatan_id ON laporan(kegiatan_id);
CREATE INDEX idx_laporan_created_at ON laporan(created_at DESC);

CREATE TABLE dokumentasi (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pegawai_nama TEXT,
  proyek TEXT NOT NULL,
  tanggal_kegiatan TEXT NOT NULL,
  image_url TEXT,
  catatan TEXT,
  link TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_dokumentasi_user_id ON dokumentasi(user_id);
CREATE INDEX idx_dokumentasi_tanggal ON dokumentasi(tanggal_kegiatan DESC);
CREATE INDEX idx_dokumentasi_created_at ON dokumentasi(created_at DESC);
CREATE INDEX idx_dokumentasi_deleted_at ON dokumentasi(deleted_at);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_push_subscriptions_user_id ON push_subscriptions(user_id);
CREATE INDEX idx_push_subscriptions_session_id ON push_subscriptions(session_id);

CREATE TABLE reminder_runs (
  tanggal TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0
);
