import type { DeployRow, DeploySource } from './deploys'
import { deployAt, isProductionEnvironment } from './deploys'

/**
 * How a product ships: how often it deploys, how often a deploy fails, how long
 * a failure lasts until a deploy that works, rollbacks, and deploys followed
 * by an emergency. Read from the deploys every source sends (GitHub, Vercel,
 * Coolify, the API, sentry-cli), production only.
 */

/** An emergency right after a deploy counts within this time. */
export const DEPLOY_EMERGENCY_MS = 2 * 3_600_000

/** History read before the period, so a rollback to an older version is seen. */
export const DEPLOY_HISTORY_MS = 90 * 86_400_000

export interface DeployHealthIncident {
  id: string
  projectId: string | null
  kind: string
  level: string
  startedAt: Date
}

export interface DeployHealthStats {
  /** Production deploys that ended (finished or failed) in the period. */
  deploys: number
  /** Of those, how many finished. */
  finished: number
  failed: number
  /** Deploys per 7 days over the period. */
  perWeek: number
  /** Failed over ended; null without deploys. */
  failureRate: number | null
  /**
   * Middle time from a failed deploy to the next deploy of the same target
   * that finished; null when no failure was followed by one yet.
   */
  recoveryMs: number | null
  /** Failures still waiting for a deploy that works. */
  unrecovered: number
  rollbacks: number
  /** Finished deploys followed by an emergency of the product within 2 hours. */
  followedByEmergency: number
  lastAt: Date | null
}

export interface DeployHealthTarget extends DeployHealthStats {
  source: DeploySource
  /** The repository, Vercel project or Coolify app. */
  name: string
}

export interface DeployHealthProduct extends DeployHealthStats {
  projectId: string
  targets: DeployHealthTarget[]
  /** The deploys followed by an emergency, newest first (at most 10). */
  emergencies: {
    deployId: string
    name: string
    at: Date
    incidentId: string
    kind: string
    afterMs: number
  }[]
}

interface Judged {
  deploy: DeployRow
  at: Date
  rollback: boolean
  recoveryMs: number | null
  recovered: boolean
  emergency: { id: string; kind: string; afterMs: number } | null
}

const targetKey = (d: DeployRow) => `${d.source}\u0000${d.name}`
const ended = (d: DeployRow) => d.status === 'finished' || d.status === 'failed'

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
}

/** What a deploy put live, to tell when an older one comes back: the commit, else the version. */
const shipped = (d: DeployRow) => d.commit || d.version

/**
 * Judges each production deploy of one target, oldest first. A rollback is a
 * deploy the platform marked as one (Coolify), or one that put live again
 * what an earlier finished deploy had, other than the one just before it.
 */
function judgeTarget(list: DeployRow[], emergencies: DeployHealthIncident[]): Judged[] {
  const sorted = [...list].sort((a, b) => deployAt(a).getTime() - deployAt(b).getTime())
  const out: Judged[] = []
  const live: string[] = []
  for (const [i, deploy] of sorted.entries()) {
    const at = deployAt(deploy)
    let rollback = false
    let recoveryMs: number | null = null
    let recovered = false
    let emergency: Judged['emergency'] = null
    if (deploy.status === 'finished') {
      const what = shipped(deploy)
      rollback =
        deploy.rollback ||
        (what !== '' && live.slice(0, -1).includes(what) && live[live.length - 1] !== what)
      if (what !== '') live.push(what)
      const next = emergencies.find(
        (e) =>
          e.startedAt.getTime() > at.getTime() &&
          e.startedAt.getTime() <= at.getTime() + DEPLOY_EMERGENCY_MS,
      )
      // A later deploy before the emergency is the closer suspect: it takes it.
      const later =
        next &&
        sorted.slice(i + 1).some((d) => d.status === 'finished' && deployAt(d) < next.startedAt)
      if (next && !later) {
        emergency = {
          id: next.id,
          kind: next.kind,
          afterMs: next.startedAt.getTime() - at.getTime(),
        }
      }
    } else if (deploy.status === 'failed') {
      const fix = sorted.slice(i + 1).find((d) => d.status === 'finished')
      if (fix) {
        recovered = true
        recoveryMs = deployAt(fix).getTime() - at.getTime()
      }
    }
    out.push({ deploy, at, rollback, recoveryMs, recovered, emergency })
  }
  return out
}

function stats(judged: Judged[], from: Date, to: Date): DeployHealthStats {
  const inPeriod = judged.filter((j) => j.at >= from && j.at < to)
  const finished = inPeriod.filter((j) => j.deploy.status === 'finished').length
  const failedRows = inPeriod.filter((j) => j.deploy.status === 'failed')
  const deploys = inPeriod.length
  const weeks = Math.max((to.getTime() - from.getTime()) / (7 * 86_400_000), 1 / 7)
  const last = inPeriod.reduce<Date | null>((max, j) => (max && max > j.at ? max : j.at), null)
  return {
    deploys,
    finished,
    failed: failedRows.length,
    perWeek: deploys / weeks,
    failureRate: deploys > 0 ? failedRows.length / deploys : null,
    recoveryMs: median(failedRows.flatMap((j) => (j.recoveryMs === null ? [] : [j.recoveryMs]))),
    unrecovered: failedRows.filter((j) => !j.recovered).length,
    rollbacks: inPeriod.filter((j) => j.rollback).length,
    followedByEmergency: inPeriod.filter((j) => j.emergency).length,
    lastAt: last,
  }
}

/**
 * Deploy health per product and per target. `deploys` may reach back before
 * `from` (see DEPLOY_HISTORY_MS) so rollbacks and recoveries read history;
 * only what went live in the period counts. Previews, staging and the like
 * are left out, and so are deploys still queued or running.
 */
export function deployHealth(
  deploys: DeployRow[],
  incidents: DeployHealthIncident[],
  period: { from: Date; to: Date },
): DeployHealthProduct[] {
  const production = deploys.filter((d) => ended(d) && isProductionEnvironment(d.environment))
  const byProduct = new Map<string, Map<string, DeployRow[]>>()
  for (const d of production) {
    const targets = byProduct.get(d.projectId) ?? new Map<string, DeployRow[]>()
    const list = targets.get(targetKey(d)) ?? []
    list.push(d)
    targets.set(targetKey(d), list)
    byProduct.set(d.projectId, targets)
  }
  const products: DeployHealthProduct[] = []
  for (const [projectId, targets] of byProduct) {
    const emergencies = incidents
      .filter(
        (e) => e.projectId === projectId && e.level === 'emergency' && e.kind !== 'deploy_failed',
      )
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    const all: Judged[] = []
    const rows: DeployHealthTarget[] = []
    for (const list of targets.values()) {
      const judged = judgeTarget(list, emergencies)
      all.push(...judged)
      const first = list[0] as DeployRow
      const s = stats(judged, period.from, period.to)
      if (s.deploys > 0) rows.push({ source: first.source, name: first.name, ...s })
    }
    const total = stats(all, period.from, period.to)
    if (total.deploys === 0) continue
    products.push({
      projectId,
      ...total,
      targets: rows.sort((a, b) => b.deploys - a.deploys || a.name.localeCompare(b.name)),
      emergencies: all
        .filter((j) => j.emergency && j.at >= period.from && j.at < period.to)
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, 10)
        .map((j) => ({
          deployId: j.deploy.id,
          name: j.deploy.name,
          at: j.at,
          incidentId: j.emergency?.id as string,
          kind: j.emergency?.kind as string,
          afterMs: j.emergency?.afterMs as number,
        })),
    })
  }
  return products.sort((a, b) => b.deploys - a.deploys)
}
