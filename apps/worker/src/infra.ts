import { decryptSecret, type Logger } from '@octadash/core'
import {
  addInfraEvents,
  type ConnectionRow,
  type Db,
  type InfraEventInput,
  type InfraResourceInput,
  type InfraResourceRow,
  knownDeploys,
  listAllConnections,
  listConnectionResources,
  listOpenIncidentKeys,
  markConnection,
  markInfraGone,
  openIncident,
  resolveIncident,
  restartsSince,
  ruleFor,
  saveInfraResources,
} from '@octadash/db'
import {
  type InfraConfig,
  type InfraDeploy,
  type InfraPlatform,
  type InfraResource,
  infraPlatform,
} from '@octadash/integrations'
import type { LiveTopic } from '@octadash/queue'
import type { PgBoss } from 'pg-boss'
import { ALERT_QUEUES } from './alerts'

export const INFRA_QUEUES = {
  /** Every minute: reads each platform's containers and deploys. */
  sync: 'infra-sync',
} as const

/** Deploys read per app on the first read, for the history. */
const IMPORT_DEPLOYS = 10
/** Every this long, each app's last deploys are read again: deploys shorter than a minute never show as running. */
const SWEEP_MS = 30 * 60_000
const SWEEP_DEPLOYS = 3
/** A connection that reads fine is marked read at most this often. */
const MARK_MS = 5 * 60_000
/** Restarts are counted over this window. */
const RESTART_WINDOW_MS = 15 * 60_000

export interface InfraDeps {
  db: Db
  secret: string
  log: Logger
  boss?: Pick<PgBoss, 'send'>
  live?: { publish(orgId: string | null, topic: LiveTopic): Promise<void> }
  fetch?: typeof fetch
  now?: () => Date
  platform?: (id: string) => InfraPlatform | undefined
}

/** Down: stopped, some of its containers stopped, or running with its health check failing. */
export function isDown(r: Pick<InfraResource, 'state' | 'health'>): boolean {
  return (
    r.state === 'stopped' ||
    r.state === 'degraded' ||
    (r.state === 'running' && r.health === 'unhealthy')
  )
}

/** Up: running, and its health check (if any) passing. */
export function isUp(r: Pick<InfraResource, 'state' | 'health'>): boolean {
  return r.state === 'running' && r.health !== 'unhealthy'
}

export interface InfraChanges {
  resources: InfraResourceInput[]
  events: InfraEventInput[]
  /** Platform ids no longer listed. */
  gone: string[]
  /** Resources that went from up to down while no deploy ran on them. */
  wentDown: InfraResource[]
  /** Resources that restarted since the last read, with how many times. */
  restarted: { resource: InfraResource; count: number }[]
  /** Resources whose deploy ended since the last read: their deploys are read now. */
  deployEnded: string[]
}

/**
 * What changed between the last read and this one. Pure: the worker saves
 * and acts on it. The first read of a connection (`first`) records the state
 * as it is, without "added" events or emergencies.
 */
export function infraChanges(
  known: InfraResourceRow[],
  resources: InfraResource[],
  running: InfraDeploy[],
  at: Date,
  first: boolean,
): InfraChanges {
  const before = new Map(known.map((k) => [k.id, k]))
  const deployingOf = new Map(running.map((d) => [d.resourceId, d.id]))
  const out: InfraChanges = {
    resources: [],
    events: [],
    gone: [],
    wentDown: [],
    restarted: [],
    deployEnded: [],
  }
  const seen = new Set<string>()
  for (const r of resources) {
    seen.add(r.id)
    const prev = before.get(r.id)
    const deploying = deployingOf.get(r.id) ?? null
    const projectId = prev?.projectId ?? null
    const changed = !prev || prev.state !== r.state || prev.health !== r.health
    const input: InfraResourceInput = {
      id: r.id,
      kind: r.kind,
      name: r.name,
      group: r.group,
      status: r.status,
      state: r.state,
      health: r.health,
      stateSince: prev && !changed && !prev.goneAt ? prev.stateSince : at,
      restarts: r.restarts,
      lastRestartAt: r.lastRestartAt,
      lastRestartReason: r.lastRestartReason,
      gaveUp: r.gaveUp,
      url: r.url,
      link: r.link,
      deploying,
      seenAt: at,
    }
    // Unchanged rows are not written again: a read every minute touches only what moved.
    if (!prev || prev.goneAt || differs(prev, input)) out.resources.push(input)
    if (!prev) {
      if (!first)
        out.events.push({
          resourceId: r.id,
          projectId,
          kind: 'added',
          at,
          data: { name: r.name, kind: r.kind, status: r.status },
        })
      continue
    }
    if (prev.status !== r.status || prev.goneAt) {
      out.events.push({
        resourceId: r.id,
        projectId,
        kind: 'state',
        at,
        data: {
          from: prev.goneAt ? '' : prev.status,
          to: r.status,
          state: r.state,
          health: r.health,
          ...(deploying ? { deploy: deploying } : {}),
        },
      })
    }
    // The platform resets its count on a deploy: only a count that grew is a restart.
    if (r.restarts > prev.restarts) {
      const count = r.restarts - prev.restarts
      out.events.push({
        resourceId: r.id,
        projectId,
        kind: 'restart',
        at: r.lastRestartAt && r.lastRestartAt <= at ? r.lastRestartAt : at,
        data: { count, total: r.restarts, reason: r.lastRestartReason },
      })
      out.restarted.push({ resource: r, count })
    }
    if (
      isUp({
        state: prev.state as InfraResource['state'],
        health: prev.health as InfraResource['health'],
      }) &&
      isDown(r) &&
      !deploying &&
      !prev.deploying &&
      !prev.goneAt
    )
      out.wentDown.push(r)
    if (prev.deploying && prev.deploying !== deploying) out.deployEnded.push(r.id)
  }
  for (const k of known) {
    if (seen.has(k.id) || k.goneAt) continue
    out.gone.push(k.id)
    out.events.push({
      resourceId: k.id,
      projectId: k.projectId,
      kind: 'removed',
      at,
      data: { name: k.name },
    })
  }
  return out
}

const time = (d: Date | null) => d?.getTime() ?? null

function differs(prev: InfraResourceRow, next: InfraResourceInput): boolean {
  return (
    prev.kind !== next.kind ||
    prev.name !== next.name ||
    prev.group !== next.group ||
    prev.status !== next.status ||
    prev.state !== next.state ||
    prev.health !== next.health ||
    prev.restarts !== next.restarts ||
    time(prev.lastRestartAt) !== time(next.lastRestartAt) ||
    prev.lastRestartReason !== next.lastRestartReason ||
    prev.gaveUp !== next.gaveUp ||
    prev.url !== next.url ||
    prev.link !== next.link ||
    prev.deploying !== next.deploying
  )
}

const downKey = (connectionId: string, resourceId: string) =>
  `infra:${connectionId}:${resourceId}:down`
const restartKey = (connectionId: string, resourceId: string) =>
  `infra:${connectionId}:${resourceId}:restart`
const deployKey = (connectionId: string, resourceId: string) =>
  `infra:${connectionId}:${resourceId}:deploy`

/** The platform address and token a connection keeps, decrypted. */
export function infraConfig(row: { secrets: string }, secret: string): InfraConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  return {
    url: stored.url ? decryptSecret(stored.url, secret) : '',
    key: stored.key ? decryptSecret(stored.key, secret) : '',
  }
}

export function createInfra(deps: InfraDeps) {
  const now = deps.now ?? (() => new Date())
  const ctx = { fetch: deps.fetch ?? fetch }
  const platformOf = deps.platform ?? infraPlatform
  /** When each connection's deploys were last read app by app. */
  const sweptAt = new Map<string, number>()

  async function tell(orgId: string, topics: LiveTopic[]) {
    if (!deps.live) return
    for (const topic of topics)
      await deps.live.publish(orgId, topic).catch((err: unknown) => {
        deps.log.warn({ err: err instanceof Error ? err.message : err }, 'live update lost')
      })
  }

  /** Saves the deploys read and returns the ones that are new or moved. */
  async function saveDeploys(
    row: ConnectionRow,
    deploys: InfraDeploy[],
    projectOf: Map<string, string | null>,
  ) {
    if (deploys.length === 0) return []
    const known = await knownDeploys(
      deps.db,
      row.id,
      deploys.map((d) => d.id),
    )
    const moved = deploys.filter((d) => known.get(d.id) !== d.status)
    await addInfraEvents(
      deps.db,
      row.org_id,
      row.id,
      moved.map((d) => ({
        resourceId: d.resourceId,
        projectId: projectOf.get(d.resourceId) ?? null,
        kind: 'deploy' as const,
        key: d.id,
        at: d.startedAt,
        data: {
          status: d.status,
          commit: d.commit,
          message: d.message.slice(0, 300),
          restartOnly: d.restartOnly,
          rollback: d.rollback,
          finishedAt: d.finishedAt?.toISOString() ?? null,
          link: d.link,
        },
      })),
    )
    return moved
  }

  async function readConnection(row: ConnectionRow, platform: InfraPlatform) {
    const at = now()
    const config = infraConfig(row, deps.secret)
    let incidents = false
    try {
      const [resources, running, known] = await Promise.all([
        platform.resources(config, ctx),
        platform.running(config, ctx),
        listConnectionResources(deps.db, row.id),
      ])
      const first = !row.imported_at
      const changes = infraChanges(known, resources, running, at, first)
      await saveInfraResources(deps.db, row.org_id, row.id, changes.resources)
      await markInfraGone(deps.db, row.id, changes.gone, at)
      await addInfraEvents(deps.db, row.org_id, row.id, changes.events)

      const projectOf = new Map(known.map((k) => [k.id, k.projectId]))
      const byId = new Map(resources.map((r) => [r.id, r]))
      const apps = resources.filter((r) => r.kind === 'app')
      const swept = sweptAt.get(row.id) ?? 0
      const sweep = first || at.getTime() - swept >= SWEEP_MS
      const toRead = sweep ? apps.map((r) => r.id) : changes.deployEnded
      const read: InfraDeploy[] = [...running]
      for (const id of toRead) {
        try {
          read.push(
            ...(await platform.deploys(config, ctx, id, first ? IMPORT_DEPLOYS : SWEEP_DEPLOYS)),
          )
        } catch (err) {
          deps.log.warn(
            { connection: row.id, resource: id, err: (err as Error).message },
            'deploys read failed',
          )
        }
      }
      if (sweep) sweptAt.set(row.id, at.getTime())
      // The same deploy can come twice (running, then in the app's list): the app's list is newer.
      const unique = [...new Map(read.map((d) => [d.id, d])).values()]
      const moved = await saveDeploys(row, unique, projectOf)

      // Emergencies, only for resources someone said belong to a product, and not on the first read.
      if (!first) {
        for (const r of changes.wentDown) {
          const projectId = projectOf.get(r.id)
          if (!projectId) continue
          const opened = await openIncident(deps.db, {
            orgId: row.org_id,
            projectId,
            kind: 'container_down',
            dedupeKey: downKey(row.id, r.id),
            data: { name: r.name, status: r.status, platform: platform.name, link: r.link },
            at,
          })
          if (opened) incidents = true
        }
        for (const { resource: r } of changes.restarted) {
          const projectId = projectOf.get(r.id)
          if (!projectId) continue
          const rule = await ruleFor(deps.db, row.org_id, projectId, 'container_restarting')
          if (rule.level === 'off') continue
          const limit = rule.params.restarts ?? 3
          const count = await restartsSince(
            deps.db,
            row.id,
            r.id,
            new Date(at.getTime() - RESTART_WINDOW_MS),
          )
          if (count < limit && !r.gaveUp) continue
          const opened = await openIncident(deps.db, {
            orgId: row.org_id,
            projectId,
            kind: 'container_restarting',
            dedupeKey: restartKey(row.id, r.id),
            data: {
              name: r.name,
              count,
              why: r.lastRestartReason,
              gaveUp: r.gaveUp,
              platform: platform.name,
              link: r.link,
            },
            at,
          })
          if (opened) incidents = true
        }
        for (const d of moved) {
          const projectId = projectOf.get(d.resourceId)
          const r = byId.get(d.resourceId)
          if (!projectId || !r) continue
          if (d.status === 'failed') {
            const opened = await openIncident(deps.db, {
              orgId: row.org_id,
              projectId,
              kind: 'deploy_failed',
              dedupeKey: deployKey(row.id, d.resourceId),
              data: { name: r.name, commit: d.commit, platform: platform.name, link: d.link },
              at,
            })
            if (opened) incidents = true
          } else if (d.status === 'finished') {
            if (await resolveIncident(deps.db, deployKey(row.id, d.resourceId), at))
              incidents = true
          }
        }
      }

      // What ended: running again, or quiet for the restart window.
      const prefix = `infra:${row.id}:`
      const [down, restarting] = await Promise.all([
        listOpenIncidentKeys(deps.db, 'container_down'),
        listOpenIncidentKeys(deps.db, 'container_restarting'),
      ])
      for (const open of down.filter((o) => o.dedupe_key.startsWith(prefix))) {
        const id = open.dedupe_key.slice(prefix.length).replace(/:down$/, '')
        const r = byId.get(id)
        // Gone from the platform: nothing left to come back; closed without a "back up".
        if (!r) {
          if (await resolveIncident(deps.db, open.dedupe_key, at, { silent: true }))
            incidents = true
        } else if (isUp(r) && (await resolveIncident(deps.db, open.dedupe_key, at)))
          incidents = true
      }
      for (const open of restarting.filter((o) => o.dedupe_key.startsWith(prefix))) {
        const id = open.dedupe_key.slice(prefix.length).replace(/:restart$/, '')
        const r = byId.get(id)
        if (!r) {
          if (await resolveIncident(deps.db, open.dedupe_key, at, { silent: true }))
            incidents = true
          continue
        }
        if (r.gaveUp || !isUp(r)) continue
        const recent = await restartsSince(
          deps.db,
          row.id,
          id,
          new Date(at.getTime() - RESTART_WINDOW_MS),
        )
        if (recent === 0 && (await resolveIncident(deps.db, open.dedupe_key, at))) incidents = true
      }

      // Written when something about the connection changed, or every few minutes for "read … ago".
      if (
        first ||
        row.status !== 'ok' ||
        !row.synced_at ||
        at.getTime() - row.synced_at.getTime() >= MARK_MS
      )
        await markConnection(deps.db, row.id, {
          status: 'ok',
          lastError: null,
          syncedAt: at,
          ...(first ? { importedAt: at } : {}),
        })
      if (incidents) await deps.boss?.send(ALERT_QUEUES.notify, null)
      await tell(row.org_id, incidents ? ['monitors', 'incidents'] : ['monitors'])
    } catch (err) {
      const message = (err as Error).message.slice(0, 500)
      deps.log.warn(
        { connection: row.id, platform: platform.id, err: message },
        'infra read failed',
      )
      // A blip is not news; only a change of state is written.
      if (row.status !== 'failing' || row.last_error !== message)
        await markConnection(deps.db, row.id, {
          status: 'failing',
          lastError: message,
          syncedAt: at,
        })
    }
  }

  return {
    /** Reads every platform connection. */
    async sync() {
      const connections = await listAllConnections(deps.db)
      for (const row of connections) {
        const platform = platformOf(row.integration)
        if (platform) await readConnection(row, platform)
      }
    },
  }
}

export async function registerInfraJobs(boss: PgBoss, infra: ReturnType<typeof createInfra>) {
  await boss.createQueue(INFRA_QUEUES.sync, { policy: 'exclusive', expireInSeconds: 300 })
  await boss.schedule(INFRA_QUEUES.sync, '* * * * *')
  await boss.work(INFRA_QUEUES.sync, async () => {
    await infra.sync()
  })
}
