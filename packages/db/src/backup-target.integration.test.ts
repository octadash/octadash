import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backupPrefix, getBackupTarget, readBackupTarget, setBackupTarget } from './backup-target'
import { createDb } from './client'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL
const SECRET = 'a-secret-of-at-least-thirty-two-characters'

describe('backupPrefix', () => {
  it('gives a folder of its own, ending in a slash', () => {
    expect(backupPrefix('')).toBe('backups/')
    expect(backupPrefix('/octadash/daily/')).toBe('octadash/daily/')
    expect(backupPrefix('files')).toBeNull()
  })
})

describe.skipIf(!url)('backup destination (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(() => migrateToLatest(db))
  afterAll(async () => {
    await setBackupTarget(db, null, SECRET)
    await pool.end()
  })

  it('keeps the secret encrypted, keeps it when left out and goes back to the server', async () => {
    await setBackupTarget(
      db,
      {
        endpoint: 'https://abc.r2.cloudflarestorage.com/',
        bucket: 'octadash-backups',
        region: '',
        prefix: '',
        accessKeyId: 'id-1',
        secretAccessKey: 'shh-1',
      },
      SECRET,
    )
    const row = await db.selectFrom('octadash_instance').select('backup_target').executeTakeFirst()
    expect(JSON.stringify(row?.backup_target)).not.toContain('shh-1')
    expect(await getBackupTarget(db)).toMatchObject({
      endpoint: 'https://abc.r2.cloudflarestorage.com',
      region: 'auto',
      prefix: 'backups/',
      accessKeyId: 'id-1',
    })

    await setBackupTarget(
      db,
      {
        endpoint: 'https://abc.r2.cloudflarestorage.com',
        bucket: 'octadash-backups',
        region: 'auto',
        prefix: 'daily',
        accessKeyId: 'id-2',
      },
      SECRET,
    )
    expect(await readBackupTarget(db, SECRET)).toMatchObject({
      prefix: 'daily/',
      accessKeyId: 'id-2',
      secretAccessKey: 'shh-1',
    })

    await setBackupTarget(db, null, SECRET)
    expect(await getBackupTarget(db)).toBeNull()
    await expect(
      setBackupTarget(
        db,
        { endpoint: 'https://x', bucket: 'b', region: 'auto', prefix: '', accessKeyId: 'id' },
        SECRET,
      ),
    ).rejects.toThrow('secret key')
  })
})
