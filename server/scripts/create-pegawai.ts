/**
 * Buat akun pegawai (role `pegawai`) bila email belum terdaftar.
 * Tanpa PEGAWAI_PASSWORD, akun dibuat tanpa password (password_hash NULL):
 * admin perlu mereset password-nya dulu dari menu Pegawai sebelum dipakai login.
 *
 *   DATABASE_URL=... PEGAWAI_NAMA="..." PEGAWAI_EMAIL=... [PEGAWAI_JABATAN=...] [PEGAWAI_PASSWORD=...] \
 *     npx tsx scripts/create-pegawai.ts
 */
import pg from "pg"

import { hashPassword, MIN_PASSWORD_LENGTH } from "../src/auth.js"

async function main() {
  const url = process.env.DATABASE_URL
  const nama = process.env.PEGAWAI_NAMA?.trim()
  const email = process.env.PEGAWAI_EMAIL?.trim()
  const jabatan = process.env.PEGAWAI_JABATAN?.trim() || null
  const password = process.env.PEGAWAI_PASSWORD ?? ""
  if (!url) throw new Error("DATABASE_URL belum diset")
  if (!nama || !email?.includes("@")) throw new Error("Isi PEGAWAI_NAMA dan PEGAWAI_EMAIL yang valid")
  if (password && password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password minimal ${MIN_PASSWORD_LENGTH} karakter`)

  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    const hash = password ? await hashPassword(password) : null
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (nama, email, jabatan, role, password_hash) VALUES ($1, $2, $3, 'pegawai', $4)
       ON CONFLICT (lower(email)) DO NOTHING RETURNING id`,
      [nama, email, jabatan, hash]
    )
    if (rows[0]) console.log(`✅ Pegawai dibuat: ${nama} <${email}>${hash ? "" : " (tanpa password, reset dulu dari admin)"}`)
    else console.log(`ℹ️  ${email} sudah terdaftar, tidak diubah.`)
  } finally {
    await db.end()
  }
}

main().catch((err) => {
  console.error(`❌ ${(err as Error).message}`)
  process.exitCode = 1
})
