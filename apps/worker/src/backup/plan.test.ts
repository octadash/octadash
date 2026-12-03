import { describe, expect, it } from 'vitest'
import {
  type BackupManifest,
  backupId,
  backupsToDelete,
  formatBytes,
  isBackupId,
  unknownMigrations,
} from './plan'

describe('backupId', () => {
  it('names a backup by its UTC second, sortable and safe as a folder', () => {
    const id = backupId(new Date('2026-12-03T01:20:05.123Z'))
    expect(id).toBe('2026-12-03T01-20-05Z')
    expect(isBackupId(id)).toBe(true)
    expect(isBackupId('files')).toBe(false)
  })
})

describe('backupsToDelete', () => {
  const entry = (id: string, complete = true) => ({ id, complete })

  it('keeps the newest complete backups and deletes older ones', () => {
    expect(
      backupsToDelete(
        [
          entry('2026-12-01T00-00-00Z'),
          entry('2026-12-03T00-00-00Z'),
          entry('2026-12-02T00-00-00Z'),
        ],
        2,
      ),
    ).toEqual(['2026-12-01T00-00-00Z'])
  })

  it('deletes a run that died but leaves one that may still be running', () => {
    expect(
      backupsToDelete(
        [
          entry('2026-12-01T00-00-00Z', false),
          entry('2026-12-02T00-00-00Z'),
          entry('2026-12-03T00-00-00Z', false),
        ],
        7,
      ),
    ).toEqual(['2026-12-01T00-00-00Z'])
  })

  it('deletes nothing when no backup finished', () => {
    expect(backupsToDelete([entry('2026-12-01T00-00-00Z', false)], 1)).toEqual([])
  })
})

describe('unknownMigrations', () => {
  const manifest = {
    postgres: { migrations: ['0001_a', '0002_b'] },
    clickhouse: { migrations: ['0001_c'] },
  } as BackupManifest

  it('passes a backup from this version or an older one', () => {
    expect(
      unknownMigrations(manifest, {
        postgres: ['0001_a', '0002_b', '0003_new'],
        clickhouse: ['0001_c'],
      }),
    ).toEqual([])
  })

  it('names what a newer version added', () => {
    expect(unknownMigrations(manifest, { postgres: ['0001_a'], clickhouse: [] })).toEqual([
      '0002_b',
      '0001_c',
    ])
  })
})

describe('formatBytes', () => {
  it('reads like a person would say it', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB')
  })
})
