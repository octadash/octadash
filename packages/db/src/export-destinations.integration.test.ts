import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  deleteExportDestination,
  dueExportDestinations,
  type ExportDestinationInput,
  finishExportRun,
  getExportDestination,
  listExportDestinations,
  saveExportDestination,
  saveExportPosition,
  setExportDestinationEnabled,
} from './export-destinations'
import { migrateToLatest } from './migrate'
import { deleteOrganizationData } from './organization'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('export destinations (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  beforeAll(() => migrateToLatest(db))
  afterAll(() => pool.end())

  const input = (overrides: Partial<ExportDestinationInput> = {}): ExportDestinationInput => ({
    name: 'Warehouse',
    type: 's3',
    kinds: ['events', 'logs'],
    projectIds: null,
    format: 'ndjson',
    everyMinutes: 60,
    config: { endpoint: 'https://s3.example.com', bucket: 'b-1', accessKeyId: 'AK' },
    secrets: { secretAccessKey: 'v1.encrypted' },
    enabled: true,
    ...overrides,
  })

  it('starts each kind when it is made, keeps positions and secrets through an edit', async () => {
    const org = crypto.randomUUID()
    const made = new Date('2026-12-16T03:00:00.123Z')
    const id = await saveExportDestination(db, org, input(), { now: made, createdBy: 'u1' })
    const saved = await getExportDestination(db, org, id)
    expect(saved?.positions).toEqual({
      events: '2026-12-16 03:00:00.123',
      logs: '2026-12-16 03:00:00.123',
    })
    expect(saved?.secrets).toEqual({ secretAccessKey: 'v1.encrypted' })
    expect((await listExportDestinations(db, org))[0]?.savedSecrets).toEqual(['secretAccessKey'])

    await saveExportPosition(db, id, 'events', '2026-12-16 03:10:00.000', 42)
    await finishExportRun(db, id, 'The bucket refused the file: 403', made)

    // Logs out, errors in, the secret left as saved: events keep their place.
    const later = new Date('2026-12-16T04:00:00.000Z')
    await saveExportDestination(
      db,
      org,
      input({ name: 'Lake', kinds: ['events', 'errors'], secrets: {} }),
      { id, now: later },
    )
    const edited = await getExportDestination(db, org, id)
    expect(edited?.name).toBe('Lake')
    expect(edited?.positions).toEqual({
      events: '2026-12-16 03:10:00.000',
      errors: '2026-12-16 04:00:00.000',
    })
    expect(edited?.secrets).toEqual({ secretAccessKey: 'v1.encrypted' })
    expect(edited?.rowsSent).toBe(42)
    expect(edited?.lastError).toBeNull()

    await expect(saveExportDestination(db, crypto.randomUUID(), input(), { id })).rejects.toThrow(
      'No such destination',
    )
    expect(await deleteExportDestination(db, crypto.randomUUID(), id)).toBe(false)
    expect(await deleteExportDestination(db, org, id)).toBe(true)
  })

  it('is due when never run or its interval has passed, and only when on', async () => {
    const org = crypto.randomUUID()
    const id = await saveExportDestination(db, org, input({ everyMinutes: 5 }))
    const due = async (at: Date) => (await dueExportDestinations(db, at)).some((d) => d.id === id)
    const run = new Date('2030-01-01T00:00:00Z')
    expect(await due(run)).toBe(true)
    await finishExportRun(db, id, null, run)
    expect(await due(new Date(run.getTime() + 60_000))).toBe(false)
    // A minute of slack: a run that starts a few seconds early still counts.
    expect(await due(new Date(run.getTime() + 4 * 60_000))).toBe(true)
    await setExportDestinationEnabled(db, org, id, false)
    expect(await due(new Date(run.getTime() + 10 * 60_000))).toBe(false)
  })

  it('goes with the organization', async () => {
    const org = crypto.randomUUID()
    await saveExportDestination(db, org, input())
    await deleteOrganizationData(db, org)
    expect(await listExportDestinations(db, org)).toEqual([])
  })

  it('needs at least one kind', async () => {
    await expect(
      saveExportDestination(db, crypto.randomUUID(), input({ kinds: [] })),
    ).rejects.toThrow('at least one kind')
  })
})
