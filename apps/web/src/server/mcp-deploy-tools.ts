import { randomUUID } from 'node:crypto'
import {
  type DeployHealthStats,
  listConnections,
  listDeploys,
  listOrgDeployTargets,
  saveDeploy,
} from '@octadash/db'
import { deployPlatform } from '@octadash/integrations'
import { z } from 'zod'
import { services } from './context'
import {
  API_STATUSES,
  connectDeploys,
  DEPLOY_ERRORS,
  deployHookUrl,
  deployOut,
  deploySecret,
  loadDeployHealth,
  removeDeploys,
  setTargetsProduct,
} from './deploys'
import { oneProduct, oneProductInput, panelUrl, productsOf, type Tool } from './mcp-shared'

/**
 * Deploys: the ones every source brought (GitHub, Vercel, Coolify, sentry-cli,
 * a CI through the API), recording one from a CI, and the GitHub and Vercel
 * webhooks with the product of each repository or project. They live with
 * Errors, as releases do in Sentry: reading needs read on errors, recording
 * needs write.
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

async function deployConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter((c) => deployPlatform(c.integration))
}

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await deployConnections(orgId)
  if (all.length === 0)
    throw new Error('No GitHub or Vercel webhook is connected yet: use connect_deploys.')
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  if (!wanted && all.length === 1) return all[0] as (typeof all)[number]
  const found = all.filter(
    (c) => c.id === wanted || c.name.toLowerCase() === wanted || c.integration === wanted,
  )
  if (found.length !== 1)
    throw new Error(
      `Name the connection. Connections: ${all.map((c) => `${c.name} (${c.id})`).join(', ')}.`,
    )
  return found[0] as (typeof all)[number]
}

const isoDate = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Give an ISO 8601 date and time.')

export const DEPLOY_TOOLS: Tool[] = [
  {
    name: 'deploys',
    needs: [['errors', 'read']],
    title: 'Deploys',
    description:
      'Deploys of the products, newest first, from every source: GitHub (deployment statuses and published releases), Vercel, Coolify, sentry-cli (deploys new) and record_deploy. Each has its status (queued, running, finished, failed, cancelled), environment and whether it counts as production (previews, staging, dev and test do not, and are not marked on charts), version, commit, message, author, link and times. Charts in Errors, Traffic, Usage, the product page and the Overview mark the production ones that finished. Also lists the GitHub and Vercel webhook connections with their repositories or projects and the product of each (null: none yet, so their deploys show nowhere).',
    input: z.object({
      product: z.string().optional().describe('Only this product (slug or name).'),
      days: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe('How far back, in days. 7 when left out.'),
      production: z
        .boolean()
        .optional()
        .describe('Only production deploys (true), or every environment (left out).'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const slugOf = new Map(all.map((p) => [p.id, p.slug]))
      const now = new Date()
      const days = (input.days as number | undefined) ?? 7
      const [rows, connections, targets] = await Promise.all([
        listDeploys(db, {
          orgId,
          projectIds: scope.map((p) => p.id),
          from: new Date(now.getTime() - days * 86_400_000),
          to: new Date(now.getTime() + 60_000),
          by: 'started',
          limit: 500,
        }),
        deployConnections(orgId),
        listOrgDeployTargets(db, orgId),
      ])
      const out = rows.map((d) => deployOut(d, slugOf))
      return {
        deploys: input.production ? out.filter((d) => d.production) : out,
        connections: connections.map((c) => ({
          id: c.id,
          name: c.name,
          platform: c.integration,
          webhookUrl: deployHookUrl(c),
          secretSet: deploySecret(c) !== '',
          lastWebhook: c.webhook_at?.toISOString() ?? null,
          page: page(`/settings/integrations/${c.id}`),
          targets: targets
            .filter((t) => t.connection_id === c.id)
            .map((t) => ({
              id: t.target,
              name: t.name,
              product: t.project_id ? (slugOf.get(t.project_id) ?? null) : null,
              lastSeen: t.seen_at.toISOString(),
            })),
        })),
      }
    },
  },
  {
    name: 'deploy_health',
    needs: [['errors', 'read']],
    title: 'Deploy health',
    description:
      'How each product ships, from the production deploys of every source (GitHub, Vercel, Coolify, sentry-cli, record_deploy): deploys per week, how many failed and the failure rate, the middle time from a failed deploy to the next deploy of the same repository or app that finished (and failures still waiting for one), rollbacks (marked by Coolify, or an older commit or version live again) and finished deploys followed by an emergency of the product within 2 hours (the latest deploy before it takes it). Per product, and per repository, Vercel project or Coolify app. Previews, staging, dev and test, and deploys still running, are left out. An emergency after a deploy may come from it; it does not prove it did.',
    input: z.object({
      product: z.string().optional().describe('Only this product (slug or name).'),
      days: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe('How far back, in days. 30 when left out.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const days = (input.days as number | undefined) ?? 30
      const health = await loadDeployHealth(
        orgId,
        scope.map((p) => p.id),
        days,
      )
      const hours = (ms: number | null) =>
        ms === null ? null : Math.round((ms / 3_600_000) * 100) / 100
      const rate = (n: number | null) => (n === null ? null : Math.round(n * 1000) / 1000)
      const out = (s: DeployHealthStats) => ({
        deploys: s.deploys,
        finished: s.finished,
        failed: s.failed,
        perWeek: Math.round(s.perWeek * 100) / 100,
        failureRate: rate(s.failureRate),
        recoveryHours: hours(s.recoveryMs),
        unrecovered: s.unrecovered,
        rollbacks: s.rollbacks,
        followedByEmergency: s.followedByEmergency,
        lastAt: s.lastAt?.toISOString() ?? null,
      })
      return {
        period: { from: health.from.toISOString(), to: health.to.toISOString(), days },
        products: health.products.map((p) => ({
          product: p.slug,
          ...out(p),
          targets: p.targets.map((t) => ({ source: t.source, name: t.name, ...out(t) })),
          emergencies: p.emergencies.map((e) => ({
            deploy: e.deployId,
            name: e.name,
            at: e.at.toISOString(),
            emergency: e.incidentId,
            kind: e.kind,
            minutesAfter: Math.round(e.afterMs / 60_000),
            page: page(`/p/${p.slug}/emergencies/${e.incidentId}`),
          })),
          page: page(`/p/${p.slug}/uptime/deploys?days=${days}`),
        })),
      }
    },
  },
  {
    name: 'record_deploy',
    writes: true,
    needs: [['errors', 'write']],
    title: 'Record a deploy',
    description:
      "Records a deploy of a product, for a CI or a script that deploys somewhere Octadash does not read (GitLab, Netlify, Railway, Fly.io, a server of your own). Call it when the deploy ends (status finished, the default, or failed); calling first with status running and later with the same id and finished moves the same deploy. Production deploys that finished are marked on the charts and compared with the errors before and after. From a CI, POST /api/v1/record_deploy with an API token that has write on Errors and this tool's arguments as the JSON body.",
    input: z.object({
      product: oneProductInput,
      id: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          'Your id for this deploy (the CI run id): the same id updates it. A new one each call when left out.',
        ),
      status: z.enum(API_STATUSES).optional().describe('finished when left out.'),
      environment: z
        .string()
        .max(100)
        .optional()
        .describe('production when left out. Previews, staging, dev and test are not marked.'),
      version: z.string().max(250).optional().describe('The version or tag, if any.'),
      commit: z.string().max(64).optional().describe('The commit SHA.'),
      message: z.string().max(1000).optional().describe('The commit message or a short note.'),
      ref: z.string().max(250).optional().describe('The branch or tag.'),
      author: z
        .string()
        .max(100)
        .optional()
        .describe('Who deployed: a login or a name, never an e-mail.'),
      url: z.string().url().max(2000).optional().describe('The deploy page (the CI run).'),
      startedAt: isoDate.optional().describe('When it began; now when left out.'),
      finishedAt: isoDate.optional().describe('When it ended; now when it ended and left out.'),
    }),
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const now = new Date()
      const status = (input.status as (typeof API_STATUSES)[number] | undefined) ?? 'finished'
      const author = String(input.author ?? '')
      if (author.includes('@')) throw new Error('Give a login or a name as author, not an e-mail.')
      const startedAt = input.startedAt ? new Date(String(input.startedAt)) : now
      const saved = await saveDeploy(services().db, {
        orgId,
        projectId: project.id,
        connectionId: null,
        source: 'api',
        key: `${project.id}:${String(input.id ?? randomUUID())}`,
        environment: String(input.environment ?? 'production'),
        status,
        version: input.version as string | undefined,
        commit: input.commit as string | undefined,
        message: input.message as string | undefined,
        ref: input.ref as string | undefined,
        author,
        url: (input.url as string | undefined) ?? null,
        startedAt,
        finishedAt: input.finishedAt ? new Date(String(input.finishedAt)) : null,
        data: { via: 'api' },
      })
      return {
        id: saved.id,
        product: project.slug,
        status: saved.status,
        finishedAt: saved.finishedAt?.toISOString() ?? null,
      }
    },
  },
  {
    name: 'connect_deploys',
    writes: true,
    needs: [['settings', 'write']],
    title: 'Connect GitHub or Vercel deploys',
    description:
      "Makes the webhook address GitHub or Vercel sends deploys to, for the whole organization. GitHub: Octadash makes the signing secret, shown only on the connection's page (a secret never goes through the chat): the person opens it, adds the webhook to a repository or the whole GitHub organization with Deployment statuses and Releases ticked. Vercel (Pro and Enterprise teams): the person adds an account webhook with the deployment events and pastes the secret Vercel shows on that page. Each repository or project then shows up with its first webhook; give it its product with set_deploy_target_product.",
    input: z.object({
      platform: z.enum(['github', 'vercel']),
      name: z
        .string()
        .max(80)
        .optional()
        .describe('A name for it; the platform name when left out.'),
    }),
    async run(input, { orgId }) {
      const result = await connectDeploys(orgId, {
        platform: String(input.platform),
        name: input.name as string | undefined,
      })
      if (!result.ok) throw new Error(DEPLOY_ERRORS[result.error])
      const connection = (await deployConnections(orgId)).find((c) => c.id === result.id)
      return {
        id: result.id,
        webhookUrl: connection ? deployHookUrl(connection) : null,
        page: page(`/settings/integrations/${result.id}`),
        next:
          input.platform === 'github'
            ? 'Open the page: it shows the secret and the steps to add the webhook in GitHub.'
            : 'Open the page: it has the steps, and the field where the person pastes the secret Vercel shows.',
      }
    },
  },
  {
    name: 'set_deploy_target_product',
    writes: true,
    needs: [['settings', 'write']],
    title: 'Give a repository or project its product',
    description:
      "Says which product a repository (GitHub) or project (Vercel) deploys, as the picker on the connection's page does. Its past deploys come along. product null takes it away. Targets show up with their first webhook; see deploys.",
    input: z.object({
      connection: z
        .string()
        .optional()
        .describe('The connection (id, name or platform); optional when there is only one.'),
      targets: z
        .array(z.string().min(1))
        .min(1)
        .max(100)
        .describe('Repositories (owner/name) or Vercel project ids or names.'),
      product: z.string().nullable().describe('The product (name or slug), or null for none.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const known = (await listOrgDeployTargets(services().db, orgId)).filter(
        (t) => t.connection_id === connection.id,
      )
      const ids = (input.targets as string[]).map((wanted) => {
        const w = wanted.trim().toLowerCase()
        const found = known.filter(
          (t) => t.target.toLowerCase() === w || t.name.toLowerCase() === w,
        )
        if (found.length !== 1)
          throw new Error(
            found.length > 1
              ? `Several targets are named "${wanted}": use their ids (${found.map((t) => t.target).join(', ')}).`
              : `No "${wanted}" in ${connection.name} yet: it shows up with its first webhook.`,
          )
        return (found[0] as (typeof found)[number]).target
      })
      const result = await setTargetsProduct(
        orgId,
        connection.id,
        ids,
        (input.product as string | null) || null,
      )
      if (!result.ok) throw new Error(DEPLOY_ERRORS[result.error])
      return { changed: result.changed, product: input.product ?? null }
    },
  },
  {
    name: 'remove_deploy_connection',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    deletes: true,
    title: 'Remove a GitHub or Vercel webhook',
    description:
      'Removes a GitHub or Vercel deploy connection with its repositories or projects and every deploy it brought. Its webhook in GitHub or Vercel then gets 404; remove it there too.',
    input: z.object({
      connection: z.string().describe('The connection (id or name).'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const result = await removeDeploys(orgId, connection.id)
      if (!result.ok) throw new Error(DEPLOY_ERRORS[result.error])
      return { removed: connection.name }
    },
  },
]
