import { describe, expect, it } from 'vitest'
import { backupSettings } from './settings'

const env = {
  DATABASE_URL: 'postgres://pg/octadash',
  CLICKHOUSE_URL: 'http://ch:8123/octadash',
  STORAGE_ENDPOINT: 'http://garage:3900',
  STORAGE_BUCKET: 'octadash',
  STORAGE_REGION: 'garage',
  STORAGE_ACCESS_KEY_ID: 'files-id',
  STORAGE_SECRET_ACCESS_KEY: 'files-secret',
  OCTADASH_BACKUP_PREFIX: 'backups/',
  OCTADASH_BACKUP_KEEP: 7,
  OCTADASH_BACKUP_FULL_EVERY_DAYS: 7,
} as Parameters<typeof backupSettings>[0]
const say = () => {}

describe('backupSettings', () => {
  it('uses the destination chosen in the panel first', () => {
    const settings = backupSettings(
      { ...env, OCTADASH_BACKUP_ENDPOINT: 'https://s3.example.com' },
      say,
      {
        endpoint: 'https://abc.r2.cloudflarestorage.com',
        bucket: 'octadash-backups',
        region: 'auto',
        prefix: 'daily/',
        accessKeyId: 'r2-id',
        secretAccessKey: 'r2-secret',
      },
    )
    expect(settings.target).toEqual({
      endpoint: 'https://abc.r2.cloudflarestorage.com',
      bucket: 'octadash-backups',
      region: 'auto',
      accessKeyId: 'r2-id',
      secretAccessKey: 'r2-secret',
    })
    expect(settings.prefix).toBe('daily/')
    expect(settings.files?.endpoint).toBe('http://garage:3900')
  })

  it('then OCTADASH_BACKUP_*, then the file storage', () => {
    expect(
      backupSettings(
        {
          ...env,
          OCTADASH_BACKUP_ENDPOINT: 'https://s3.example.com',
          OCTADASH_BACKUP_ACCESS_KEY_ID: 'id',
          OCTADASH_BACKUP_SECRET_ACCESS_KEY: 'secret',
          OCTADASH_BACKUP_BUCKET: 'elsewhere',
        },
        say,
      ).target,
    ).toMatchObject({ endpoint: 'https://s3.example.com', bucket: 'elsewhere', region: 'garage' })
    expect(backupSettings(env, say).target).toMatchObject({
      endpoint: 'http://garage:3900',
      bucket: 'octadash',
    })
  })

  it('says where to choose one when there is nowhere to write', () => {
    expect(() => backupSettings({ ...env, STORAGE_ENDPOINT: undefined }, say)).toThrow(
      'Settings › File storage › Backups',
    )
  })
})
