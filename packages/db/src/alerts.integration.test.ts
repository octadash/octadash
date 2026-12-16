import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acknowledgeIncidents,
  claimPendingIncidents,
  cleanRunbook,
  closeNotices,
  closeStaleMonitorIncidents,
  currentRunbook,
  existingProducts,
  lastClosedByHand,
  listIncidentsBetween,
  listOpenIncidents,
  listResolvedSince,
  listRuleOverrides,
  listRules,
  markNotified,
  openIncident,
  resolveIncident,
  saveRule,
  setRuleRunbook,
} from './alerts'
import { createChannel, deleteChannel, listChannels } from './channels'
import { createDb } from './client'
import { closeIncident } from './emergency'
import { migrateToLatest } from './migrate'
import { createMonitor, setMonitorStatus, updateMonitor } from './monitors'
import { createProject } from './projects'
import { listServiceWatches, setServiceWatch } from './service-watch'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000d1'
const other = '00000000-0000-4000-8000-0000000000d2'

describe.skipIf(!url)('alerts (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const T0 = new Date('2026-11-28T12:00:00Z')

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('alert_rule').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('channel').where('org_id', 'in', [org, other]).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('project').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('alert_rule').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('channel').where('org_id', 'in', [org, other]).execute()
    await pool.end()
  })

  it('seeds rules and lets a product override them', async () => {
    const project = await createProject(db, org, { name: 'Rules' })
    const defaults = await listRules(db, org, null)
    expect(defaults.find((r) => r.kind === 'monitor_down')).toMatchObject({
      level: 'emergency',
      params: { minutes: 2 },
      overridden: false,
    })
    await saveRule(db, org, project.id, 'monitor_down', {
      level: 'emergency',
      params: { minutes: 5 },
      channelIds: null,
    })
    const own = await listRules(db, org, project.id)
    expect(own.find((r) => r.kind === 'monitor_down')).toMatchObject({
      params: { minutes: 5 },
      overridden: true,
    })
    expect((await listRules(db, org, null)).find((r) => r.kind === 'monitor_down')?.params).toEqual(
      { minutes: 2 },
    )
    expect(await listRuleOverrides(db, org)).toContainEqual({
      kind: 'monitor_down',
      level: 'emergency',
      params: { minutes: 5 },
      product: { name: 'Rules', slug: project.slug },
    })
    // Another organization cannot override this product.
    expect(
      await saveRule(db, other, project.id, 'monitor_down', {
        level: 'off',
        params: {},
        channelIds: null,
      }),
    ).toBe(false)
  })

  it('opens one incident per key, waits its delay, and closes blips silently', async () => {
    const project = await createProject(db, org, { name: 'Incidents' })
    const input = {
      orgId: org,
      projectId: project.id,
      kind: 'monitor_down' as const,
      dedupeKey: `monitor:${project.id}:down`,
      data: { name: 'Site' },
      at: T0,
    }
    const first = await openIncident(db, input)
    expect(first?.notify_after.toISOString()).toBe('2026-11-28T12:02:00.000Z')
    expect(await openIncident(db, { ...input, at: new Date(T0.getTime() + 1000) })).toBeNull()

    const before = await db
      .transaction()
      .execute((trx) => claimPendingIncidents(trx, new Date(T0.getTime() + 60_000)))
    expect(before.some((i) => i.id === first?.id)).toBe(false)
    const due = await db
      .transaction()
      .execute((trx) => claimPendingIncidents(trx, new Date(T0.getTime() + 121_000)))
    expect(due.some((i) => i.id === first?.id)).toBe(true)
    await markNotified(db, [first?.id ?? ''], 'open', T0)

    expect(
      await acknowledgeIncidents(
        db,
        other,
        [first?.id ?? ''],
        '00000000-0000-4000-8000-0000000000a2',
        T0,
      ),
    ).toEqual([])
    expect(
      await acknowledgeIncidents(
        db,
        org,
        [first?.id ?? ''],
        '00000000-0000-4000-8000-0000000000a1',
        T0,
      ),
    ).toEqual([first?.id])
    // The first person keeps it.
    expect(
      await acknowledgeIncidents(
        db,
        org,
        [first?.id ?? ''],
        '00000000-0000-4000-8000-0000000000a2',
        T0,
      ),
    ).toEqual([])
    expect((await listOpenIncidents(db, org)).find((i) => i.id === first?.id)).toMatchObject({
      acknowledged_by: '00000000-0000-4000-8000-0000000000a1',
    })

    await resolveIncident(db, input.dedupeKey, new Date(T0.getTime() + 300_000))
    const resolved = await db
      .transaction()
      .execute((trx) => claimPendingIncidents(trx, new Date(T0.getTime() + 301_000)))
    expect(resolved.find((i) => i.id === first?.id)?.resolved_at).not.toBeNull()
    await markNotified(db, [first?.id ?? ''], 'resolve', T0)
    // The strip turns green for a moment: what ended, and who was on it.
    const ended = await listResolvedSince(db, org, new Date(T0.getTime() + 299_000))
    expect(ended.find((i) => i.id === first?.id)).toMatchObject({
      project_name: 'Incidents',
      acknowledged_by: '00000000-0000-4000-8000-0000000000a1',
      closed_by: null,
    })
    expect(await listResolvedSince(db, other, T0)).toEqual([])

    // A blip: down and back before the delay. Nobody is told, either way.
    const blip = await openIncident(db, { ...input, at: new Date(T0.getTime() + 400_000) })
    expect(blip).not.toBeNull()
    await resolveIncident(db, input.dedupeKey, new Date(T0.getTime() + 430_000))
    const after = await db
      .transaction()
      .execute((trx) => claimPendingIncidents(trx, new Date(T0.getTime() + 900_000)))
    expect(after.some((i) => i.id === blip?.id)).toBe(false)

    // The timeline of a period: whatever was open at some point of it.
    const at = (ms: number) => new Date(T0.getTime() + ms)
    const between = await listIncidentsBetween(db, org, [project.id], at(200_000), at(410_000))
    expect(between.map((i) => i.id)).toEqual([first?.id, blip?.id])
    expect(await listIncidentsBetween(db, org, null, at(500_000), at(600_000))).toEqual([])
    expect(await listIncidentsBetween(db, org, [], T0, at(600_000))).toEqual([])
    expect(await listIncidentsBetween(db, other, null, T0, at(600_000))).toEqual([])
  })

  it('tells a close by hand from a close by the check, and which products still exist', async () => {
    const project = await createProject(db, org, { name: 'Services' })
    const open = (service: string, at: Date) =>
      openIncident(db, {
        orgId: org,
        projectId: project.id,
        kind: 'service_silent',
        dedupeKey: `logs:${project.id}:${service}:silent`,
        data: { service },
        at,
      })
    const byHand = await open('worker', T0)
    const byCheck = await open('api', T0)
    expect(byHand && byCheck).toBeTruthy()
    const closedAt = new Date(T0.getTime() + 600_000)
    await closeIncident(
      db,
      org,
      byHand?.id ?? '',
      crypto.randomUUID(),
      'Removed on purpose',
      closedAt,
    )
    await resolveIncident(db, `logs:${project.id}:api:silent`, closedAt)
    const closed = await lastClosedByHand(db, 'service_silent', T0)
    expect(closed.get(`logs:${project.id}:worker:silent`)).toEqual(closedAt)
    expect(closed.has(`logs:${project.id}:api:silent`)).toBe(false)
    // Only closes from `since` on.
    const later = await lastClosedByHand(db, 'service_silent', new Date(closedAt.getTime() + 1))
    expect(later.has(`logs:${project.id}:worker:silent`)).toBe(false)

    const gone = crypto.randomUUID()
    const found = await existingProducts(db, [project.id, project.id, gone])
    expect(found).toEqual(new Set([`${org}|${project.id}`]))
    expect(await existingProducts(db, [])).toEqual(new Set())
  })

  it('keeps how each service is watched, per product', async () => {
    const project = await createProject(db, org, { name: 'Watched' })
    expect(await setServiceWatch(db, org, project.id, 'web', { mode: 'off' })).toBe(true)
    expect(
      await setServiceWatch(db, org, project.id, 'worker', { mode: 'fixed', minutes: 15 }),
    ).toBe(true)
    // Another organization cannot touch this product.
    expect(await setServiceWatch(db, other, project.id, 'web', { mode: 'auto' })).toBe(false)
    await expect(
      setServiceWatch(db, org, project.id, 'worker', { mode: 'fixed', minutes: 0 }),
    ).rejects.toThrow()
    expect(await listServiceWatches(db, org, project.id)).toEqual([
      { orgId: org, projectId: project.id, service: 'web', mode: 'off', minutes: null },
      { orgId: org, projectId: project.id, service: 'worker', mode: 'fixed', minutes: 15 },
    ])
    // Changing it keeps one row; automatic removes it.
    await setServiceWatch(db, org, project.id, 'worker', { mode: 'off', minutes: 15 })
    await setServiceWatch(db, org, project.id, 'web', { mode: 'auto' })
    expect(await listServiceWatches(db, null, project.id)).toEqual([
      { orgId: org, projectId: project.id, service: 'worker', mode: 'off', minutes: null },
    ])
  })

  it('does not open incidents for a rule that is off', async () => {
    const project = await createProject(db, org, { name: 'Off' })
    await saveRule(db, org, project.id, 'cert_expiring', {
      level: 'off',
      params: { days: 7 },
      channelIds: null,
    })
    expect(
      await openIncident(db, {
        orgId: org,
        projectId: project.id,
        kind: 'cert_expiring',
        dedupeKey: `cert:${project.id}`,
        data: {},
        at: T0,
      }),
    ).toBeNull()
  })

  it('keeps a new issue notice off every list of emergencies and closes it once sent', async () => {
    const project = await createProject(db, org, { name: 'Notices' })
    const input = {
      orgId: org,
      projectId: project.id,
      kind: 'new_issue' as const,
      dedupeKey: `errors:issue:${project.id}:new`,
      data: { type: 'TypeError' },
      at: T0,
    }
    expect(await openIncident(db, input)).toBeNull()
    await saveRule(db, org, project.id, 'new_issue', {
      level: 'emergency',
      params: {},
      channelIds: null,
    })
    const notice = await openIncident(db, input)
    expect(notice).not.toBeNull()
    expect((await listOpenIncidents(db, org)).some((i) => i.id === notice?.id)).toBe(false)
    expect(
      (await listIncidentsBetween(db, org, [project.id], T0, new Date(T0.getTime() + 60_000)))
        .length,
    ).toBe(0)
    const sent = new Date(T0.getTime() + 60_000)
    await db.transaction().execute(async (trx) => {
      const pending = await claimPendingIncidents(trx, sent)
      expect(pending.some((i) => i.id === notice?.id)).toBe(true)
      await markNotified(trx, [notice?.id ?? ''], 'open', sent)
      await closeNotices(trx, [notice?.id ?? ''], sent)
    })
    await db.transaction().execute(async (trx) => {
      expect((await claimPendingIncidents(trx, sent)).some((i) => i.id === notice?.id)).toBe(false)
    })
    expect(await listResolvedSince(db, org, T0)).not.toContainEqual(
      expect.objectContaining({ id: notice?.id }),
    )
  })

  it('stores channels per organization', async () => {
    const channel = await createChannel(db, org, {
      integration: 'telegram',
      name: 'Telegram',
      locale: 'pt-BR',
      config: { chatId: '1' },
      secrets: { botToken: 'v1.x.y.z' },
      enabled: true,
    })
    expect((await listChannels(db, org)).map((c) => c.id)).toContain(channel.id)
    expect(await listChannels(db, other)).toHaveLength(0)
    await deleteChannel(db, other, channel.id)
    expect(await listChannels(db, org)).toHaveLength(1)
  })

  it('closes, without a message, the outage of a monitor someone paused', async () => {
    const project = await createProject(db, org, { name: 'Paused' })
    const monitor = await createMonitor(db, org, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    if (!monitor) throw new Error('monitor not created')
    await setMonitorStatus(db, monitor.id, 'unknown', 'down', T0)
    const dedupeKey = `monitor:${monitor.id}:down`
    await openIncident(db, {
      orgId: org,
      projectId: project.id,
      monitorId: monitor.id,
      kind: 'monitor_down',
      dedupeKey,
      data: {},
      at: T0,
    })
    expect(await closeStaleMonitorIncidents(db, T0)).toEqual([])
    await db.updateTable('monitor').set({ paused: true }).where('id', '=', monitor.id).execute()
    expect(await closeStaleMonitorIncidents(db, T0)).toEqual([org])
    const row = await db
      .selectFrom('incident')
      .selectAll()
      .where('dedupe_key', '=', dedupeKey)
      .executeTakeFirstOrThrow()
    expect(row.resolved_at).not.toBeNull()
    expect(row.notified_resolve_at).not.toBeNull()
  })

  it("shows the monitor's runbook over the rule's, and keeps the one an incident opened with", async () => {
    expect(cleanRunbook('  ')).toBeNull()
    expect(cleanRunbook(' Restart it. ')).toBe('Restart it.')
    expect(cleanRunbook('x'.repeat(4001))).toBeUndefined()
    const project = await createProject(db, org, { name: 'Runbooks' })
    const monitor = await createMonitor(db, org, project.id, {
      name: 'API',
      kind: 'health',
      url: 'https://api.example.com/health',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    if (!monitor) throw new Error('monitor not created')
    await setRuleRunbook(db, org, 'monitor_down', 'Check the provider status page.')
    const incident = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      monitorId: monitor.id,
      kind: 'monitor_down',
      dedupeKey: `monitor:${monitor.id}:runbook`,
      data: { name: 'API' },
      at: T0,
    })
    if (!incident) throw new Error('incident not opened')
    expect((incident.data as { runbook?: string }).runbook).toBe('Check the provider status page.')
    const row = { ...incident, monitor_id: monitor.id }
    expect(await currentRunbook(db, row)).toEqual({
      text: 'Check the provider status page.',
      from: 'rule',
    })
    // Saving the rule's level and numbers keeps the runbook.
    await saveRule(db, org, null, 'monitor_down', {
      level: 'emergency',
      params: { minutes: 2 },
      channelIds: null,
    })
    expect((await listRules(db, org, null)).find((r) => r.kind === 'monitor_down')?.runbook).toBe(
      'Check the provider status page.',
    )
    await updateMonitor(db, org, monitor.id, {
      name: 'API',
      url: monitor.url,
      intervalSeconds: 60,
      graceSeconds: 0,
      runbook: 'Restart the api container in Coolify.',
    })
    expect(await currentRunbook(db, row)).toEqual({
      text: 'Restart the api container in Coolify.',
      from: 'monitor',
    })
    // Another organization's monitor id gives nothing of this one's.
    expect(await currentRunbook(db, { ...row, org_id: other })).toBeNull()
    // What the message carried stays as it was.
    const kept = await db
      .selectFrom('incident')
      .select('data')
      .where('id', '=', incident.id)
      .executeTakeFirstOrThrow()
    expect((kept.data as { runbook?: string }).runbook).toBe('Check the provider status page.')
    await setRuleRunbook(db, org, 'monitor_down', null)
  })

  it('keeps a slow line only on pages and /health, and ends "slow" quietly when the line goes', async () => {
    const project = await createProject(db, org, { name: 'Slow' })
    const job = await createMonitor(db, org, project.id, {
      name: 'Backup',
      kind: 'heartbeat',
      url: null,
      intervalSeconds: 3600,
      graceSeconds: 60,
      slowMs: 500,
    })
    expect(job?.slow_ms).toBeNull()
    const api = await createMonitor(db, org, project.id, {
      name: 'API',
      kind: 'health',
      url: 'https://api.example.com/health',
      intervalSeconds: 60,
      graceSeconds: 0,
      slowMs: 800,
    })
    if (!api) throw new Error('monitor not created')
    expect(api.slow_ms).toBe(800)
    expect((await listRules(db, org, null)).find((r) => r.kind === 'monitor_slow')).toMatchObject({
      level: 'signal',
      params: { checks: 5 },
    })
    const dedupeKey = `monitor:${api.id}:slow`
    const opened = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      monitorId: api.id,
      kind: 'monitor_slow',
      dedupeKey,
      data: { name: 'API', ms: 1200, threshold: 800, checks: 5 },
      at: T0,
    })
    expect(opened?.level).toBe('signal')
    // It still has its line: stays open.
    await closeStaleMonitorIncidents(db, T0)
    const open = await db
      .selectFrom('incident')
      .select('resolved_at')
      .where('dedupe_key', '=', dedupeKey)
      .executeTakeFirstOrThrow()
    expect(open.resolved_at).toBeNull()
    await updateMonitor(db, org, api.id, {
      name: 'API',
      url: api.url,
      intervalSeconds: 60,
      graceSeconds: 0,
      slowMs: null,
    })
    expect(await closeStaleMonitorIncidents(db, T0)).toEqual([org])
    const row = await db
      .selectFrom('incident')
      .select(['resolved_at', 'notified_resolve_at'])
      .where('dedupe_key', '=', dedupeKey)
      .executeTakeFirstOrThrow()
    expect(row.resolved_at).not.toBeNull()
    expect(row.notified_resolve_at).not.toBeNull()
  })
})
