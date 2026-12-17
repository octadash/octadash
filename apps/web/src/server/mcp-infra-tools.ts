import {
  containerUsage,
  databaseUsage,
  diskTrends,
  hoursUntilFull,
  listConnectionResources,
  listConnections,
  listProductInfra,
  listProjects,
  serverUsage,
  slowQueries,
  usageOf,
} from '@octadash/db'
import { infraPlatform } from '@octadash/integrations'
import { z } from 'zod'
import { services } from './context'
import { INFRA_ERRORS, removeInfra, setResourcesProduct } from './infra'
import { oneProduct, panelUrl, slugOf, type Tool } from './mcp-shared'

/**
 * The tools for hosting platforms (Coolify): what each product runs and its
 * state, and the product each app, service and database belongs to.
 * Connecting takes the platform's token, so it stays in the panel
 * (panel_page integrations).
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

async function platformConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter((c) => infraPlatform(c.integration))
}

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await platformConnections(orgId)
  if (all.length === 0)
    throw new Error(
      `No hosting platform is connected. Connect Coolify at ${page('/settings/integrations')} (the person pastes the token there).`,
    )
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  if (!wanted && all.length === 1) return all[0] as (typeof all)[number]
  const found = all.filter((c) => c.id === wanted || c.name.toLowerCase() === wanted)
  if (found.length !== 1)
    throw new Error(
      `Name the connection. Connections: ${all.map((c) => `${c.name} (${c.id})`).join(', ')}.`,
    )
  return found[0] as (typeof all)[number]
}

export const INFRA_TOOLS: Tool[] = [
  {
    name: 'containers',
    needs: [['monitors', 'read']],
    title: 'Containers',
    description:
      'What the products run on the hosting platforms connected (Coolify): each app, service and database with its state (running, starting, restarting, degraded, stopped, unknown), health check, the platform status words, since when, restarts counted in the last 24 hours, whether the platform gave up restarting it, its last deploy (status, commit, message, when), and its CPU (percent of one core) and memory when the OpenTelemetry Collector sends Docker stats (null otherwise). Read every minute. With a product, only its items; without one, every item of every connection, those with no product included (product null), so you can give each one its product with set_container_product. Uptime shows the same under Containers.',
    input: z.object({
      product: z.string().optional().describe('Only this product (name or slug).'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const [connections, all, usage] = await Promise.all([
        platformConnections(orgId),
        listProjects(db, orgId),
        containerUsage(clickhouse, orgId).catch(() => new Map()),
      ])
      const chosen = input.product ? await oneProduct(orgId, String(input.product)) : null
      const infra = await listProductInfra(db, orgId, chosen ? [chosen.id] : all.map((p) => p.id))
      const withDeploy = new Map(infra.map((r) => [`${r.connectionId}|${r.id}`, r]))
      const unowned = chosen
        ? []
        : (await Promise.all(connections.map((c) => listConnectionResources(db, c.id))))
            .flat()
            .filter((r) => !r.projectId && !r.goneAt)
      const items = [
        ...infra,
        ...unowned.map((r) => ({ ...r, lastDeploy: null, restartsDay: null })),
      ]
      return {
        connections: connections.map((c) => ({
          id: c.id,
          name: c.name,
          platform: c.integration,
          state: c.status,
          lastRead: c.synced_at?.toISOString() ?? null,
          error: c.last_error,
          page: page(`/settings/integrations/${c.id}`),
        })),
        items: items.map((r) => {
          const d = withDeploy.get(`${r.connectionId}|${r.id}`)?.lastDeploy ?? null
          const u = usageOf(usage, r.id)
          return {
            connection: r.connectionId,
            id: r.id,
            name: r.name,
            kind: r.kind,
            group: r.group,
            product: r.projectId ? slugOf(all, r.projectId) : null,
            state: r.state,
            health: r.health,
            status: r.status,
            since: r.stateSince.toISOString(),
            restartsLastDay: r.restartsDay,
            restartsCounted: r.restarts,
            cpuPercent: u?.cpu ?? null,
            memoryBytes: u?.memoryBytes ?? null,
            memoryLimitBytes: u?.memoryLimitBytes ?? null,
            containers: u?.containers ?? null,
            gaveUp: r.gaveUp,
            url: r.url,
            link: r.link,
            lastDeploy: d
              ? {
                  status: d.status,
                  commit: d.commit,
                  message: d.message,
                  started: d.startedAt.toISOString(),
                  finished: d.finishedAt?.toISOString() ?? null,
                  link: d.link,
                }
              : null,
          }
        }),
        ...(connections.length === 0
          ? { connect: `No platform connected yet: ${page('/settings/integrations')}` }
          : {}),
      }
    },
  },
  {
    name: 'servers',
    needs: [['monitors', 'read']],
    title: 'Servers',
    description:
      'Each server whose OpenTelemetry Collector sends host metrics (the server-stats collector in the docs), in the last 10 minutes: CPU busy across all cores (0 to 100) and the 1-minute load, memory used (percent and bytes of the total), each disk (mount point, device, percent used, size, bytes used, and hoursUntilFull at the pace of the last three days, null when it is not filling or there are fewer than 6 hours of history), and the network in and out in bytes per second. A server belongs to the product whose key its collector uses. The "disk_filling" alert rule opens an emergency before a disk fills (set_alert_rule changes its hours and full percent). Uptime shows the same under Servers. Empty when no collector sends them: the answer says where the setup is.',
    input: z.object({
      product: z.string().optional().describe('Only this product (name or slug).'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const all = await listProjects(db, orgId)
      const chosen = input.product ? await oneProduct(orgId, String(input.product)) : null
      const [servers, trends] = await Promise.all([
        serverUsage(clickhouse, orgId, chosen ? [chosen.id] : null),
        diskTrends(clickhouse, new Date(), undefined, orgId),
      ])
      const left = new Map(trends.map((d) => [`${d.host}\n${d.mountpoint}`, hoursUntilFull(d)]))
      const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10)
      return {
        servers: servers.map((s) => ({
          host: s.host,
          product: slugOf(all, s.projectId),
          cpuPercent: round(s.cpu),
          load1m: round(s.load),
          memoryPercent: round(s.memory),
          memoryUsedBytes: s.memoryUsedBytes,
          memoryTotalBytes: s.memoryTotalBytes,
          disks: s.disks.map((d) => {
            const hours = left.get(`${s.host}\n${d.mountpoint}`) ?? null
            return {
              mountpoint: d.mountpoint,
              device: d.device,
              percent: round(d.percent),
              sizeBytes: d.sizeBytes,
              usedBytes: d.usedBytes,
              hoursUntilFull: hours === null ? null : Math.round(hours),
            }
          }),
          networkInBytesPerSecond: s.networkIn === null ? null : Math.round(s.networkIn),
          networkOutBytesPerSecond: s.networkOut === null ? null : Math.round(s.networkOut),
          at: s.at.toISOString(),
        })),
        ...(servers.length === 0
          ? {
              setup:
                'No server sends host metrics yet. Run the OpenTelemetry Collector on each server with the server-stats config: https://docs.octadash.com/use/containers#servers',
            }
          : {}),
      }
    },
  },
  {
    name: 'databases',
    needs: [['monitors', 'read']],
    title: 'Databases',
    description:
      "Each Postgres database an OpenTelemetry Collector reads with its PostgreSQL receiver (the postgres-stats collector in the docs), in the last 10 minutes: server (the address the collector reads it at), size in bytes and how much it grew in 24 hours, connections open and the server's limit; and the queries that took the most time in the period asked (24 hours by default), from pg_stat_statements: text, database, calls, total and mean milliseconds. A database belongs to the product whose key its collector uses. Uptime shows the same under Databases.",
    input: z.object({
      product: z.string().optional().describe('Only this product (name or slug).'),
      hours: z
        .number()
        .int()
        .min(1)
        .max(168)
        .optional()
        .describe('Hours the slow queries look back on (24 by default, up to 168).'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const all = await listProjects(db, orgId)
      const chosen = input.product ? await oneProduct(orgId, String(input.product)) : null
      const ids = chosen ? [chosen.id] : null
      const [databases, slow] = await Promise.all([
        databaseUsage(clickhouse, orgId, ids),
        slowQueries(clickhouse, orgId, ids, {
          hours: typeof input.hours === 'number' ? input.hours : 24,
          limit: 20,
        }),
      ])
      const round = (n: number) => Math.round(n * 10) / 10
      return {
        databases: databases.map((d) => ({
          server: d.server,
          database: d.database,
          product: slugOf(all, d.projectId),
          sizeBytes: d.sizeBytes,
          growthBytes24h: d.growthBytesDay,
          connections: d.connections,
          maxConnections: d.maxConnections,
          at: d.at.toISOString(),
        })),
        slowQueries: slow.map((q) => ({
          server: q.server,
          database: q.database,
          product: slugOf(all, q.projectId),
          query: q.query,
          calls: q.calls,
          totalMs: round(q.totalMs),
          meanMs: round(q.meanMs),
        })),
        ...(databases.length === 0 && slow.length === 0
          ? {
              setup:
                'No database sends statistics yet. Run the OpenTelemetry Collector with the postgres-stats config: https://docs.octadash.com/use/containers#databases',
            }
          : {}),
      }
    },
  },
  {
    name: 'set_container_product',
    needs: [['monitors', 'write']],
    writes: true,
    title: 'Give containers a product',
    description:
      'Says which product apps, services or databases of a hosting platform belong to, as the product picker on the connection page does. Only items with a product show in its Uptime and open emergencies (container stopped, restarting, deploy failed). product null takes it away. Names or ids from containers.',
    input: z.object({
      connection: z
        .string()
        .optional()
        .describe('The connection (id or name); optional when there is only one.'),
      items: z
        .array(z.string().min(1))
        .min(1)
        .max(200)
        .describe('The items, by id or by name (a name must be unique in the connection).'),
      product: z.string().nullable().describe('The product (name or slug), or null for none.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const resources = await listConnectionResources(services().db, connection.id)
      const ids: string[] = []
      for (const wanted of input.items as string[]) {
        const byId = resources.find((r) => r.id === wanted)
        if (byId) {
          ids.push(byId.id)
          continue
        }
        const named = resources.filter(
          (r) => !r.goneAt && r.name.toLowerCase() === wanted.trim().toLowerCase(),
        )
        if (named.length !== 1)
          throw new Error(
            named.length > 1
              ? `Several items are named "${wanted}": use their ids (${named.map((r) => `${r.id} in ${r.group || 'no project'}`).join(', ')}).`
              : `No item "${wanted}" in ${connection.name}.`,
          )
        ids.push((named[0] as (typeof named)[number]).id)
      }
      const result = await setResourcesProduct(
        orgId,
        connection.id,
        ids,
        (input.product as string | null) || null,
      )
      if (!result.ok) throw new Error(INFRA_ERRORS[result.error])
      return { changed: result.changed, product: input.product ?? null }
    },
  },
  {
    name: 'remove_infra_connection',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    deletes: true,
    title: 'Remove a hosting platform connection',
    description:
      'Removes a hosting platform connection (Coolify) as "Remove connection" on its page does: its apps, services and databases and their history go, and their open emergencies close without a notice. The token stays valid at the platform; revoke it there too. Cannot be undone: confirm with the person first.',
    input: z.object({
      connection: z
        .string()
        .optional()
        .describe('The connection (id or name); optional when there is only one.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const result = await removeInfra(orgId, connection.id)
      if (!result.ok) throw new Error(INFRA_ERRORS[result.error])
      return { removed: connection.name }
    },
  },
]
