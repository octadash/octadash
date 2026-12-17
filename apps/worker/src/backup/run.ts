import { spawn } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateAll } from '@octadash/auth'
import { OCTADASH_COMMIT, OCTADASH_VERSION } from '@octadash/core'
import {
  type ClickHouseClient,
  clickhouseMigrationNames,
  createClickHouse,
  createDb,
  type Db,
  finishBackupRun,
  migrateClickHouse,
  parseClickHouseUrl,
  postgresMigrationNames,
  startBackupRun,
  withAdvisoryLock,
} from '@octadash/db'
import { deletePrefix, FILES_PREFIX, type S3Config, S3FileStore } from '@octadash/storage'
import {
  type BackupEntry,
  type BackupManifest,
  backupId,
  backupsToDelete,
  clickhouseBaseFor,
  formatBytes,
  isBackupId,
  unknownMigrations,
} from './plan'

export interface BackupSettings {
  databaseUrl: string
  clickhouseUrl: string
  /** Where the files live; undefined when the install keeps none. */
  files: S3Config | undefined
  /** Where backups go. */
  target: S3Config
  prefix: string
  keep: number
  /**
   * Days a full ClickHouse copy serves as the base of the next backups, which
   * then hold only the parts that changed. 0: every backup is a full copy.
   */
  fullEveryDays: number
  say: (line: string) => void
}

/** Who started a backup, kept with its record: a person on the server, or the worker's schedule. */
export type BackupTrigger = 'command' | 'schedule'

const MANIFEST = 'manifest.json'
const POSTGRES_FILE = 'postgres.dump'
const CLICKHOUSE_FOLDER = 'clickhouse'
/** Roles that write to the databases; a restore waits until none is connected. */
const ROLES = ['octadash', 'octadash-web', 'octadash-ingest', 'octadash-worker', 'octadash-migrate']

/**
 * Drops every schema the install made (public, and pgboss for the job queue)
 * and leaves an empty public: the dump brings back each one it holds.
 */
const EMPTY_DATABASE = `DO $$
DECLARE name text;
BEGIN
  FOR name IN SELECT nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
  LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', name);
  END LOOP;
  CREATE SCHEMA public;
END $$`

export class BackupError extends Error {
  override name = 'BackupError'
}

/** Runs a program to the end; throws with the end of its stderr on failure. */
function run(command: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-4000)
    })
    child.on('error', (error) =>
      reject(
        new BackupError(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? `${command} is not installed here; run it from the Octadash image`
            : `${command}: ${error.message}`,
        ),
      ),
    )
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new BackupError(`${command} failed: ${stderr.trim()}`)),
    )
  })
}

/** Runs a program to the end and returns what it printed. */
function output(command: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-4000)
    })
    child.on('error', (error) => reject(new BackupError(`${command}: ${error.message}`)))
    child.on('close', (code) =>
      code === 0 ? resolve(stdout) : reject(new BackupError(`${command} failed: ${stderr.trim()}`)),
    )
  })
}

const sqlString = (value: string) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`

/** The S3(...) location ClickHouse reads and writes, with the backup bucket's keys. */
function clickhouseLocation(target: S3Config, key: string) {
  const url = `${target.endpoint.replace(/\/+$/, '')}/${target.bucket}/${key}`
  return `S3(${sqlString(url)}, ${sqlString(target.accessKeyId)}, ${sqlString(target.secretAccessKey)})`
}

/** Starts a BACKUP or RESTORE in the background and waits for it, however long it takes. */
async function clickhouseJob(client: ClickHouseClient, statement: string, done: string) {
  const started = await client.query({ query: `${statement} ASYNC`, format: 'JSONEachRow' })
  const [row] = await started.json<{ id: string }>()
  if (!row) throw new BackupError('ClickHouse did not start the job')
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    const result = await client.query({
      query: 'SELECT status, error FROM system.backups WHERE id = {id:String}',
      query_params: { id: row.id },
      format: 'JSONEachRow',
    })
    const [state] = await result.json<{ status: string; error: string }>()
    if (state?.status === done) return
    if (state?.status.endsWith('FAILED')) {
      throw new BackupError(`ClickHouse: ${state.error.split('\n')[0] ?? state.status}`)
    }
  }
}

/** Every key under `prefix`, in order, page by page. */
async function* keys(store: S3FileStore, prefix: string) {
  let after: string | undefined
  do {
    const page = await store.list(prefix, after)
    yield* page.files
    after = page.next
  } while (after)
}

/** Runs `work` on each item, at most `limit` at once. */
async function eachLimited<T>(
  items: AsyncIterable<T>,
  limit: number,
  work: (item: T) => Promise<void>,
) {
  const running = new Set<Promise<void>>()
  for await (const item of items) {
    const promise = work(item).finally(() => running.delete(promise))
    running.add(promise)
    if (running.size >= limit) await Promise.race(running)
  }
  await Promise.all(running)
}

/**
 * Makes `to` hold every file `from` has under `files/`: copies what is missing
 * (by name and size) and, with `prune`, deletes what `from` no longer has.
 * Both listings come sorted, so one pass compares them without holding either.
 */
async function syncFiles(
  from: { store: S3FileStore; prefix: string },
  to: { store: S3FileStore; prefix: string },
  options: { prune: boolean; temp: string },
) {
  const target = keys(to.store, to.prefix)
  let next = await target.next()
  const extra: string[] = []
  let count = 0
  let bytes = 0
  let copied = 0
  async function* missing() {
    for await (const file of keys(from.store, from.prefix)) {
      const name = file.key.slice(from.prefix.length)
      count++
      bytes += file.size
      while (!next.done && next.value.key.slice(to.prefix.length) < name) {
        extra.push(next.value.key)
        next = await target.next()
      }
      const same =
        !next.done &&
        next.value.key.slice(to.prefix.length) === name &&
        next.value.size === file.size
      if (!next.done && next.value.key.slice(to.prefix.length) === name) next = await target.next()
      if (!same) yield { from: file.key, to: `${to.prefix}${name}` }
    }
    while (!next.done) {
      extra.push(next.value.key)
      next = await target.next()
    }
  }
  let n = 0
  await eachLimited(missing(), 8, async (copy) => {
    const path = join(options.temp, `file-${n++}`)
    try {
      if (await from.store.getFile(copy.from, path)) {
        await to.store.putFile(copy.to, path)
        copied++
      }
    } finally {
      await rm(path, { force: true })
    }
  })
  if (options.prune && extra.length > 0) await to.store.delete(extra)
  return { count, bytes, copied, removed: options.prune ? extra.length : 0 }
}

const sameBucket = (a: S3FileStore, b: S3FileStore) => a.address === b.address

/** The backups in the bucket, each complete one with its manifest. */
async function listEntries(
  store: S3FileStore,
  prefix: string,
): Promise<(BackupEntry & { manifest?: BackupManifest })[]> {
  const folders = await store.folders(prefix)
  const ids = folders.map((folder) => folder.slice(prefix.length, -1)).filter(isBackupId)
  return Promise.all(
    ids.map(async (id) => {
      const manifest = (await store.list(`${prefix}${id}/${MANIFEST}`)).files.length
        ? await readManifest(store, prefix, id)
        : undefined
      return { id, complete: manifest !== undefined, manifest, base: manifest?.clickhouse.base }
    }),
  )
}

async function readManifest(store: S3FileStore, prefix: string, id: string) {
  const body = await store.get(`${prefix}${id}/${MANIFEST}`)
  return body ? (JSON.parse(new TextDecoder().decode(body)) as BackupManifest) : undefined
}

async function folderBytes(store: S3FileStore, prefix: string) {
  let bytes = 0
  for await (const file of keys(store, prefix)) bytes += file.size
  return bytes
}

/** Postgres, ClickHouse and the files, into `<prefix><id>/`; then old backups beyond `keep` go. */
/**
 * Keeps a record of a backup or a check in `backup_run` for the panel. A
 * record that cannot be written (an install not migrated yet) never stops
 * the backup itself.
 */
async function recorded<T>(
  db: Db,
  run: { kind: 'backup' | 'verify'; backupId: string | null },
  say: (line: string) => void,
  work: (detail: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const id = await startBackupRun(db, { ...run, version: OCTADASH_VERSION }).catch(() => {
    say('  (could not record this run for the panel)')
    return null
  })
  const detail: Record<string, unknown> = {}
  try {
    const result = await work(detail)
    if (id) await finishBackupRun(db, id, { ok: true, detail }).catch(() => {})
    return result
  } catch (error) {
    if (id)
      await finishBackupRun(db, id, {
        ok: false,
        detail,
        error: error instanceof Error ? error.message.slice(0, 2000) : String(error),
      }).catch(() => {})
    throw error
  }
}

export async function createBackup(
  settings: BackupSettings,
  options: { full?: boolean; trigger?: BackupTrigger } = {},
): Promise<BackupManifest> {
  const { say, prefix } = settings
  const target = new S3FileStore(settings.target)
  const startedAt = new Date()
  const id = backupId(startedAt)
  const folder = `${prefix}${id}/`
  const temp = await mkdtemp(join(tmpdir(), 'octadash-backup-'))
  const { db, pool } = createDb(settings.databaseUrl, {
    max: 2,
    applicationName: 'octadash-backup',
  })
  const { database } = parseClickHouseUrl(settings.clickhouseUrl)
  const clickhouse = createClickHouse(settings.clickhouseUrl, {
    database: 'default',
    applicationName: 'octadash-backup',
  })
  try {
    return await recorded(db, { kind: 'backup', backupId: id }, say, async (detail) => {
      if (options.trigger === 'schedule') detail.trigger = 'schedule'
      // Inside the record: a bucket that does not answer shows in the panel too.
      // Where it went, without the keys: the panel shows it beside the run.
      detail.target = `${target.address}/${prefix}`
      await target.check()
      say(`Backup ${id} to ${target.address}/${folder}`)
      const base = options.full
        ? undefined
        : clickhouseBaseFor(
            await listEntries(target, prefix),
            database,
            startedAt,
            settings.fullEveryDays,
          )

      const pgMigrations = (
        await pool.query<{ name: string }>('SELECT name FROM octadash_migration ORDER BY name')
      ).rows.map((row) => row.name)
      const dump = join(temp, POSTGRES_FILE)
      await run('pg_dump', [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        // The record of this very backup, still running, stays out of it.
        '--exclude-table-data=backup_run',
        `--file=${dump}`,
        `--dbname=${settings.databaseUrl}`,
      ])
      const pgBytes = await target.putFile(`${folder}${POSTGRES_FILE}`, dump)
      await rm(dump, { force: true })
      say(`  Postgres: ${formatBytes(pgBytes)}`)
      detail.postgresBytes = pgBytes

      const chMigrations = (
        await (
          await clickhouse.query({
            query: `SELECT name FROM ${database}.octadash_migration FINAL ORDER BY name`,
            format: 'JSONEachRow',
          })
        ).json<{ name: string }>()
      ).map((row) => row.name)
      // On a base, ClickHouse writes only the parts the base does not have;
      // a restore reads the rest from the base, with this backup's keys.
      const onBase = base
        ? ` SETTINGS base_backup = ${clickhouseLocation(settings.target, `${prefix}${base}/${CLICKHOUSE_FOLDER}`)}`
        : ''
      await clickhouseJob(
        clickhouse,
        `BACKUP DATABASE ${database} TO ${clickhouseLocation(settings.target, `${folder}${CLICKHOUSE_FOLDER}`)}${onBase}`,
        'BACKUP_CREATED',
      )
      const chBytes = await folderBytes(target, `${folder}${CLICKHOUSE_FOLDER}/`)
      detail.clickhouseBytes = chBytes
      if (base) detail.clickhouseBase = base
      say(
        `  ClickHouse: ${formatBytes(chBytes)}${base ? ` (what changed since ${base})` : ' (full copy)'}`,
      )

      let files: BackupManifest['files'] = { mode: 'in-place', count: 0, bytes: 0 }
      if (settings.files) {
        const source = new S3FileStore(settings.files)
        if (sameBucket(source, target)) {
          for await (const file of keys(source, FILES_PREFIX)) {
            files.count++
            files.bytes += file.size
          }
          say(`  Files: ${files.count} (${formatBytes(files.bytes)}), kept where they are`)
        } else {
          const synced = await syncFiles(
            { store: source, prefix: FILES_PREFIX },
            { store: target, prefix: `${prefix}${FILES_PREFIX}` },
            { prune: true, temp },
          )
          files = { mode: 'mirror', count: synced.count, bytes: synced.bytes }
          say(
            `  Files: ${synced.count} (${formatBytes(synced.bytes)}), ${synced.copied} copied, ${synced.removed} removed`,
          )
        }
      }

      const manifest: BackupManifest = {
        format: 1,
        id,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        version: OCTADASH_VERSION,
        commit: OCTADASH_COMMIT,
        postgres: { file: POSTGRES_FILE, bytes: pgBytes, migrations: pgMigrations },
        clickhouse: {
          folder: CLICKHOUSE_FOLDER,
          database,
          migrations: chMigrations,
          ...(base ? { base } : {}),
        },
        files,
      }
      await target.put(
        `${folder}${MANIFEST}`,
        new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
        'application/json',
      )

      detail.files = files
      for (const old of backupsToDelete(await listEntries(target, prefix), settings.keep)) {
        await deletePrefix(target, `${prefix}${old}/`)
        say(`  Deleted the old backup ${old}`)
      }
      say(`Backup ${id} done`)
      return manifest
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
    await clickhouse.close()
    await db.destroy()
  }
}

export async function listBackups(settings: BackupSettings) {
  const target = new S3FileStore(settings.target)
  return (await listEntries(target, settings.prefix)).sort((a, b) => b.id.localeCompare(a.id))
}

/**
 * Replaces this install's data with a backup's. The roles must be stopped
 * first: with `force` it runs anyway. Postgres is replaced in one transaction
 * and ClickHouse is restored beside the current database before taking its
 * place, so a failed restore leaves the data as it was. Migrations this
 * version adds run at the end.
 */
/** The backup `which` names (`latest` or an id), with its manifest. */
async function pickBackup(target: S3FileStore, prefix: string, which: string) {
  const entries = await listEntries(target, prefix)
  const id =
    which === 'latest'
      ? entries
          .filter((entry) => entry.complete)
          .map((entry) => entry.id)
          .sort()
          .at(-1)
      : which
  if (!id) throw new BackupError(`No complete backup in ${target.address}/${prefix}`)
  const manifest = await readManifest(target, prefix, id)
  if (!manifest) {
    throw new BackupError(
      entries.some((entry) => entry.id === id)
        ? `Backup ${id} did not finish; pick another (octadash backups lists them)`
        : `No backup ${id} in ${target.address}/${prefix}`,
    )
  }
  const base = manifest.clickhouse.base
  if (base && (await target.list(`${prefix}${base}/${MANIFEST}`)).files.length === 0) {
    throw new BackupError(
      `Backup ${id} builds on ${base}, which is no longer in ${target.address}/${prefix}; pick another`,
    )
  }
  return { id, manifest }
}

/**
 * Checks that a backup reads back, without touching this install's data:
 * the Postgres dump is read through to the end (every table's rows, as a
 * restore would), ClickHouse restores the backup's structure into a scratch
 * database that is dropped right after, and the files the backup counted are
 * there. It does not load ClickHouse's rows, which would take a second copy
 * of the data on this server's disk; CI restores everything on each change.
 */
export async function verifyBackup(settings: BackupSettings, which: string) {
  const { say, prefix } = settings
  const target = new S3FileStore(settings.target)
  await target.check()
  const { id, manifest } = await pickBackup(target, prefix, which)
  const folder = `${prefix}${id}/`
  const temp = await mkdtemp(join(tmpdir(), 'octadash-verify-'))
  const { db } = createDb(settings.databaseUrl, { max: 1, applicationName: 'octadash-verify' })
  const clickhouse = createClickHouse(settings.clickhouseUrl, {
    database: 'default',
    applicationName: 'octadash-verify',
  })
  const scratch = `${manifest.clickhouse.database}_verify`
  try {
    return await recorded(db, { kind: 'verify', backupId: id }, say, async (detail) => {
      say(`Checking ${id} (Octadash ${manifest.version}, ${manifest.finishedAt})`)
      const dump = join(temp, POSTGRES_FILE)
      if (!(await target.getFile(`${folder}${manifest.postgres.file}`, dump))) {
        throw new BackupError(`Backup ${id} has no ${manifest.postgres.file}`)
      }
      const list = await output('pg_restore', ['--list', dump])
      const tables = list.split('\n').filter((line) => line.includes(' TABLE DATA ')).length
      if (tables === 0) throw new BackupError(`Backup ${id}: the Postgres dump holds no tables`)
      // Reads every block, as a restore would; a broken dump fails here.
      await run('pg_restore', ['--no-owner', '--no-privileges', '--file=/dev/null', dump])
      detail.postgresTables = tables
      detail.postgresBytes = (await stat(dump)).size
      await rm(dump, { force: true })
      say(`  Postgres: ${tables} tables read back`)

      const chBytes = await folderBytes(target, `${folder}${manifest.clickhouse.folder}/`)
      if (chBytes === 0) throw new BackupError(`Backup ${id} has no ClickHouse data`)
      await clickhouse.command({ query: `DROP DATABASE IF EXISTS ${scratch} SYNC` })
      await clickhouseJob(
        clickhouse,
        `RESTORE DATABASE ${manifest.clickhouse.database} AS ${scratch} FROM ${clickhouseLocation(settings.target, `${folder}${manifest.clickhouse.folder}`)} SETTINGS structure_only = 1`,
        'RESTORED',
      )
      const chTables = Number(
        (
          await (
            await clickhouse.query({
              query: 'SELECT count() AS n FROM system.tables WHERE database = {db:String}',
              query_params: { db: scratch },
              format: 'JSONEachRow',
            })
          ).json<{ n: string | number }>()
        )[0]?.n ?? 0,
      )
      if (chTables === 0) throw new BackupError(`Backup ${id}: ClickHouse restored no tables`)
      detail.clickhouseTables = chTables
      detail.clickhouseBytes = chBytes
      say(`  ClickHouse: ${chTables} tables restored (structure), ${formatBytes(chBytes)} of data`)

      if (manifest.files.mode === 'mirror') {
        let count = 0
        for await (const _ of keys(target, `${prefix}${FILES_PREFIX}`)) count++
        if (count < manifest.files.count)
          throw new BackupError(
            `Backup ${id}: ${manifest.files.count} files expected, ${count} in the bucket`,
          )
        detail.files = count
        say(`  Files: ${count} there`)
      } else {
        detail.files = manifest.files.count
        say('  Files: kept in the file storage')
      }
      say(`Backup ${id} reads back`)
      return { id, manifest }
    })
  } finally {
    await clickhouse.command({ query: `DROP DATABASE IF EXISTS ${scratch} SYNC` }).catch(() => {})
    await rm(temp, { recursive: true, force: true })
    await clickhouse.close()
    await db.destroy()
  }
}

export async function restoreBackup(
  settings: BackupSettings,
  which: string,
  options: { force?: boolean } = {},
) {
  const { say, prefix } = settings
  const target = new S3FileStore(settings.target)
  await target.check()
  const { id, manifest } = await pickBackup(target, prefix, which)
  const unknown = unknownMigrations(manifest, {
    postgres: postgresMigrationNames(),
    clickhouse: clickhouseMigrationNames(),
  })
  if (unknown.length > 0) {
    throw new BackupError(
      `Backup ${id} was made by Octadash ${manifest.version}, newer than this one (${OCTADASH_VERSION}): ` +
        `restore it with that version or a later one (it has ${unknown.join(', ')})`,
    )
  }

  const folder = `${prefix}${id}/`
  const temp = await mkdtemp(join(tmpdir(), 'octadash-restore-'))
  const { db, pool } = createDb(settings.databaseUrl, {
    max: 2,
    applicationName: 'octadash-restore',
  })
  const { database } = parseClickHouseUrl(settings.clickhouseUrl)
  const clickhouse = createClickHouse(settings.clickhouseUrl, {
    database: 'default',
    applicationName: 'octadash-restore',
  })
  try {
    const busy = (
      await pool.query<{ name: string }>(
        `SELECT DISTINCT application_name AS name FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name = ANY($1)`,
        [ROLES],
      )
    ).rows.map((row) => row.name)
    if (busy.length > 0 && !options.force) {
      throw new BackupError(
        `Octadash is still running (${busy.join(', ')}): stop web, ingest and worker first, ` +
          'or pass --force to restore anyway',
      )
    }
    say(`Restoring ${id} (Octadash ${manifest.version}, ${manifest.finishedAt})`)

    const dump = join(temp, POSTGRES_FILE)
    if (!(await target.getFile(`${folder}${manifest.postgres.file}`, dump))) {
      throw new BackupError(`Backup ${id} has no ${manifest.postgres.file}`)
    }
    // The dump becomes SQL first, so a broken dump stops here; then psql empties
    // the database and runs it in one transaction: any error leaves Postgres as it was.
    const script = join(temp, 'postgres.sql')
    await run('pg_restore', ['--no-owner', '--no-privileges', `--file=${script}`, dump])
    await run('psql', [
      '--quiet',
      '--no-psqlrc',
      '--set=ON_ERROR_STOP=1',
      '--single-transaction',
      '--command=SET client_min_messages = warning',
      `--command=${EMPTY_DATABASE}`,
      `--file=${script}`,
      `--dbname=${settings.databaseUrl}`,
    ])
    say(`  Postgres: ${formatBytes((await stat(dump)).size)}`)
    await rm(dump, { force: true })
    await rm(script, { force: true })

    const staging = `${database}_restoring`
    await clickhouse.command({ query: `DROP DATABASE IF EXISTS ${staging} SYNC` })
    await clickhouseJob(
      clickhouse,
      `RESTORE DATABASE ${manifest.clickhouse.database} AS ${staging} FROM ${clickhouseLocation(settings.target, `${folder}${manifest.clickhouse.folder}`)}`,
      'RESTORED',
    )
    await clickhouse.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` })
    await clickhouse.command({ query: `RENAME DATABASE ${staging} TO ${database}` })
    say('  ClickHouse: restored')

    if (manifest.files.mode === 'mirror') {
      if (!settings.files) {
        say('  Files: skipped, this install has no file storage set')
      } else {
        const synced = await syncFiles(
          { store: target, prefix: `${prefix}${FILES_PREFIX}` },
          { store: new S3FileStore(settings.files), prefix: FILES_PREFIX },
          { prune: false, temp },
        )
        say(`  Files: ${synced.copied} copied back, ${synced.count - synced.copied} already there`)
      }
    } else {
      say('  Files: kept in the file storage, nothing to copy')
    }

    // Migrations this version has and the backup's did not.
    const { error } = await migrateAll(db, pool)
    if (error) throw error
    await withAdvisoryLock(pool, 'octadash_clickhouse_migrate', () =>
      migrateClickHouse(settings.clickhouseUrl),
    )
    say(`Restored ${id}; start web, ingest and worker again`)
    return manifest
  } finally {
    await rm(temp, { recursive: true, force: true })
    await clickhouse.close()
    await db.destroy()
  }
}
