import { describe, expect, it } from 'vitest'
import {
  type BackupManifest,
  backupId,
  backupsToDelete,
  clickhouseBaseFor,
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

  it('keeps the full backup a kept one builds on', () => {
    expect(
      backupsToDelete(
        [
          entry('2026-12-01T00-00-00Z'),
          entry('2026-12-02T00-00-00Z'),
          { id: '2026-12-03T00-00-00Z', complete: true, base: '2026-12-01T00-00-00Z' },
        ],
        1,
      ),
    ).toEqual(['2026-12-02T00-00-00Z'])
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

describe('clickhouseBaseFor', () => {
  const backup = (id: string, startedAt: string, base?: string) => ({
    id,
    manifest: {
      startedAt,
      clickhouse: { folder: 'clickhouse', database: 'octadash', migrations: [], base },
    },
  })
  const now = new Date('2026-12-08T03:00:00Z')
  const backups = [
    backup('2026-12-02T03-00-00Z', '2026-12-02T03:00:00Z'),
    backup('2026-12-03T03-00-00Z', '2026-12-03T03:00:00Z', '2026-12-02T03-00-00Z'),
    { id: '2026-12-04T03-00-00Z' },
  ]

  it('builds on the newest full backup while it is young enough', () => {
    expect(clickhouseBaseFor(backups, 'octadash', now, 7)).toBe('2026-12-02T03-00-00Z')
  })

  it('makes a full copy once the full one is too old, or when told to', () => {
    expect(clickhouseBaseFor(backups, 'octadash', now, 6)).toBeUndefined()
    expect(clickhouseBaseFor(backups, 'octadash', now, 0)).toBeUndefined()
    expect(clickhouseBaseFor([], 'octadash', now, 7)).toBeUndefined()
  })

  it('never builds on another database', () => {
    expect(clickhouseBaseFor(backups, 'other', now, 7)).toBeUndefined()
  })
})
