import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import {
  createMonitor,
  deleteMonitor,
  dismissSameServer,
  getMonitor,
  isHeartbeatToken,
  listActiveMonitors,
  listMonitors,
  setDnsAnswer,
  setMonitorStatus,
  updateMonitor,
} from './monitors'
import { createProject } from './projects'
import { createSource, deleteSource } from './sources'

const url = process.env.DATABASE_URL
const orgA = '00000000-0000-4000-8000-0000000000a1'
const orgB = '00000000-0000-4000-8000-0000000000b1'

describe.skipIf(!url)('monitors (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', 'in', [orgA, orgB]).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('project').where('org_id', 'in', [orgA, orgB]).execute()
    await pool.end()
  })

  it('creates site and heartbeat monitors, scoped to the organization', async () => {
    const project = await createProject(db, orgA, { name: 'Monitored' })
    const site = await createMonitor(db, orgA, project.id, {
      name: ' Site ',
      kind: 'site',
      url: 'https://example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    expect(site).toMatchObject({
      name: 'Site',
      kind: 'site',
      heartbeat_token: null,
      status: 'unknown',
    })

    const beat = await createMonitor(db, orgA, project.id, {
      name: 'Backup',
      kind: 'heartbeat',
      url: 'https://ignored.example.com',
      intervalSeconds: 3600,
      graceSeconds: 600,
    })
    expect(beat?.url).toBeNull()
    expect(isHeartbeatToken(beat?.heartbeat_token ?? '')).toBe(true)

    // Another organization cannot add monitors to this product.
    expect(
      await createMonitor(db, orgB, project.id, {
        name: 'X',
        kind: 'site',
        url: 'https://x.example.com',
        intervalSeconds: 60,
        graceSeconds: 0,
      }),
    ).toBeNull()
    expect(await listMonitors(db, orgA, project.id)).toHaveLength(2)
    expect(await listMonitors(db, orgB, project.id)).toHaveLength(0)
    expect(await deleteMonitor(db, orgB, site?.id ?? '')).toBe(false)
  })

  it('links a monitor to a source of its own product, and keeps it when the source goes', async () => {
    const project = await createProject(db, orgA, { name: 'Linked' })
    const other = await createProject(db, orgA, { name: 'Other' })
    const docs = await createSource(db, orgA, project.id, {
      name: 'Docs',
      platform: 'nextjs',
      areas: ['traffic'],
    })
    const elsewhere = await createSource(db, orgA, other.id, {
      name: 'Elsewhere',
      platform: 'nextjs',
      areas: [],
    })
    const input = {
      name: 'Docs',
      kind: 'site' as const,
      url: 'https://docs.example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    }
    const linked = await createMonitor(db, orgA, project.id, { ...input, sourceId: docs?.id })
    expect(linked?.source_id).toBe(docs?.id)
    // A source of another product is not linked.
    const stray = await createMonitor(db, orgA, project.id, { ...input, sourceId: elsewhere?.id })
    expect(stray?.source_id).toBeNull()

    // Editing without a source drops the link; with one, sets it again.
    await updateMonitor(db, orgA, linked?.id ?? '', { ...input, sourceId: null })
    expect((await getMonitor(db, orgA, linked?.id ?? ''))?.source_id).toBeNull()
    await updateMonitor(db, orgA, linked?.id ?? '', { ...input, sourceId: docs?.id })
    expect((await getMonitor(db, orgA, linked?.id ?? ''))?.source_id).toBe(docs?.id)

    await deleteSource(db, orgA, docs?.id ?? '')
    const kept = await getMonitor(db, orgA, linked?.id ?? '')
    expect(kept?.name).toBe('Docs')
    expect(kept?.source_id).toBeNull()
  })

  it('closes the same-server notice only for the monitors given, in the organization', async () => {
    const project = await createProject(db, orgA, { name: 'Same server' })
    const monitor = await createMonitor(db, orgA, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    await dismissSameServer(db, orgB, [monitor?.id ?? ''])
    expect((await getMonitor(db, orgA, monitor?.id ?? ''))?.same_server_dismissed_at).toBeNull()
    await dismissSameServer(db, orgA, [monitor?.id ?? ''])
    expect(
      (await getMonitor(db, orgA, monitor?.id ?? ''))?.same_server_dismissed_at,
    ).toBeInstanceOf(Date)
    await dismissSameServer(db, orgA, ['', 'not-an-id'])
  })

  it('changes status only from the expected state', async () => {
    const project = await createProject(db, orgA, { name: 'Status' })
    const monitor = await createMonitor(db, orgA, project.id, {
      name: 'API',
      kind: 'health',
      url: 'https://example.com/health',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    const id = monitor?.id ?? ''
    const at = new Date('2026-11-28T10:00:00Z')
    expect(await setMonitorStatus(db, id, 'unknown', 'down', at)).toBe(true)
    expect(await setMonitorStatus(db, id, 'unknown', 'down', at)).toBe(false)

    const paused = await updateMonitor(db, orgA, id, {
      name: 'API',
      url: 'https://example.com/health',
      intervalSeconds: 120,
      graceSeconds: 0,
      paused: true,
    })
    expect(paused).toMatchObject({ status: 'down', interval_seconds: 120, paused: true })
    expect((await listActiveMonitors(db)).some((m) => m.id === id)).toBe(false)
  })

  it('keeps a DNS answer, and forgets it when the name or record changes', async () => {
    const project = await createProject(db, orgA, { name: 'Named' })
    const dns = await createMonitor(db, orgA, project.id, {
      name: 'Mail',
      kind: 'dns',
      url: 'dns://pagebird.com/MX',
      intervalSeconds: 300,
      graceSeconds: 0,
      keyword: 'mx1.pagebird.com',
      keywordAbsent: true,
      slowMs: 500,
    })
    expect(dns).toMatchObject({ keyword: 'mx1.pagebird.com', keyword_absent: false, slow_ms: null })
    await setDnsAnswer(db, dns?.id ?? '', ['10 mx1.pagebird.com'])
    const active = (await listActiveMonitors(db)).find((m) => m.id === dns?.id)
    expect(active?.dns_answer).toEqual(['10 mx1.pagebird.com'])
    const input = { name: 'Mail', intervalSeconds: 300, graceSeconds: 0 }
    await updateMonitor(db, orgA, dns?.id ?? '', { ...input, url: 'dns://pagebird.com/MX' })
    expect((await getMonitor(db, orgA, dns?.id ?? ''))?.dns_answer).toEqual(['10 mx1.pagebird.com'])
    await updateMonitor(db, orgA, dns?.id ?? '', { ...input, url: 'dns://pagebird.com/TXT' })
    expect((await getMonitor(db, orgA, dns?.id ?? ''))?.dns_answer).toBeNull()
  })

  it('keeps TCP and UDP targets with their payload, and keywords for pages', async () => {
    const project = await createProject(db, orgA, { name: 'Ports' })
    const sip = await createMonitor(db, orgA, project.id, {
      name: 'SIP',
      kind: 'udp',
      url: 'udp://voice.example.com:5080',
      intervalSeconds: 60,
      graceSeconds: 0,
      payload: 'OPTIONS sip:voice.example.com:5080 SIP/2.0\n\n',
      keyword: 'SIP/2.0',
      keywordAbsent: true,
    })
    // A port monitor never reads "must not contain": it is for pages.
    expect(sip).toMatchObject({
      kind: 'udp',
      url: 'udp://voice.example.com:5080',
      keyword: 'SIP/2.0',
      keyword_absent: false,
    })
    const page = await createMonitor(db, orgA, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
      payload: 'ignored',
      keyword: 'Maintenance',
      keywordAbsent: true,
    })
    expect(page).toMatchObject({ payload: null, keyword: 'Maintenance', keyword_absent: true })
    const cleared = await updateMonitor(db, orgA, sip?.id ?? '', {
      name: 'SIP',
      url: 'udp://voice.example.com:5080',
      intervalSeconds: 60,
      graceSeconds: 0,
      keyword: null,
    })
    expect(cleared).toMatchObject({ keyword: null, payload: expect.stringContaining('OPTIONS') })
    const active = (await listActiveMonitors(db)).find((m) => m.id === sip?.id)
    expect(active).toMatchObject({ kind: 'udp', payload: expect.stringContaining('OPTIONS') })
  })

  it('keeps the parts of a status page only for status monitors', async () => {
    const project = await createProject(db, orgA, { name: 'Providers' })
    const cloud = await createMonitor(db, orgA, project.id, {
      name: 'Cloudflare',
      kind: 'status',
      url: 'https://www.cloudflarestatus.com/api/v2/summary.json',
      intervalSeconds: 300,
      graceSeconds: 0,
      statusParts: [
        ' Cloudflare Sites and Services › API ',
        'Cloudflare Sites and Services › API',
        '',
      ],
    })
    expect(cloud?.status_parts).toEqual(['Cloudflare Sites and Services › API'])
    const whole = await updateMonitor(db, orgA, cloud?.id ?? '', {
      name: 'Cloudflare',
      url: cloud?.url ?? null,
      intervalSeconds: 300,
      graceSeconds: 0,
      statusParts: [],
    })
    expect(whole?.status_parts).toEqual([])
    // Unchanged when not given.
    const kept = await updateMonitor(db, orgA, cloud?.id ?? '', {
      name: 'Cloudflare status',
      url: cloud?.url ?? null,
      intervalSeconds: 300,
      graceSeconds: 0,
    })
    expect(kept?.status_parts).toEqual([])
    const site = await createMonitor(db, orgA, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://providers.example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
      statusParts: ['API'],
    })
    expect(site?.status_parts).toEqual([])
    const active = (await listActiveMonitors(db)).find((m) => m.id === cloud?.id)
    expect(active?.status_parts).toEqual([])
  })
})
