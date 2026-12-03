/**
 * The parts of backup and restore that need no store: names, what to keep,
 * and whether this version can restore a backup.
 */

/** What a complete backup holds. Written last, so a backup without it is unfinished. */
export interface BackupManifest {
  format: 1
  id: string
  startedAt: string
  finishedAt: string
  /** The Octadash version and commit that made it. */
  version: string
  commit: string
  postgres: { file: string; bytes: number; migrations: string[] }
  clickhouse: { folder: string; database: string; migrations: string[] }
  /**
   * `in-place`: the backup bucket is the file storage itself, so the files stay
   * where they are. `mirror`: they are copied to `<prefix>files/`, kept equal to
   * the file storage at each backup.
   */
  files: { mode: 'in-place' | 'mirror'; count: number; bytes: number }
}

/** 2026-12-03T01:20:05.123Z → 2026-12-03T01-20-05Z: sorts by time and is safe as a folder name. */
export function backupId(at: Date): string {
  return `${at.toISOString().slice(0, 19).replaceAll(':', '-')}Z`
}

const ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/

export function isBackupId(value: string): boolean {
  return ID.test(value)
}

export interface BackupEntry {
  id: string
  complete: boolean
}

/**
 * Backups to delete after a new one: complete ones beyond the newest `keep`,
 * and unfinished ones older than the newest complete one (a run that died).
 * An unfinished backup newer than every complete one may still be running.
 */
export function backupsToDelete(entries: BackupEntry[], keep: number): string[] {
  const sorted = [...entries].sort((a, b) => b.id.localeCompare(a.id))
  const complete = sorted.filter((entry) => entry.complete)
  const newest = complete[0]?.id
  const kept = new Set(complete.slice(0, keep).map((entry) => entry.id))
  return sorted
    .filter((entry) =>
      entry.complete ? !kept.has(entry.id) : newest !== undefined && entry.id < newest,
    )
    .map((entry) => entry.id)
}

/**
 * Migrations a backup has that this version does not know: the backup came
 * from a newer Octadash, whose tables this one cannot read. Empty means the
 * restore can go ahead; migrations this version adds run right after it.
 */
export function unknownMigrations(
  manifest: BackupManifest,
  known: { postgres: string[]; clickhouse: string[] },
) {
  const postgres = new Set(known.postgres)
  const clickhouse = new Set(known.clickhouse)
  return [
    ...manifest.postgres.migrations.filter((name) => !postgres.has(name)),
    ...manifest.clickhouse.migrations.filter((name) => !clickhouse.has(name)),
  ]
}

/** 1536 → "1.5 KB". */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}
