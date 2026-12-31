/**
 * Unduh backup database (pantau_YYYYmmdd_HHMMSS.dump) dari folder Drive
 * "Backup Database" milik ROOT, memakai service account (read-only).
 * Berguna bila VPS hilang: backup harian disalin API ke Drive
 * (lihat src/backup-uploader.ts).
 *
 *   GOOGLE_SERVICE_ACCOUNT_FILE=/path/sa.json GOOGLE_DRIVE_ROOT_FOLDER_ID=xxx \
 *     npx tsx scripts/download-drive-backup.ts [--list] [--file pantau_...dump] [--out DIR]
 *
 * Tanpa --file: unduh backup terbaru. Restore:
 *   pg_restore --no-owner --dbname=postgres://.../db FILE
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { JWT } from "google-auth-library"

import { BACKUP_DRIVE_FOLDER } from "../src/backup-uploader.js"
import { escapeDriveQuery } from "../src/drive.js"

const DRIVE_API = "https://www.googleapis.com/drive/v3"

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const saFile = process.env.GOOGLE_SERVICE_ACCOUNT_FILE
  const rootId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID
  if (!saFile || !rootId) throw new Error("Set GOOGLE_SERVICE_ACCOUNT_FILE dan GOOGLE_DRIVE_ROOT_FOLDER_ID")

  const sa = JSON.parse(readFileSync(saFile, "utf8")) as { client_email: string; private_key: string }
  const jwt = new JWT({ email: sa.client_email, key: sa.private_key, scopes: ["https://www.googleapis.com/auth/drive.readonly"] })
  const get = async <T>(path: string, params: Record<string, string>): Promise<T> =>
    (await jwt.request<T>({ url: `${DRIVE_API}${path}`, params })).data

  const folders = await get<{ files: { id: string }[] }>("/files", {
    q: `name='${escapeDriveQuery(BACKUP_DRIVE_FOLDER)}' and '${rootId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: "files(id)"
  })
  const folderId = folders.files[0]?.id
  if (!folderId) throw new Error(`Folder "${BACKUP_DRIVE_FOLDER}" tidak ditemukan di root ${rootId}`)

  const { files } = await get<{ files: { id: string; name: string; size: string; createdTime: string }[] }>("/files", {
    q: `'${folderId}' in parents and name contains 'pantau_' and trashed=false`,
    fields: "files(id,name,size,createdTime)",
    pageSize: "1000"
  })
  files.sort((a, b) => b.name.localeCompare(a.name))
  if (files.length === 0) throw new Error("Tidak ada file backup di Drive")

  if (process.argv.includes("--list")) {
    for (const f of files) console.log(`${f.name}  ${f.size} byte  (diunggah ${f.createdTime})`)
    return
  }

  const wanted = arg("--file")
  const file = wanted ? files.find((f) => f.name === wanted) : files[0]
  if (!file) throw new Error(`Backup "${wanted}" tidak ada di Drive`)

  const outDir = arg("--out") ?? "."
  mkdirSync(outDir, { recursive: true })
  const res = await jwt.request<ArrayBuffer>({ url: `${DRIVE_API}/files/${file.id}`, params: { alt: "media" }, responseType: "arraybuffer" })
  const target = join(outDir, file.name)
  writeFileSync(target, Buffer.from(res.data))
  console.log(`✅ ${file.name} (${file.size} byte) → ${target}`)
}

main().catch((err) => {
  console.error("❌", (err as Error).message)
  process.exitCode = 1
})
