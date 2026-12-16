import { uuidv7 } from '@octadash/core'
import { type Interval, type Level, productLevel, serviceLevel } from '@octadash/uptime/sla'
import type { Db } from './client'
import { listMaintenance } from './maintenance'
import type { MonitorKind } from './schema'

/**
 * Service levels: availability over time from `monitor_outage`, against the
 * targets (SLO) set on monitors and products. A monitor without its own
 * target answers to its product's.
 */

/** Targets are percentages strictly between these, with at most 3 decimals. */
export const SLO_MIN = 0
export const SLO_MAX = 100

export function isSloTarget(value: number) {
  return (
    Number.isFinite(value) &&
    value > SLO_MIN &&
    value < SLO_MAX &&
    Math.round(value * 1000) === value * 1000
  )
}

export interface MonitorLevel {
  id: string
  name: string
  kind: MonitorKind
  paused: boolean
  /** Its own target, or null. */
  ownTarget: number | null
  /** The target it answers to: its own, else the product's. */
  target: number | null
  level: Level
  /** Below target: null when there is no target or nothing counted. */
  met: boolean | null
}

export interface ProductLevel {
  id: string
  name: string
  slug: string
  target: number | null
  level: Level
  met: boolean | null
  monitors: MonitorLevel[]
}

const met = (target: number | null, level: Level) =>
  target === null || level.availability === null ? null : level.availability >= target

/** Service levels of the products in `projectIds` (every one when null) in `[from, to)`. */
export async function serviceLevels(
  db: Db,
  orgId: string,
  options: { from: Date; to: Date; projectIds: string[] | null; now?: Date },
): Promise<ProductLevel[]> {
  if (options.projectIds?.length === 0) return []
  const now = (options.now ?? new Date()).getTime()
  const from = options.from.getTime()
  const to = options.to.getTime()
  const ids = options.projectIds
  const [projects, monitors, outages, windows] = await Promise.all([
    db
      .selectFrom('project')
      .select(['id', 'name', 'slug', 'slo_target'])
      .where('org_id', '=', orgId)
      .$if(ids !== null, (q) => q.where('id', 'in', ids as string[]))
      .orderBy('name')
      .execute(),
    db
      .selectFrom('monitor')
      .select(['id', 'project_id', 'name', 'kind', 'paused', 'slo_target', 'created_at'])
      .where('org_id', '=', orgId)
      .$if(ids !== null, (q) => q.where('project_id', 'in', ids as string[]))
      .orderBy('name')
      .execute(),
    db
      .selectFrom('monitor_outage')
      .select(['monitor_id', 'started_at', 'ended_at'])
      .where('org_id', '=', orgId)
      .where('started_at', '<', options.to)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>', options.from)]))
      .$if(ids !== null, (q) => q.where('project_id', 'in', ids as string[]))
      .execute(),
    listMaintenance(db, orgId, { since: options.from, ...(ids ? { projectIds: ids } : {}) }),
  ])
  const outagesOf = new Map<string, { start: number; end: number | null }[]>()
  for (const o of outages) {
    const list = outagesOf.get(o.monitor_id) ?? []
    list.push({ start: o.started_at.getTime(), end: o.ended_at?.getTime() ?? null })
    outagesOf.set(o.monitor_id, list)
  }
  const inPeriod = windows.filter((w) => w.startsAt.getTime() < to)
  const span = (w: (typeof windows)[number]): Interval => ({
    start: w.startsAt.getTime(),
    end: w.endsAt.getTime(),
  })
  const wholeProduct = (projectId: string) =>
    inPeriod
      .filter((w) => w.targets.some((t) => t.projectId === projectId && t.monitorId === null))
      .map(span)
  const ownWindows = (projectId: string, monitorId: string) =>
    inPeriod
      .filter((w) => w.targets.some((t) => t.projectId === projectId && t.monitorId === monitorId))
      .map(span)

  return projects.map((p) => {
    const own = monitors.filter((m) => m.project_id === p.id)
    const productWindows = wholeProduct(p.id)
    const inputs = own.map((m) => ({
      since: m.created_at.getTime(),
      outages: outagesOf.get(m.id) ?? [],
      excluded: ownWindows(p.id, m.id),
    }))
    const lines = own.map((m, i): MonitorLevel => {
      const input = inputs[i] as (typeof inputs)[number]
      const level = serviceLevel({
        from,
        to,
        now,
        since: input.since,
        outages: input.outages,
        excluded: [...input.excluded, ...productWindows],
      })
      const target = m.slo_target ?? p.slo_target
      return {
        id: m.id,
        name: m.name,
        kind: m.kind,
        paused: m.paused,
        ownTarget: m.slo_target,
        target,
        level,
        met: met(target, level),
      }
    })
    const level = productLevel({ from, to, now, monitors: inputs, excluded: productWindows })
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      target: p.slo_target,
      level,
      met: met(p.slo_target, level),
      monitors: lines,
    }
  })
}

/** Sets or clears (null) the target of a product. False when it is not the organization's. */
export async function setProductSlo(
  db: Db,
  orgId: string,
  projectId: string,
  target: number | null,
) {
  const row = await db
    .updateTable('project')
    .set({ slo_target: target, updated_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', projectId)
    .executeTakeFirst()
  return row.numUpdatedRows > 0n
}

/** Sets or clears (null) the target of a monitor. False when it is not the organization's. */
export async function setMonitorSlo(
  db: Db,
  orgId: string,
  monitorId: string,
  target: number | null,
) {
  const row = await db
    .updateTable('monitor')
    .set({ slo_target: target })
    .where('org_id', '=', orgId)
    .where('id', '=', monitorId)
    .executeTakeFirst()
  return row.numUpdatedRows > 0n
}

/**
 * Keeps the outage log true to the monitors: a paused monitor is not down
 * (its open outage ends), and a down monitor that is watched again has one.
 */
export async function syncOutages(db: Db, at: Date) {
  await db
    .updateTable('monitor_outage')
    .set({ ended_at: at })
    .from('monitor')
    .whereRef('monitor.id', '=', 'monitor_outage.monitor_id')
    .where('monitor_outage.ended_at', 'is', null)
    .where((eb) => eb.or([eb('monitor.paused', '=', true), eb('monitor.status', '<>', 'down')]))
    .execute()
  const missing = await db
    .selectFrom('monitor')
    .select(['id', 'org_id', 'project_id'])
    .where('status', '=', 'down')
    .where('paused', '=', false)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('monitor_outage')
            .select('monitor_outage.id')
            .whereRef('monitor_outage.monitor_id', '=', 'monitor.id')
            .where('monitor_outage.ended_at', 'is', null),
        ),
      ),
    )
    .execute()
  if (missing.length === 0) return
  await db
    .insertInto('monitor_outage')
    .values(
      missing.map((m) => ({
        id: uuidv7(),
        org_id: m.org_id,
        project_id: m.project_id,
        monitor_id: m.id,
        started_at: at,
      })),
    )
    .onConflict((oc) => oc.column('monitor_id').where('ended_at', 'is', null).doNothing())
    .execute()
}
