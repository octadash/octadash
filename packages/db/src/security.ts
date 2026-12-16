import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import { type IncidentKind, openIncident, resolveIncident } from './alerts'
import type { Db } from './client'
import type { FindingSeverity, FindingState } from './schema'

export type { FindingSeverity, FindingState } from './schema'

/**
 * Where findings live: Security's and SEO's have the same shape and life, in
 * tables of their own so each area lists, alerts and sets aside its own.
 */
export type FindingArea = 'security' | 'seo'
// Both tables have the same columns; the cast keeps Kysely's types on one of them.
const findingTable = (area: FindingArea) =>
  (area === 'seo' ? 'seo_finding' : 'security_finding') as 'security_finding'
const runTable = (area: FindingArea) =>
  (area === 'seo' ? 'seo_run' : 'security_run') as 'security_run'

/** What one run of a check saw on one asset. */
export interface FindingSeen {
  check: string
  asset: string
  severity: FindingSeverity
  monitorId: string | null
  detail?: Record<string, unknown>
}

/**
 * Keeps a product's findings in step with one run of its checks (the worker,
 * once a day). `found` is what the run saw; `ran` is every check and asset the
 * run could judge, found or not: one that ran and found nothing is resolved,
 * one that could not run (a timeout, a DNS failure) keeps its state. Findings
 * on assets the product no longer watches (`assets`) are removed. Accepted
 * findings keep their state. Returns the findings that opened or came back.
 */
export async function recordFindings(
  db: Db,
  run: {
    orgId: string
    projectId: string
    at: Date
    assets: string[]
    ran: { check: string; asset: string }[]
    found: FindingSeen[]
  },
  area: FindingArea = 'security',
): Promise<{ check: string; asset: string; state: FindingState }[]> {
  const table = findingTable(area)
  const changed: { check: string; asset: string; state: FindingState }[] = []
  await db.transaction().execute(async (tx) => {
    if (run.assets.length === 0) {
      await tx.deleteFrom(table).where('project_id', '=', run.projectId).execute()
    } else {
      await tx
        .deleteFrom(table)
        .where('project_id', '=', run.projectId)
        .where('asset', 'not in', run.assets)
        .execute()
    }
    const before = new Map(
      (
        await tx
          .selectFrom(table)
          .select(['check', 'asset', 'state'])
          .where('project_id', '=', run.projectId)
          .execute()
      ).map((row) => [`${row.check}\n${row.asset}`, row.state]),
    )
    for (const f of run.found) {
      const was = before.get(`${f.check}\n${f.asset}`)
      if (was === undefined) changed.push({ check: f.check, asset: f.asset, state: 'open' })
      else if (was === 'resolved')
        changed.push({ check: f.check, asset: f.asset, state: 'reopened' })
      const detail = JSON.stringify(f.detail ?? {})
      await tx
        .insertInto(table)
        .values({
          id: uuidv7(),
          org_id: run.orgId,
          project_id: run.projectId,
          monitor_id: f.monitorId,
          check: f.check,
          asset: f.asset,
          severity: f.severity,
          detail,
          first_seen_at: run.at,
          last_seen_at: run.at,
        })
        .onConflict((oc) =>
          oc.columns(['project_id', 'check', 'asset']).doUpdateSet({
            monitor_id: f.monitorId,
            severity: f.severity,
            detail,
            last_seen_at: run.at,
            state: sql<FindingState>`case when ${sql.ref(`${table}.state`)} = 'resolved' then 'reopened' else ${sql.ref(`${table}.state`)} end`,
            resolved_at: null,
            updated_at: run.at,
          }),
        )
        .execute()
    }
    const seen = new Set(run.found.map((f) => `${f.check}\n${f.asset}`))
    const gone = run.ran.filter((r) => !seen.has(`${r.check}\n${r.asset}`))
    // One update per check: a product can have a thousand subdomains judged.
    const goneByCheck = new Map<string, string[]>()
    for (const r of gone) goneByCheck.set(r.check, [...(goneByCheck.get(r.check) ?? []), r.asset])
    for (const [check, assets] of goneByCheck) {
      await tx
        .updateTable(table)
        .set({ state: 'resolved', resolved_at: run.at, updated_at: run.at })
        .where('project_id', '=', run.projectId)
        .where('check', '=', check)
        .where('asset', 'in', assets)
        .where('state', 'in', ['open', 'reopened'])
        .execute()
    }
  })
  return changed
}

export interface Finding {
  id: string
  projectId: string
  monitorId: string | null
  check: string
  asset: string
  severity: FindingSeverity
  state: FindingState
  detail: Record<string, unknown>
  acceptedReason: string | null
  acceptedBy: string | null
  firstSeenAt: Date
  lastSeenAt: Date
  resolvedAt: Date | null
}

const SEVERITY_ORDER = sql`case severity when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`

/**
 * The findings of some products (null: every product of the organization),
 * the most severe first. Without `states`, the ones still to act on: open,
 * reopened and accepted.
 */
export async function listFindings(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
  states: FindingState[] = ['open', 'reopened', 'accepted'],
  area: FindingArea = 'security',
): Promise<Finding[]> {
  if (projectIds?.length === 0 || states.length === 0) return []
  let query = db
    .selectFrom(findingTable(area))
    .selectAll()
    .where('org_id', '=', orgId)
    .where('state', 'in', states)
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  const rows = await query.orderBy(SEVERITY_ORDER).orderBy('check').orderBy('asset').execute()
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    monitorId: row.monitor_id,
    check: row.check,
    asset: row.asset,
    severity: row.severity,
    state: row.state,
    detail: row.detail,
    acceptedReason: row.accepted_reason,
    acceptedBy: row.accepted_by,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    resolvedAt: row.resolved_at,
  }))
}

/**
 * Accepts a finding's risk, with the reason, or takes the acceptance back
 * (`accepted` false: open again, the next run resolves it if it is gone).
 * False when the finding is not the organization's.
 */
export async function setFindingAccepted(
  db: Db,
  orgId: string,
  findingId: string,
  change: { accepted: boolean; reason?: string | null; userId?: string | null },
  area: FindingArea = 'security',
): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(findingId)) return false
  const reason = change.reason?.trim() || null
  if (change.accepted && !reason) throw new Error('Say why the risk is accepted.')
  if (reason && reason.length > 1000) throw new Error('A reason has at most 1000 characters.')
  const at = new Date()
  const result = await db
    .updateTable(findingTable(area))
    .set(
      change.accepted
        ? {
            state: 'accepted',
            accepted_reason: reason,
            accepted_by: change.userId ?? null,
            updated_at: at,
          }
        : { state: 'open', accepted_reason: null, accepted_by: null, updated_at: at },
    )
    .where('org_id', '=', orgId)
    .where('id', '=', findingId)
    .where('state', change.accepted ? '!=' : '=', change.accepted ? 'resolved' : 'accepted')
    .returning('project_id')
    .executeTakeFirst()
  if (!result) return false
  // An accepted risk no longer keeps its incident open.
  if (change.accepted && area === 'seo')
    await syncSeoIncident(db, { orgId, projectId: result.project_id, at, fresh: [] })
  else if (change.accepted)
    await syncSecurityIncidents(db, { orgId, projectId: result.project_id, at, fresh: [] })
  return true
}

/** The checks run once a day: a product is due 23 hours after its last run. */
const RUN_EVERY_MS = 23 * 60 * 60_000

/**
 * Products due for their security checks, the never checked first, at most
 * `limit`: only products with a site or API monitor running.
 */
export async function productsDueForSecurity(
  db: Db,
  at: Date,
  limit: number,
  area: FindingArea = 'security',
) {
  // SEO reads pages only; Security also reads APIs.
  const kinds: ('site' | 'health')[] = area === 'seo' ? ['site'] : ['site', 'health']
  return db
    .selectFrom('project')
    .leftJoin(
      `${runTable(area)} as security_run` as 'security_run',
      'security_run.project_id',
      'project.id',
    )
    .select(['project.id', 'project.org_id'])
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('monitor')
          .select('monitor.id')
          .whereRef('monitor.project_id', '=', 'project.id')
          .where('monitor.paused', '=', false)
          .where('monitor.kind', 'in', kinds),
      ),
    )
    .where((eb) =>
      eb.or([
        eb('security_run.checked_at', 'is', null),
        eb('security_run.checked_at', '<', new Date(at.getTime() - RUN_EVERY_MS)),
      ]),
    )
    .orderBy(sql`security_run.checked_at nulls first`)
    .limit(limit)
    .execute()
}

/** Notes that a product's checks ran. */
export async function markSecurityRun(
  db: Db,
  projectId: string,
  at: Date,
  area: FindingArea = 'security',
) {
  await db
    .insertInto(runTable(area))
    .values({ project_id: projectId, checked_at: at })
    .onConflict((oc) => oc.column('project_id').doUpdateSet({ checked_at: at }))
    .execute()
}

/** When each product's checks last ran, for the screen ("checked 3 hours ago"). */
export async function lastSecurityRuns(
  db: Db,
  projectIds: string[],
  area: FindingArea = 'security',
) {
  if (projectIds.length === 0) return new Map<string, Date>()
  const rows = await db
    .selectFrom(runTable(area))
    .select(['project_id', 'checked_at'])
    .where('project_id', 'in', projectIds)
    .execute()
  return new Map(rows.map((row) => [row.project_id, row.checked_at]))
}

/** How many site and API monitors of these products (null: every one) the checks read. */
export async function countSecurityMonitors(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
  area: FindingArea = 'security',
): Promise<number> {
  if (projectIds?.length === 0) return 0
  let query = db
    .selectFrom('monitor')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('org_id', '=', orgId)
    .where('paused', '=', false)
    .where('kind', 'in', area === 'seo' ? ['site'] : ['site', 'health'])
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  const row = await query.executeTakeFirst()
  return Number(row?.n ?? 0)
}

/** The rule, and incident kind, of each severity. */
export const SEVERITY_KIND = {
  critical: 'security_critical',
  high: 'security_high',
  medium: 'security_medium',
  low: 'security_low',
} as const satisfies Record<FindingSeverity, IncidentKind>

/** Checks with a rule of their own, left out of the rules per severity. */
const OWN_RULE = new Set(['domain_expiry'])

/** The dedupe key of a product's new findings of one severity. */
export const securityKey = (projectId: string, severity: FindingSeverity) =>
  `security:${projectId}:${severity}`

/** A finding named on its incident. */
export interface IncidentFinding {
  check: string
  asset: string
}

/**
 * Keeps a product's security incidents in step with its findings after a
 * run: for each severity, one incident that opens when findings of that
 * severity appear or come back (`fresh`), names every one that did while it
 * is open, and ends once none of them is still open (fixed or accepted). A
 * finding that moved to another severity leaves this one. The rule decides
 * whether it is an emergency, a signal or nothing. Returns true when an
 * incident opened, changed or ended.
 */
export async function syncSecurityIncidents(
  db: Db,
  input: { orgId: string; projectId: string; at: Date; fresh: IncidentFinding[] },
): Promise<boolean> {
  const active = await db
    .selectFrom('security_finding')
    .select(['check', 'asset', 'severity'])
    .where('project_id', '=', input.projectId)
    .where('state', 'in', ['open', 'reopened'])
    .execute()
  const severityOf = new Map(active.map((f) => [`${f.check}\n${f.asset}`, f.severity]))
  const open = await db
    .selectFrom('incident')
    .select(['id', 'kind', 'dedupe_key', 'data'])
    .where('project_id', '=', input.projectId)
    .where('kind', 'in', Object.values(SEVERITY_KIND))
    .where('resolved_at', 'is', null)
    .execute()
  let changed = false
  for (const severity of Object.keys(SEVERITY_KIND) as FindingSeverity[]) {
    const kind = SEVERITY_KIND[severity]
    const key = securityKey(input.projectId, severity)
    const still = (f: IncidentFinding) => severityOf.get(`${f.check}\n${f.asset}`) === severity
    const fresh = input.fresh.filter((f) => !OWN_RULE.has(f.check) && still(f))
    const current = open.find((row) => row.dedupe_key === key)
    if (!current) {
      if (fresh.length === 0) continue
      const opened = await openIncident(db, {
        orgId: input.orgId,
        projectId: input.projectId,
        kind,
        dedupeKey: key,
        data: incidentData(severity, fresh),
        at: input.at,
      })
      if (opened) changed = true
      continue
    }
    const named = ((current.data as { findings?: IncidentFinding[] }).findings ?? []).filter(still)
    const seen = new Set(named.map((f) => `${f.check}\n${f.asset}`))
    const findings = [...named, ...fresh.filter((f) => !seen.has(`${f.check}\n${f.asset}`))]
    if (findings.length === 0) {
      if (await resolveIncident(db, key, input.at)) changed = true
      continue
    }
    const before = (current.data as { findings?: IncidentFinding[] }).findings ?? []
    if (JSON.stringify(before) !== JSON.stringify(findings)) {
      await db
        .updateTable('incident')
        .set({ data: JSON.stringify(incidentData(severity, findings)) })
        .where('id', '=', current.id)
        .execute()
      changed = true
    }
  }
  return changed
}

function incidentData(severity: FindingSeverity, findings: IncidentFinding[]) {
  return {
    severity,
    count: findings.length,
    checks: [...new Set(findings.map((f) => f.check))],
    findings: findings.map((f) => ({ check: f.check, asset: f.asset })),
  }
}

export interface SevereFinding {
  id: string
  orgId: string
  projectId: string
  check: string
  asset: string
  severity: FindingSeverity
  firstSeenAt: Date
  /** When the product's oldest site or health monitor was made: its checks ran since. */
  checkedSince: Date | null
}

/**
 * Critical and high findings still open that were first seen since a moment,
 * every organization: what "Deploy and a new security finding" looks at.
 */
export async function newSevereFindings(db: Db, since: Date): Promise<SevereFinding[]> {
  const rows = await db
    .selectFrom('security_finding as f')
    .select([
      'f.id',
      'f.org_id',
      'f.project_id',
      'f.check',
      'f.asset',
      'f.severity',
      'f.first_seen_at',
      (eb) =>
        eb
          .selectFrom('monitor as m')
          .select((m) => m.fn.min('m.created_at').as('at'))
          .whereRef('m.project_id', '=', 'f.project_id')
          .where('m.kind', 'in', ['site', 'health'])
          .as('checked_since'),
    ])
    .where('f.severity', 'in', ['critical', 'high'])
    .where('f.state', 'in', ['open', 'reopened'])
    .where('f.first_seen_at', '>=', since)
    .orderBy('f.first_seen_at')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    projectId: r.project_id,
    check: r.check,
    asset: r.asset,
    severity: r.severity,
    firstSeenAt: r.first_seen_at,
    checkedSince: r.checked_since ? new Date(r.checked_since as unknown as string) : null,
  }))
}

/** How many of these findings are still open (not fixed, not accepted). */
export async function countOpenFindings(db: Db, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  const row = await db
    .selectFrom('security_finding')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('id', 'in', ids)
    .where('state', 'in', ['open', 'reopened'])
    .executeTakeFirst()
  return Number(row?.n ?? 0)
}

/** The dedupe key of a product's site that search engines are told to stay out of. */
export const seoKey = (projectId: string) => `seo:${projectId}:blocked`

/**
 * Keeps a product's `seo_blocked` incident in step with its critical SEO
 * findings (robots.txt shuts everything, the home page says noindex, robots.txt
 * fails): it opens when one appears or comes back, names each while open, and
 * ends once none is still open (fixed or set aside). Returns true when it
 * opened, changed or ended.
 */
export async function syncSeoIncident(
  db: Db,
  input: { orgId: string; projectId: string; at: Date; fresh: IncidentFinding[] },
): Promise<boolean> {
  const active = await db
    .selectFrom('seo_finding')
    .select(['check', 'asset'])
    .where('project_id', '=', input.projectId)
    .where('severity', '=', 'critical')
    .where('state', 'in', ['open', 'reopened'])
    .execute()
  const still = new Set(active.map((f) => `${f.check}\n${f.asset}`))
  const key = seoKey(input.projectId)
  const current = await db
    .selectFrom('incident')
    .select(['id', 'data'])
    .where('dedupe_key', '=', key)
    .where('resolved_at', 'is', null)
    .executeTakeFirst()
  const fresh = input.fresh.filter((f) => still.has(`${f.check}\n${f.asset}`))
  const data = (findings: IncidentFinding[]) => ({
    count: findings.length,
    checks: [...new Set(findings.map((f) => f.check))],
    findings: findings.map((f) => ({ check: f.check, asset: f.asset })),
  })
  if (!current) {
    if (fresh.length === 0) return false
    return !!(await openIncident(db, {
      orgId: input.orgId,
      projectId: input.projectId,
      kind: 'seo_blocked',
      dedupeKey: key,
      data: data(fresh),
      at: input.at,
    }))
  }
  const before = (current.data as { findings?: IncidentFinding[] }).findings ?? []
  const named = before.filter((f) => still.has(`${f.check}\n${f.asset}`))
  const seen = new Set(named.map((f) => `${f.check}\n${f.asset}`))
  const findings = [...named, ...fresh.filter((f) => !seen.has(`${f.check}\n${f.asset}`))]
  if (findings.length === 0) return !!(await resolveIncident(db, key, input.at))
  if (JSON.stringify(before) === JSON.stringify(findings)) return false
  await db
    .updateTable('incident')
    .set({ data: JSON.stringify(data(findings)) })
    .where('id', '=', current.id)
    .execute()
  return true
}
