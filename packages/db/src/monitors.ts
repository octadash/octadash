import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import type { MonitorKind, MonitorStatus } from './schema'

/** What the owner fills in. A heartbeat has no URL; the others have no token. */
export interface MonitorInput {
  name: string
  kind: MonitorKind
  url: string | null
  intervalSeconds: number
  graceSeconds: number
  /** Heartbeats only: a cron schedule instead of the interval. */
  schedule?: string | null
  /** Sites and /health: how long to wait for an answer. Default 10. */
  timeoutSeconds?: number
  /** TCP and UDP: what is sent (see the monitor table). */
  payload?: string | null
  /** Sites, /health, TCP and UDP: text the answer must contain. DNS: a record must contain it. */
  keyword?: string | null
  /** Sites and /health: the keyword must not be in the page. */
  keywordAbsent?: boolean
  /** What to do when it goes down; null removes it, undefined keeps it. */
  runbook?: string | null
  /** Sites and /health: slower answers count as slow; null removes it, undefined keeps it. */
  slowMs?: number | null
  /** Status pages: the parts the product uses ("Group › Name"); empty for the whole page. */
  statusParts?: string[]
  /** Heartbeats only: the token already shown to the owner before saving. */
  heartbeatToken?: string
  /** The source of the same product it checks; null unlinks, undefined keeps it. */
  sourceId?: string | null
}

/** Status parts as kept: trimmed, without repeats, at most 50 of 200 characters. */
export function cleanParts(parts: string[] | undefined): string[] {
  const kept = new Set<string>()
  for (const part of parts ?? []) {
    const name = part.trim().slice(0, 200)
    if (name) kept.add(name)
  }
  return [...kept].slice(0, 50)
}

/** TCP and UDP monitors: their target is `tcp://host:port` and they may send a payload. */
export function portKind(kind: MonitorKind): kind is 'tcp' | 'udp' {
  return kind === 'tcp' || kind === 'udp'
}

/** Kinds whose answer can be read for a keyword: a heartbeat and a ping have none. */
export function readsAnswer(kind: MonitorKind): boolean {
  return kind !== 'heartbeat' && kind !== 'ping'
}

/** The source id when it belongs to this product of this organization, else null. */
async function sourceOf(db: Db, orgId: string, projectId: string, sourceId: string | null) {
  if (!sourceId) return null
  const row = await db
    .selectFrom('source')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('id', '=', sourceId)
    .executeTakeFirst()
  return row?.id ?? null
}

/** 24 random bytes in URL-safe base64: the secret part of a heartbeat URL. */
export function generateHeartbeatToken(): string {
  return randomBytes(24).toString('base64url')
}

export function isHeartbeatToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(value)
}

export function listMonitors(db: Db, orgId: string, projectId: string) {
  return db
    .selectFrom('monitor')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .orderBy('created_at')
    .execute()
}

/** Every monitor of an organization, for the overview. */
export function listOrgMonitors(db: Db, orgId: string) {
  return db
    .selectFrom('monitor')
    .selectAll()
    .where('org_id', '=', orgId)
    .orderBy('created_at')
    .execute()
}

export function getMonitor(db: Db, orgId: string, monitorId: string) {
  return db
    .selectFrom('monitor')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', monitorId)
    .executeTakeFirst()
}

export async function createMonitor(db: Db, orgId: string, projectId: string, input: MonitorInput) {
  const heartbeat = input.kind === 'heartbeat'
  const sourceId = await sourceOf(db, orgId, projectId, input.sourceId ?? null)
  // The product must belong to the organization; the insert reads it from there.
  const row = await db
    .insertInto('monitor')
    .columns([
      'id',
      'org_id',
      'project_id',
      'name',
      'kind',
      'url',
      'interval_seconds',
      'grace_seconds',
      'heartbeat_token',
      'schedule',
      'timeout_seconds',
      'source_id',
      'payload',
      'keyword',
      'keyword_absent',
      'runbook',
      'slow_ms',
      'status_parts',
    ])
    .expression((eb) =>
      eb
        .selectFrom('project')
        .select([
          eb.val(uuidv7()).as('id'),
          'org_id',
          'id as project_id',
          eb.val(input.name.trim()).as('name'),
          eb.val(input.kind).as('kind'),
          eb.val(heartbeat ? null : input.url).as('url'),
          eb.val(input.intervalSeconds).as('interval_seconds'),
          eb.val(input.graceSeconds).as('grace_seconds'),
          eb
            .val(
              heartbeat
                ? input.heartbeatToken && isHeartbeatToken(input.heartbeatToken)
                  ? input.heartbeatToken
                  : generateHeartbeatToken()
                : null,
            )
            .as('heartbeat_token'),
          eb.val(heartbeat ? (input.schedule ?? null) : null).as('schedule'),
          eb.val(input.timeoutSeconds ?? 10).as('timeout_seconds'),
          eb.val(sourceId).as('source_id'),
          eb.val(portKind(input.kind) ? (input.payload ?? null) : null).as('payload'),
          eb.val(readsAnswer(input.kind) ? (input.keyword ?? null) : null).as('keyword'),
          eb.val(slowKind(input.kind) && (input.keywordAbsent ?? false)).as('keyword_absent'),
          eb.val(input.runbook ?? null).as('runbook'),
          eb.val(slowKind(input.kind) ? (input.slowMs ?? null) : null).as('slow_ms'),
          eb.val(input.kind === 'status' ? cleanParts(input.statusParts) : []).as('status_parts'),
        ])
        .where('org_id', '=', orgId)
        .where('id', '=', projectId),
    )
    .returningAll()
    .executeTakeFirst()
  return row ?? null
}

/** Changes what the owner set. The kind is fixed at creation (a heartbeat keeps its URL). */
export async function updateMonitor(
  db: Db,
  orgId: string,
  monitorId: string,
  input: Omit<MonitorInput, 'kind' | 'heartbeatToken'> & { paused?: boolean },
) {
  const current = await getMonitor(db, orgId, monitorId)
  if (!current) return null
  const sourceId =
    input.sourceId === undefined
      ? undefined
      : await sourceOf(db, orgId, current.project_id, input.sourceId)
  return db
    .updateTable('monitor')
    .set({
      name: input.name.trim(),
      url: current.kind === 'heartbeat' ? null : input.url,
      interval_seconds: input.intervalSeconds,
      grace_seconds: input.graceSeconds,
      ...(input.schedule === undefined
        ? {}
        : { schedule: current.kind === 'heartbeat' ? input.schedule : null }),
      ...(input.timeoutSeconds === undefined ? {} : { timeout_seconds: input.timeoutSeconds }),
      ...(input.payload === undefined
        ? {}
        : { payload: portKind(current.kind) ? input.payload : null }),
      ...(input.keyword === undefined
        ? {}
        : { keyword: readsAnswer(current.kind) ? input.keyword : null }),
      ...(input.keywordAbsent === undefined
        ? {}
        : {
            keyword_absent: slowKind(current.kind) && input.keywordAbsent,
          }),
      ...(input.statusParts === undefined
        ? {}
        : { status_parts: current.kind === 'status' ? cleanParts(input.statusParts) : [] }),
      ...(input.paused === undefined ? {} : { paused: input.paused }),
      ...(input.runbook === undefined ? {} : { runbook: input.runbook }),
      ...(input.slowMs === undefined
        ? {}
        : { slow_ms: slowKind(current.kind) ? input.slowMs : null }),
      ...(sourceId === undefined ? {} : { source_id: sourceId }),
      // Another name or record type: its old answer says nothing about the new one.
      ...(current.kind === 'dns' && input.url !== current.url ? { dns_answer: null } : {}),
      updated_at: new Date(),
    })
    .where('org_id', '=', orgId)
    .where('id', '=', monitorId)
    .returningAll()
    .executeTakeFirst()
}

/** Closes the "same server as Octadash" notice for these monitors. */
export async function dismissSameServer(db: Db, orgId: string, monitorIds: string[]) {
  // Only ids that look like ids: anything else would fail the uuid cast.
  const ids = monitorIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id))
  if (ids.length === 0) return
  await db
    .updateTable('monitor')
    .set({ same_server_dismissed_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .execute()
}

export async function deleteMonitor(db: Db, orgId: string, monitorId: string) {
  const result = await db
    .deleteFrom('monitor')
    .where('org_id', '=', orgId)
    .where('id', '=', monitorId)
    .executeTakeFirst()
  return result.numDeletedRows > 0n
}

/** The heartbeat monitor a ping URL belongs to. The ingest caches the answer. */
export function findHeartbeatMonitor(db: Db, token: string) {
  return db
    .selectFrom('monitor')
    .select(['id'])
    .where('heartbeat_token', '=', token)
    .executeTakeFirst()
}

/** Every monitor that runs, across organizations. Only the worker calls this. */
export function listActiveMonitors(db: Db) {
  return db
    .selectFrom('monitor')
    .leftJoin('organization_settings', 'organization_settings.org_id', 'monitor.org_id')
    .select([
      'monitor.id',
      'monitor.org_id',
      'monitor.project_id',
      'monitor.name',
      'monitor.kind',
      'monitor.url',
      'monitor.interval_seconds',
      'monitor.grace_seconds',
      'monitor.heartbeat_token',
      'monitor.schedule',
      'monitor.timeout_seconds',
      'monitor.payload',
      'monitor.keyword',
      'monitor.keyword_absent',
      'monitor.slow_ms',
      'monitor.dns_answer',
      'monitor.status_parts',
      'monitor.status',
      'monitor.status_since',
      'monitor.updated_at',
      'organization_settings.time_zone',
    ])
    .where('monitor.paused', '=', false)
    .execute()
}

export type ActiveMonitor = Awaited<ReturnType<typeof listActiveMonitors>>[number]

/**
 * Records a state change. Returns false when another change already won (the
 * monitor was edited, deleted or flipped meanwhile), so one outage opens once.
 */
export async function setMonitorStatus(
  db: Db,
  monitorId: string,
  from: MonitorStatus,
  to: MonitorStatus,
  at: Date,
) {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('monitor')
      .set({ status: to, status_since: at })
      .where('id', '=', monitorId)
      .where('status', '=', from)
      .returning(['org_id', 'project_id'])
      .executeTakeFirst()
    if (!row) return false
    // The outage log behind service levels: one open stretch while down.
    if (from === 'down' && to !== 'down') {
      await trx
        .updateTable('monitor_outage')
        .set({ ended_at: at })
        .where('monitor_id', '=', monitorId)
        .where('ended_at', 'is', null)
        .execute()
    } else if (to === 'down' && from !== 'down') {
      await trx
        .insertInto('monitor_outage')
        .values({
          id: uuidv7(),
          org_id: row.org_id,
          project_id: row.project_id,
          monitor_id: monitorId,
          started_at: at,
        })
        .onConflict((oc) => oc.column('monitor_id').where('ended_at', 'is', null).doNothing())
        .execute()
    }
    return true
  })
}

/**
 * Keeps the answer a DNS monitor saw twice in a row, the one later answers are
 * compared with. Null forgets it (the next answer becomes the new reference).
 */
export async function setDnsAnswer(db: Db, monitorId: string, records: string[] | null) {
  await db
    .updateTable('monitor')
    .set({ dns_answer: records })
    .where('id', '=', monitorId)
    .where('kind', '=', 'dns')
    .execute()
}

/** Only pages and /health answers have a response time worth a line. */
export function slowKind(kind: string): boolean {
  return kind === 'site' || kind === 'health'
}

/** A slow line in milliseconds: 100 ms to 60 s. */
export function isSlowMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 60_000
}
