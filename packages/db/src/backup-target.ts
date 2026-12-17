import { decryptSecret, encryptSecret } from '@octadash/core'
import type { Db } from './client'

/**
 * Where backups go when an owner chose it in the panel (Settings › File
 * storage › Backups): an S3-compatible bucket (Cloudflare R2, Amazon S3,
 * Backblaze B2, another Garage). One for the whole install, like the backups.
 * It comes before the server's OCTADASH_BACKUP_* settings; without it backups
 * go where those (or the file storage) say. The secret key is kept encrypted
 * with OCTADASH_SECRET and never shown again.
 */
export interface BackupTarget {
  endpoint: string
  bucket: string
  /** "auto" on R2. */
  region: string
  /** Folder in the bucket, ending in a slash. */
  prefix: string
  accessKeyId: string
  savedAt: string
}

export interface BackupTargetInput {
  endpoint: string
  bucket: string
  region: string
  prefix: string
  accessKeyId: string
  /** Left out: the saved one stays. */
  secretAccessKey?: string
}

/** Folder in the bucket, ending in a slash; null when it has no folder of its own. */
export function backupPrefix(value: string): string | null {
  const folder = `${value.trim().replace(/^\/+|\/+$/g, '') || 'backups'}/`
  return folder === 'files/' ? null : folder
}

function parse(raw: unknown): (BackupTarget & { secret: string }) | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  const text = (key: string) => (typeof v[key] === 'string' ? (v[key] as string) : '')
  if (!text('endpoint') || !text('bucket') || !text('accessKeyId') || !text('secretAccessKey'))
    return null
  return {
    endpoint: text('endpoint'),
    bucket: text('bucket'),
    region: text('region') || 'auto',
    prefix: text('prefix') || 'backups/',
    accessKeyId: text('accessKeyId'),
    savedAt: text('savedAt') || new Date(0).toISOString(),
    secret: text('secretAccessKey'),
  }
}

async function readRaw(db: Db) {
  const row = await db
    .selectFrom('octadash_instance')
    .select('backup_target')
    .orderBy('created_at')
    .limit(1)
    .executeTakeFirst()
  return parse(row?.backup_target)
}

/** The destination chosen in the panel, without its secret; null when none. */
export async function getBackupTarget(db: Db): Promise<BackupTarget | null> {
  const target = await readRaw(db)
  if (!target) return null
  const { secret: _, ...shown } = target
  return shown
}

/** The destination chosen in the panel with its secret key, for whoever backs up. */
export async function readBackupTarget(
  db: Db,
  secret: string,
): Promise<(Omit<BackupTarget, 'savedAt'> & { secretAccessKey: string }) | null> {
  const target = await readRaw(db)
  if (!target) return null
  return {
    endpoint: target.endpoint,
    bucket: target.bucket,
    region: target.region,
    prefix: target.prefix,
    accessKeyId: target.accessKeyId,
    secretAccessKey: decryptSecret(target.secret, secret),
  }
}

/**
 * Saves the destination, or with null goes back to the server's settings. A
 * secret key left out keeps the saved one; with none saved it is needed.
 */
export async function setBackupTarget(
  db: Db,
  input: BackupTargetInput | null,
  secret: string,
  now = new Date(),
): Promise<BackupTarget | null> {
  if (!input) {
    await db.updateTable('octadash_instance').set({ backup_target: null }).execute()
    return null
  }
  const prefix = backupPrefix(input.prefix)
  if (!prefix) throw new Error('The folder needs a name of its own, not files/.')
  const saved = input.secretAccessKey ? null : await readRaw(db)
  const encrypted = input.secretAccessKey
    ? encryptSecret(input.secretAccessKey, secret)
    : saved?.secret
  if (!encrypted) throw new Error('The secret key is missing.')
  const target: BackupTarget = {
    endpoint: input.endpoint.trim().replace(/\/+$/, ''),
    bucket: input.bucket.trim(),
    region: input.region.trim() || 'auto',
    prefix,
    accessKeyId: input.accessKeyId.trim(),
    savedAt: now.toISOString(),
  }
  await db
    .updateTable('octadash_instance')
    .set({ backup_target: JSON.stringify({ ...target, secretAccessKey: encrypted }) })
    .execute()
  return target
}
