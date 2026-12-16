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
  /**
   * `base`: the backup whose ClickHouse copy this one builds on (it holds only
   * the parts that changed since). Absent: a full copy.
   */
  clickhouse: { folder: string; database: string; migrations: string[]; base?: string }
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
  /** The backup its ClickHouse copy builds on, when it is not a full one. */
  base?: string
}

/**
 * Backups to delete after a new one: complete ones beyond the newest `keep`,
 * and unfinished ones older than the newest complete one (a run that died).
 * An unfinished backup newer than every complete one may still be running.
 * A backup another kept one builds on stays, or that one could not be restored.
 */
export function backupsToDelete(entries: BackupEntry[], keep: number): string[] {
  const sorted = [...entries].sort((a, b) => b.id.localeCompare(a.id))
  const complete = sorted.filter((entry) => entry.complete)
  const newest = complete[0]?.id
  const kept = new Set(complete.slice(0, keep).map((entry) => entry.id))
  for (const entry of complete.slice(0, keep)) if (entry.base) kept.add(entry.base)
  return sorted
    .filter((entry) =>
      entry.complete ? !kept.has(entry.id) : newest !== undefined && entry.id < newest,
    )
    .map((entry) => entry.id)
}

/**
 * The full backup a new one at `now` can build its ClickHouse copy on: the
 * newest complete full one, while it is younger than `fullEveryDays` days.
 * None (a full copy) when there is no such backup or `fullEveryDays` is 0.
 */
export function clickhouseBaseFor(
  backups: { id: string; manifest?: Pick<BackupManifest, 'startedAt' | 'clickhouse'> }[],
  database: string,
  now: Date,
  fullEveryDays: number,
): string | undefined {
  if (fullEveryDays <= 0) return undefined
  const full = [...backups]
    .sort((a, b) => b.id.localeCompare(a.id))
    .find((backup) => backup.manifest && !backup.manifest.clickhouse.base)
  if (!full?.manifest || full.manifest.clickhouse.database !== database) return undefined
  const age = now.getTime() - Date.parse(full.manifest.startedAt)
  return age >= 0 && age < fullEveryDays * 86_400_000 ? full.id : undefined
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
