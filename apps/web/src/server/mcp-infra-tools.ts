import {
  containerUsage,
  listConnectionResources,
  listConnections,
  listProductInfra,
  listProjects,
  usageOf,
} from '@octadash/db'
import { infraPlatform } from '@octadash/integrations'
import { z } from 'zod'
import { services } from './context'
import { INFRA_ERRORS, setResourcesProduct } from './infra'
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
    name: 'set_container_product',
    needs: [['monitors', 'write']],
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
]
