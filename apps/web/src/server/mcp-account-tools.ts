import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret } from '@octadash/core'
import {
  APP_STORE_GATEWAY,
  allows,
  type ConnectionRow,
  type ConnectionRule,
  type CostSplit,
  cancelExportBackfill,
  checkUsagePrice,
  createConnection,
  deleteChannel,
  deleteConnectionData,
  deleteExportDestination,
  deleteUptimeLocation,
  deleteUsagePrice,
  EXPORT_KINDS,
  getChannel,
  getExportDestination,
  getItemQuota,
  getOrganizationSettings,
  getRequireTwoFactor,
  getWatcher,
  isCurrency,
  isOrgManager,
  isOrgOwner,
  isTimeZone,
  listChannels,
  listConnectionProjects,
  listConnections,
  listCostBudgets,
  listCostShares,
  listExportDestinations,
  listFixedCosts,
  listGroups,
  listMemberAccess,
  listMembers,
  listOrgSources,
  listProjects,
  listUptimeLocations,
  listUsagePrices,
  locationsLastSeen,
  markConnection,
  recordCostSplit,
  removeConnectionProject,
  removeCostShare,
  requestExportBackfill,
  saveExportDestination,
  saveFixedCost,
  saveOrganizationSettings,
  saveUsagePrice,
  seesEverything,
  setBackupSchedule,
  setConnectionProject,
  setConnectionSplit,
  setCostBudget,
  setCostShare,
  setItemQuota,
  setProjectArea,
  type UsagePrice,
  updateChannel,
  updateConnection,
} from '@octadash/db'
import {
  builtinIntegrations,
  costProvider,
  moneyGateway,
  type NotificationIntegration,
  SPLIT_MODES,
} from '@octadash/integrations'
import { usageMonth } from '@octadash/queue'
import { placesNeeded } from '@octadash/uptime/probe'
import { z } from 'zod'
import { runResult } from '@/lib/backups'
import { parseAmount } from '@/lib/costs'
import { digitsOf } from '@/lib/money'
import { dayIn, isDay } from '@/lib/period'
import { usagePriceInputOf } from '@/lib/usage-prices'
import { applyAccountParts, loadAccountParts, loadAccounts, removeAccount } from './accounts'
import { loadBackups } from './backups'
import { services } from './context'
import { tagsByConnection } from './cost-tags'
import {
  ALL_EXPORT_KINDS,
  backfillStart,
  backfillState,
  destinationState,
  destinationTarget,
  readDraft,
  savedConfig,
  testDestination,
} from './export-destinations'
import { readIngestUsage } from './live'
import { done, oneProduct, oneProductInput, panelUrl, slugOf, type Tool } from './mcp-shared'
import { moneyChoices } from './money-choices'
import { signInStrength } from './two-step'

/**
 * The tools for accounts and settings: Money and Costs connections, alert
 * channels and the organization. A secret (a gateway or provider key, a
 * channel's token, the watcher's address, a TV link) never goes through the
 * chat: the tool gives the panel page where the person pastes or copies it.
 * Members and invitations stay in the panel too: a leaked token must not be
 * able to make a lasting account.
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

const isMoney = (c: ConnectionRow) => Boolean(moneyGateway(c.integration))
const isCost = (c: ConnectionRow) =>
  c.integration === 'fixed' || Boolean(costProvider(c.integration))

/** A connection of the organization by id or name, of one kind, or an error that lists them. */
async function oneConnection(orgId: string, chosen: unknown, kind: 'money' | 'costs') {
  const all = (await listConnections(services().db, orgId)).filter(
    kind === 'money' ? isMoney : isCost,
  )
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  const found = all.filter((c) => c.id === wanted || c.name.toLowerCase() === wanted)
  if (found.length !== 1) {
    throw new Error(
      `${found.length > 1 ? 'Several connections are named' : 'No connection'} "${String(chosen)}". Connections: ${all.map((c) => `${c.name} (${c.id})`).join(', ') || 'none yet'}.`,
    )
  }
  return found[0] as ConnectionRow
}

/** One alert channel by id or name. */
async function oneChannel(orgId: string, chosen: unknown) {
  const all = await listChannels(services().db, orgId)
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  const found = all.find((c) => c.id === wanted || c.name.toLowerCase() === wanted)
  if (!found)
    throw new Error(
      `No channel "${String(chosen)}". Channels: ${all.map((c) => c.name).join(', ') || 'none yet'}.`,
    )
  return found
}

function notifier(id: string) {
  return builtinIntegrations.find(
    (i): i is NotificationIntegration => i.kind === 'notification' && i.id === id,
  )
}

const ruleInput = z.object({
  mode: z
    .enum(['all', 'products', 'apps', 'metadata', 'customers'])
    .describe(
      "all: every payment of the account. products: only these gateway product ids. apps: every payment from these apps of the account (RevenueCat app ids, from money_account_choices), new plans included; the best rule when one RevenueCat project has several apps. metadata: payments whose metadata has these values (such as the product's name). customers: payments of the customers the product names with $customer on its events (the gateway's customer id), no values needed.",
    ),
  values: z.array(z.string()).optional(),
})

function ruleOf(value: unknown): ConnectionRule {
  const raw = value as { mode?: string; values?: string[] }
  if (raw?.mode === 'all') return { mode: 'all' }
  if (raw?.mode === 'customers') return { mode: 'customers', values: [] }
  const values = [...new Set((raw?.values ?? []).map((v) => String(v).trim()).filter(Boolean))]
  if (
    (raw?.mode === 'products' || raw?.mode === 'metadata' || raw?.mode === 'apps') &&
    values.length > 0
  )
    return {
      mode: raw.mode,
      values: values.slice(0, raw.mode === 'products' ? 200 : raw.mode === 'apps' ? 100 : 50),
    }
  throw new Error(
    'Give the rule: mode all or customers, or products, apps or metadata with at least one value.',
  )
}

function sameRule(a: ConnectionRule, b: ConnectionRule) {
  if (a.mode !== b.mode) return false
  if (a.mode === 'all' || b.mode === 'all') return true
  return [...a.values].sort().join('\n') === [...b.values].sort().join('\n')
}

/** An amount typed by a person ("49.90", "1.234,56") in minor units of the currency, or an error. */
function minorUnits(value: unknown, currency: string) {
  const amount = parseAmount(String(value ?? ''), digitsOf(currency))
  if (amount === null || amount <= 0) throw new Error('The amount must be more than zero.')
  return amount
}

const major = (minor: number, currency: string) => minor / 10 ** digitsOf(currency)

const PANEL_PAGES = {
  money_keys:
    'Money: connect Stripe, Asaas, AbacatePay, Paddle or RevenueCat with a read-only key. One account serves many products. To change a key or webhook secret, the account page in integrations.',
  cost_keys:
    'Costs: connect OpenAI, Anthropic, OpenRouter or another provider with a read-only key. One account serves many products. To change a key, the account page in integrations.',
  channels:
    'Alert channels: add one (e-mail, Telegram, Slack, Discord, Teams, Google Chat, ntfy, Pushover, PagerDuty, webhook) or change its token.',
  members:
    'Members and invitations: invite someone, change a role (owner, admin, member, viewer), choose which products a member or a viewer sees, remove someone.',
  watcher: 'The outside watcher: the address that is pinged while Octadash is up.',
  backups:
    'Backups (owners): where backups go. An S3-compatible bucket (Cloudflare R2, Amazon S3, Backblaze B2) with its endpoint, bucket, region, folder and keys, tried before it is saved; it comes before the OCTADASH_BACKUP_* settings of the server. Also the daily schedule and the runs. The keys are typed there, never in the chat; backups shows the destination after.',
  locations:
    'Check locations (owners): add another place that checks every monitor; it shows the command to run there, with its token, once.',
  tv: 'TV mode: the TV button on the Overview makes or stops the private link for a screen.',
  ai_apps: 'AI apps: connected apps and manual tokens (also the token for the REST API).',
  data_export:
    'Data export: download raw events, errors, logs and more as CSV or NDJSON, and (owners and admins) add a continuous export destination: a webhook or an S3-compatible bucket that gets new rows every few minutes. Its address and keys are typed there, never in the chat.',
  on_call:
    "On call: schedules, overrides and escalation policies (also through on_call and the save_ tools), and each person's private calendar link of their turns, which only they make (shown once).",
  app_store_keys:
    'App Store Connect: Connect App Store Connect with the Issuer ID, the Key ID and the .p8 file of a Team key with the Admin role (Users and Access, Integrations, App Store Connect API). Then app_store lists the apps, set_store_app_product gives each one its product and set_store_vendor_numbers brings their sales to Money.',
  google_play_keys:
    'Google Play: Connect Google Play with the JSON key file of a read-only service account (invited in Play Console › Users and permissions with "View app information and download bulk reports") and the Cloud Storage URI of the reports bucket (Play Console › Download reports › Statistics). Then google_play lists the apps and set_play_app_product gives each one its product.',
  search_console_keys:
    'Google Search Console: Connect Search Console with the JSON key file of a service account added as a user (Restricted is enough) of each site in Search Console › Settings › Users and permissions, with the Google Search Console API on in its Google Cloud project. Then search_console lists the sites and set_search_site_product gives each one its product.',
  integrations:
    'Integrations: every cost and money account of the organization, its state and the products that use it, and Connect account; the hosting platforms (Connect Coolify, its token); the App Store Connect and Google Play accounts; and the Search Console accounts.',
  source_maps:
    'Errors, source maps: the variables for the build and the token it uploads with (shown once).',
  ai_key:
    'AI (owners and admins): connect OpenAI, Anthropic or OpenRouter with a key of the organization, used to explain emergencies; turn Explain on or off. ai_settings shows its state, set_ai_settings turns it on or off.',
  sso: "Single sign-on (owners and admins): set up, change or turn off the organization's OpenID Connect identity provider (issuer, client ID and secret, email domains, role for new people). It creates accounts, so only a person does it; sso shows its state and the DNS record, verify_sso_domains checks it.",
} as const

/** One continuous export destination by id or name. */
async function oneDestination(orgId: string, chosen: unknown) {
  const all = await listExportDestinations(services().db, orgId)
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  const found = all.find((d) => d.id === wanted || d.name.toLowerCase() === wanted)
  if (!found)
    throw new Error(
      `No export destination "${String(chosen)}". Destinations: ${all.map((d) => d.name).join(', ') || 'none yet'}.`,
    )
  const full = await getExportDestination(services().db, orgId, found.id)
  if (!full) throw new Error('No such export destination.')
  return full
}

async function requireManagerOf(orgId: string, userId: string) {
  if (!(await isOrgManager(services().db, orgId, userId)))
    throw new Error('Only owners and admins manage continuous export.')
}

const EXPORT_TOOLS: Tool[] = [
  {
    name: 'list_exports',
    needs: [['settings', 'read']],
    title: 'Continuous export destinations',
    description:
      "Where the organization's raw rows go on their own, every few minutes: each webhook or S3-compatible bucket, what it sends (kinds and products), how often, its state (sending, failing with the error, paused, waiting for its first run) and the rows sent. Adding one, or changing its address or keys, is done in the panel (panel_page data_export): a token must never be able to send the data to a new place.",
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [destinations, products] = await Promise.all([
        listExportDestinations(db, orgId),
        listProjects(db, orgId),
      ])
      return {
        destinations: destinations.map((d) => ({
          id: d.id,
          name: d.name,
          type: d.type,
          target: destinationTarget(d),
          kinds: d.kinds,
          products: d.projectIds ? d.projectIds.map((id) => slugOf(products, id)) : 'all',
          format: d.format,
          everyMinutes: d.everyMinutes,
          state: destinationState(d),
          rowsSent: d.rowsSent,
          lastSentAt: d.lastSentAt?.toISOString() ?? null,
          lastRunAt: d.lastRunAt?.toISOString() ?? null,
          error: d.lastError,
          failingSince: d.failingSince?.toISOString() ?? null,
          backfill: backfillState(d),
        })),
        kinds: ALL_EXPORT_KINDS,
        add: page('/settings/export'),
      }
    },
  },
  {
    name: 'update_export',
    needs: [['settings', 'write']],
    title: 'Change a continuous export destination',
    description:
      'Changes what a destination sends (kinds, products), how often (5, 60 or 1440 minutes), the format, its name, or pauses and resumes it. A kind added starts from now; rows written while paused go out when it resumes. backfillFrom (YYYY-MM-DD, before today) also sends the past from the start of that day (UTC): rows written before the destination began, oldest first, a little at each run until it catches up, under backfill/ in a bucket or with the x-octadash-backfill header on a webhook; it replaces a backfill that was going, and list_exports shows how far it got. stopBackfill stops one. Its address and keys stay; to change those, panel_page data_export.',
    input: z.object({
      destination: z.string().describe('Destination name or id, from list_exports.'),
      name: z.string().trim().min(1).max(80).optional(),
      kinds: z
        .array(z.enum(ALL_EXPORT_KINDS as [string, ...string[]]))
        .min(1)
        .optional(),
      products: z
        .union([z.literal('all'), z.array(z.string()).min(1)])
        .optional()
        .describe('"all" (new products too) or product slugs, from list_products.'),
      everyMinutes: z.union([z.literal(5), z.literal(60), z.literal(1440)]).optional(),
      format: z.enum(['ndjson', 'csv']).optional(),
      enabled: z.boolean().optional(),
      backfillFrom: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Also send the past from this day (YYYY-MM-DD, UTC, before today).'),
      stopBackfill: z.boolean().optional().describe('Stop the backfill that is going.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      await requireManagerOf(orgId, userId)
      const { db } = services()
      const current = await oneDestination(orgId, input.destination)
      const backfillFrom = input.backfillFrom as string | undefined
      const from = backfillFrom === undefined ? undefined : backfillStart(backfillFrom)
      if (from === null) throw new Error('backfillFrom must be a day before today, as YYYY-MM-DD.')
      const products = await listProjects(db, orgId)
      const chosen = input.products as 'all' | string[] | undefined
      const read = await readDraft(
        orgId,
        {
          name: (input.name as string | undefined) ?? current.name,
          type: current.type,
          kinds: (input.kinds as string[] | undefined) ?? current.kinds,
          products:
            chosen === undefined
              ? (current.projectIds ?? []).map((id) => slugOf(products, id))
              : chosen === 'all'
                ? []
                : chosen,
          format: (input.format as 'ndjson' | 'csv' | undefined) ?? current.format,
          everyMinutes: (input.everyMinutes as number | undefined) ?? current.everyMinutes,
          fields: {},
          enabled: (input.enabled as boolean | undefined) ?? current.enabled,
        },
        { ...current, config: current.config },
      )
      if (!read.ok) {
        throw new Error(
          read.problem === 'product'
            ? `No product "${read.value}". Products: ${products.map((p) => p.slug).join(', ')}.`
            : `Check ${read.problem === 'fields' ? read.fields.join(', ') : read.problem}.`,
        )
      }
      // The saved address and keys stay as they are.
      await saveExportDestination(
        db,
        orgId,
        { ...read.input, config: current.config, secrets: {} },
        { id: current.id },
      )
      if (input.stopBackfill) await cancelExportBackfill(db, orgId, current.id)
      if (from) await requestExportBackfill(db, orgId, current.id, from)
      return done('Export destination changed.', {
        destination: read.input.name,
        ...(from ? { backfillFrom: backfillFrom } : {}),
        ...(input.stopBackfill ? { backfill: 'stopped' } : {}),
      })
    },
  },
  {
    name: 'test_export',
    needs: [['settings', 'write']],
    title: 'Test a continuous export destination',
    description:
      'Sends a test to a saved destination (a POST to the webhook, a small octadash-test.txt file in the bucket) and says whether it went through, with the error when not.',
    input: z.object({
      destination: z.string().describe('Destination name or id, from list_exports.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      await requireManagerOf(orgId, userId)
      const destination = await oneDestination(orgId, input.destination)
      const failed = await testDestination(destination.type, savedConfig(destination))
      return {
        destination: destination.name,
        delivered: failed === null,
        ...(failed ? { error: failed } : {}),
      }
    },
  },
  {
    name: 'delete_export',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    title: 'Delete a continuous export destination',
    description:
      'Stops a destination for good: nothing more is sent to it. What it already received stays there. This cannot be undone; to stop for a while, update_export with enabled false.',
    input: z.object({
      destination: z.string().describe('Destination name or id, from list_exports.'),
    }),
    deletes: true,
    async run(input, { orgId, userId }) {
      await requireManagerOf(orgId, userId)
      const destination = await oneDestination(orgId, input.destination)
      await deleteExportDestination(services().db, orgId, destination.id)
      return { deleted: destination.name }
    },
  },
]

export const ACCOUNT_TOOLS: Tool[] = [
  ...EXPORT_TOOLS,
  {
    name: 'panel_page',
    needs: [],
    title: 'Where to do it in the panel',
    description: `The panel page for what only a person does there, because it takes a secret or makes an account: ${Object.entries(
      PANEL_PAGES,
    )
      .map(([key, what]) => `${key} (${what})`)
      .join(
        ' ',
      )} Give the person the link and what to paste; never ask for the secret in the chat. Then check with the list tools that it worked.`,
    input: z.object({
      page: z.enum(Object.keys(PANEL_PAGES) as [keyof typeof PANEL_PAGES]),
      product: z
        .string()
        .optional()
        .describe(
          'For source_maps: the product. For cost_keys and money_keys, optional: the product that uses the account right away; without it the account is connected for the organization, and then set_account_parts (costs) or use_money_connection (money) gives each product its part.',
        ),
    }),
    async run(input, { orgId }) {
      const which = input.page as keyof typeof PANEL_PAGES
      let path: string
      if (which === 'cost_keys' && !input.product) {
        path = '/settings/integrations/new'
      } else if (which === 'money_keys' && !input.product) {
        path = '/settings/integrations/new?area=money'
      } else if (which === 'money_keys' || which === 'cost_keys' || which === 'source_maps') {
        if (!input.product) throw new Error('Name the product.')
        const project = await oneProduct(orgId, String(input.product))
        path =
          which === 'source_maps'
            ? `/p/${project.slug}/errors/setup?maps=1`
            : which === 'money_keys'
              ? `/p/${project.slug}/money/setup`
              : `/p/${project.slug}/costs?dialog=connect`
      } else {
        path = {
          channels: '/settings/channels',
          members: '/settings/members',
          watcher: '/settings/watcher',
          backups: '/settings/storage',
          locations: '/settings/locations',
          tv: '/all',
          ai_apps: '/settings/api-tokens',
          data_export: '/settings/export',
          on_call: '/settings/on-call',
          integrations: '/settings/integrations',
          app_store_keys: '/settings/integrations',
          google_play_keys: '/settings/integrations',
          search_console_keys: '/settings/integrations',
          sso: '/settings/sso',
          ai_key: '/settings/ai',
        }[which]
      }
      return { url: page(path), what: PANEL_PAGES[which] }
    },
  },
  {
    name: 'uptime_locations',
    needs: [['settings', 'read']],
    title: 'Check locations',
    description:
      'The places that check every monitor of this Octadash: this server and each probe in another place, with when it last sent a check. With more than one place, a monitor is down only when enough of them agree (both of two, two of three, a majority from four). Adding one takes a token that is shown once: panel_page with locations gives the page.',
    input: z.object({}),
    async run() {
      const { db, clickhouse } = services()
      const [locations, seen] = await Promise.all([
        listUptimeLocations(db),
        locationsLastSeen(clickhouse).catch(() => new Map<string, Date>()),
      ])
      const now = Date.now()
      return {
        places: [
          { id: null, name: 'This server', sending: true },
          ...locations.map((l) => {
            const last = seen.get(l.id) ?? null
            return {
              id: l.id,
              name: l.name,
              tokenStartsWith: l.prefix,
              lastCheckAt: last?.toISOString() ?? null,
              sending: last !== null && now - last.getTime() < 5 * 60_000,
            }
          }),
        ],
        mustAgree: placesNeeded(locations.length + 1),
        add: page('/settings/locations'),
      }
    },
  },
  {
    name: 'export_data',
    needs: [],
    title: 'Export raw data',
    description: `The address that downloads the raw rows of one kind for one period, as CSV or one JSON object per line, streamed: ${Object.keys(EXPORT_KINDS).join(', ')}. Fetch it with this same token (Authorization: Bearer); the token needs read access to the kind's area. For the person, panelPage downloads the same in the browser.`,
    input: z.object({
      kind: z.enum(Object.keys(EXPORT_KINDS) as [keyof typeof EXPORT_KINDS]),
      product: z
        .string()
        .optional()
        .describe('Product slug or name, from list_products. Leave out for every product.'),
      from: z
        .string()
        .optional()
        .describe('First day, YYYY-MM-DD (or an ISO time). Default: 7 days before to.'),
      to: z
        .string()
        .optional()
        .describe('Last day, YYYY-MM-DD, counted whole (or an ISO time). Default: now.'),
      format: z
        .enum(['csv', 'ndjson'])
        .optional()
        .describe('csv (default, with a header) or ndjson.'),
    }),
    async run(input, { orgId, scopes }) {
      const kind = input.kind as keyof typeof EXPORT_KINDS
      const { needs } = EXPORT_KINDS[kind]
      if (!needs.some((resource) => allows(scopes, resource, 'read'))) {
        throw new Error(`This token needs read access to ${needs.join(' or ')} to export ${kind}.`)
      }
      const query = new URLSearchParams()
      if (input.product) query.set('product', (await oneProduct(orgId, String(input.product))).slug)
      for (const key of ['from', 'to', 'format'] as const) {
        if (input[key]) query.set(key, String(input[key]))
      }
      const search = query.size ? `?${query}` : ''
      return {
        url: page(`/api/v1/export/${kind}${search}`),
        headers: { authorization: 'Bearer <this token>' },
        panelPage: page(`/settings/export${search ? `${search}&kind=${kind}` : `?kind=${kind}`}`),
        columns: 'The first column is the product slug; the rest are the stored fields.',
      }
    },
  },
  {
    name: 'delete_uptime_location',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    title: 'Remove a check location',
    description:
      'Removes a place from uptime_locations (owners only). It stops counting at once and its probe is refused within a minute; its past checks stay. This server cannot be removed.',
    input: z.object({ id: z.uuid().describe('The place id, from uptime_locations.') }),
    writes: true,
    deletes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      if (!(await isOrgOwner(db, orgId, userId)))
        throw new Error('Only an owner removes check locations.')
      if (!(await deleteUptimeLocation(db, String(input.id))))
        throw new Error('No such place: see uptime_locations.')
      return done('Check location removed.')
    },
  },
  {
    name: 'ingest_usage',
    needs: [['sources', 'read']],
    title: 'Ingest usage and limits',
    description:
      "What the ingest took for the organization in a month (UTC) and what it refused with 429: items over a source's rate limit and over the monthly quota, overall and per source, plus the requests refused as invalid (400 or 413, invalidRequests), with each source's rate limit and the install's default, as Settings, Usage and limits shows. update_source changes a source's rate; set_item_quota the quota.",
    input: z.object({
      month: z
        .string()
        .regex(/^\d{4}-\d{2}$/)
        .optional()
        .describe('YYYY-MM, UTC. Default: this month.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const month = (input.month as string | undefined) ?? usageMonth(new Date())
      const [usage, quota, sources, products] = await Promise.all([
        readIngestUsage(orgId, month),
        getItemQuota(db, orgId),
        listOrgSources(db, orgId),
        listProjects(db, orgId),
      ])
      if (!usage) throw new Error('The counts are not available right now (Valkey did not answer).')
      return {
        month,
        items: usage.items,
        monthlyQuota: quota,
        refused: { overRate: usage.refused.rate_limited, overQuota: usage.refused.over_quota },
        leftOutByRules: usage.leftOut,
        invalidRequests: usage.invalid,
        defaultRateLimit: usage.defaultRate,
        sources: sources.map((source) => {
          const counts = usage.bySource[source.id]
          return {
            product: slugOf(products, source.project_id),
            source: source.name,
            items: counts?.items ?? 0,
            refused: { overRate: counts?.rate_limited ?? 0, overQuota: counts?.over_quota ?? 0 },
            leftOutByRules: { dropped: counts?.dropped ?? 0, sampled: counts?.sampled ?? 0 },
            invalidRequests: counts?.invalid ?? 0,
            rateLimit: source.rate_limit,
            rules: source.ingest_rules,
          }
        }),
        page: page('/settings/usage'),
      }
    },
  },
  {
    name: 'set_item_quota',
    needs: [['settings', 'write']],
    title: 'Set the monthly item quota',
    description:
      'Owners only: the items a month (UTC) the organization takes; past it the ingest answers 429 until the month turns. null removes the quota. An item is an event, error, log line, span or metric point; uptime checks and heartbeats do not count.',
    input: z.object({
      quota: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      if (!(await isOrgOwner(db, orgId, userId)))
        throw new Error('Only an owner changes the quota.')
      await setItemQuota(db, orgId, (input.quota as number | null) ?? null)
      return { monthlyQuota: input.quota ?? null }
    },
  },
  {
    name: 'watcher_status',
    needs: [],
    title: 'Outside watcher',
    description:
      'Whether this Octadash has an outside watcher (the service it pings every minute, so someone hears when Octadash itself goes down) and whether the last ping worked, as Settings, Outside watcher shows. When it is not set, panel_page with watcher gives the page to set it up.',
    input: z.object({}),
    async run() {
      const watcher = await getWatcher(services().db)
      if (!watcher?.watcher_url) return { configured: false, setUp: page('/settings/watcher') }
      return {
        configured: true,
        status: watcher.watcher_status === 'unknown' ? 'waiting' : watcher.watcher_status,
        lastPingAt: watcher.watcher_checked_at?.toISOString() ?? null,
        ...(watcher.watcher_status === 'failing' ? { error: watcher.watcher_error } : {}),
      }
    },
  },
  {
    name: 'backups',
    needs: [],
    title: 'Backups',
    description:
      'The backups and checks this install ran, newest first, as Settings, File storage, Backups shows: kind (backup or verify), backup id, when it started and finished, result (ok, failed, running, or stopped when it never finished), the sizes of a backup (Postgres and ClickHouse bytes, files; clickhouseBase when its ClickHouse copy holds only what changed since that full backup), what a check read back (tables), trigger "schedule" for the ones the worker made on its own, and the error of one that failed. Also the daily schedule (time, time zone, verify; null when off) and its state: ok, running, waiting, failed or late (no backup in the 2 hours after the moment), with the next moment. Owners only. set_backup_schedule turns the schedule on or off. destination: the bucket chosen in the panel (endpoint, bucket, region, folder, key id; never the secret), or chosenIn "server" when the server\'s OCTADASH_BACKUP_* settings (or the file storage) say; each backup\'s detail.target is where it went. To choose or change the bucket, panel_page backups: its keys are typed there, never in the chat.',
    input: z.object({}),
    async run(_input, { orgId, userId }) {
      const { db } = services()
      if (!(await isOrgOwner(db, orgId, userId))) throw new Error('Only an owner sees the backups.')
      const { schedule, target, runs, health } = await loadBackups(20)
      const now = Date.now()
      return {
        destination: target
          ? {
              chosenIn: 'panel',
              endpoint: target.endpoint,
              bucket: target.bucket,
              region: target.region,
              folder: target.prefix,
              accessKeyId: target.accessKeyId,
            }
          : {
              chosenIn: 'server',
              note: 'Where the OCTADASH_BACKUP_* settings of the server say, else the file storage. Each run detail has target, the bucket it went to. To choose a bucket in the panel: panel_page backups.',
            },
        schedule: schedule
          ? { time: schedule.time, timeZone: schedule.timeZone, verify: schedule.verify }
          : null,
        ...(health.state === 'off'
          ? {}
          : {
              state: health.state,
              moment: health.slot.toISOString(),
              next: health.next.toISOString(),
              ...(health.error ? { error: health.error } : {}),
            }),
        runs: runs.map((r) => ({
          kind: r.kind,
          backup: r.backupId,
          started: r.startedAt.toISOString(),
          finished: r.finishedAt?.toISOString() ?? null,
          result: runResult(r, now),
          detail: r.detail,
          ...(r.error ? { error: r.error } : {}),
          version: r.version,
        })),
        ...(runs.length === 0 && !schedule
          ? {
              setup:
                'No backup recorded yet. Turn on the daily backup with set_backup_schedule (the worker makes it), or run "octadash backup --verify" on the server: https://docs.octadash.com/self-hosting/backups',
            }
          : {}),
      }
    },
  },
  {
    name: 'set_backup_schedule',
    needs: [['settings', 'write']],
    title: 'Set the daily backup',
    description:
      "Owners only: the worker backs up Postgres, ClickHouse and the files once a day at time (HH:MM, in the organization time zone) and, with verify (default true), checks the backup reads back right after; on: false turns it off. The schedule is the whole install's, as in Settings, File storage. Backups go to the bucket chosen in the panel (panel_page backups), else where the OCTADASH_BACKUP_* settings (or the file storage) say; a run that fails or does not happen shows on the owners' strip. A moment that already passed today waits until tomorrow.",
    input: z.object({
      on: z.boolean(),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional()
        .describe('HH:MM, 24 hours. Needed when on is true.'),
      verify: z.boolean().optional(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      if (!(await isOrgOwner(db, orgId, userId)))
        throw new Error('Only an owner changes the backups.')
      if (!input.on) {
        await setBackupSchedule(db, null)
        return { schedule: null }
      }
      const time = input.time as string | undefined
      if (!time) throw new Error('Give the time, HH:MM.')
      const { timeZone } = await getOrganizationSettings(db, orgId)
      const schedule = await setBackupSchedule(db, {
        time,
        timeZone,
        verify: (input.verify as boolean | undefined) ?? true,
      })
      const { health } = await loadBackups(1)
      return {
        schedule: schedule
          ? { time: schedule.time, timeZone: schedule.timeZone, verify: schedule.verify }
          : null,
        ...(health.state === 'off' ? {} : { next: health.next.toISOString() }),
      }
    },
  },
  {
    name: 'list_money_connections',
    needs: [['money', 'read']],
    title: 'Money connections',
    description:
      "The payment accounts of the organization (Stripe, Asaas, AbacatePay, Paddle, RevenueCat): name, gateway, the last 4 characters of the key, status (no_product: no product uses it, so nothing is read), the account's page in the panel, and which products take payments from each and by which rule. App Store sales come from the App Store Connect account, listed apart in appStore with the products it brings money to; app_store has its vendor numbers.",
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [all, links, projects] = await Promise.all([
        listConnections(db, orgId),
        listConnectionProjects(db, orgId),
        listProjects(db, orgId),
      ])
      return {
        connections: all.filter(isMoney).map((c) => ({
          id: c.id,
          name: c.name,
          gateway: c.integration,
          keyEndsWith: c.key_hint,
          status: links.some((l) => l.connectionId === c.id) ? c.status : 'no_product',
          page: page(`/settings/integrations/${c.id}`),
          ...(c.last_error ? { lastError: c.last_error } : {}),
          products: links
            .filter((l) => l.connectionId === c.id)
            .map((l) => ({ product: slugOf(projects, l.projectId), rule: l.rule })),
        })),
        appStore: all
          .filter((c) => c.integration === APP_STORE_GATEWAY)
          .map((c) => ({
            id: c.id,
            name: c.name,
            page: page(`/settings/integrations/${c.id}`),
            products: links
              .filter((l) => l.connectionId === c.id)
              .map((l) => ({ product: slugOf(projects, l.projectId), rule: l.rule })),
          })),
      }
    },
  },
  {
    name: 'money_account_choices',
    needs: [['money', 'read']],
    title: 'What a payment account can be split by',
    description:
      'What a product can pick on a payment account, read from the gateway with the key: its products (ids for the products rule) and, for RevenueCat, its apps (ids for the apps rule, one per store and app of the project). The same lists the panel shows when a product picks its rule.',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_money_connections.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'money')
      const choices = await moneyChoices(connection, { products: true })
      return {
        connection: connection.name,
        gateway: connection.integration,
        products: choices.products ?? 'not available: the gateway did not answer or lists none',
        ...(moneyGateway(connection.integration)?.apps
          ? { apps: choices.apps ?? 'not available: the gateway did not answer' }
          : {}),
      }
    },
  },
  {
    name: 'use_money_connection',
    needs: [['money', 'write']],
    title: 'Take payments from a connection',
    description:
      'Makes a product take its payments from a connected account by a rule, or changes its rule ("Use it here too" and "Save" in the panel). The account is read again from the start, so stored payments move to the product they now belong to; the numbers fill again in a few minutes.',
    input: z.object({
      product: oneProductInput,
      connection: z.string().describe('Connection name or id, from list_money_connections.'),
      rule: ruleInput,
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const connection = await oneConnection(orgId, input.connection, 'money')
      const rule = ruleOf(input.rule)
      const links = await listConnectionProjects(db, orgId)
      if (rule.mode === 'all') {
        const other = links.find(
          (l) =>
            l.connectionId === connection.id && l.projectId !== project.id && l.rule.mode === 'all',
        )
        if (other) {
          const name = slugOf(await listProjects(db, orgId), other.projectId)
          throw new Error(
            `${name} already takes all of this account. Pick products or metadata for ${project.slug}.`,
          )
        }
      }
      const current = links.find(
        (l) => l.connectionId === connection.id && l.projectId === project.id,
      )
      if (current && sameRule(current.rule, rule))
        return { product: project.slug, connection: connection.name, rule, changed: false }
      await setConnectionProject(db, orgId, connection.id, project.id, rule)
      // A changed rule can leave stored payments matching nothing: clear before reading again.
      if (current) await deleteConnectionData(clickhouse, orgId, connection.id)
      await markConnection(db, connection.id, { status: 'importing', importedAt: null })
      await setProjectArea(db, orgId, project.id, 'money', 'set_up')
      return { product: project.slug, connection: connection.name, rule, changed: true }
    },
  },
  {
    name: 'stop_money_connection',
    needs: [['money', 'write']],
    title: 'Stop using a payment account for a product',
    description:
      '"Stop using here": the product stops taking payments from the account, and the payments read for it leave its numbers. The account stays, for the other products or a product later; remove_money_connection deletes it.',
    input: z.object({
      product: oneProductInput,
      connection: z.string().describe('Connection name or id, from list_money_connections.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const connection = await oneConnection(orgId, input.connection, 'money')
      await removeConnectionProject(db, orgId, connection.id, project.id)
      // Read again from the start, so what this product had goes with it.
      await deleteConnectionData(clickhouse, orgId, connection.id)
      await markConnection(db, connection.id, { status: 'importing', importedAt: null })
      const all = await listConnectionProjects(db, orgId)
      if (!all.some((p) => p.projectId === project.id))
        await setProjectArea(db, orgId, project.id, 'money', null)
      return {
        product: project.slug,
        connection: connection.name,
        productsLeft: all.filter((p) => p.connectionId === connection.id).length,
      }
    },
  },
  {
    name: 'rename_money_connection',
    needs: [['money', 'write']],
    title: 'Rename a payment account',
    description:
      'Its own name, to tell two accounts of one gateway apart (such as Main and Marketplace).',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_money_connections.'),
      name: z.string().trim().min(1).max(80),
    }),
    writes: true,
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'money')
      await updateConnection(services().db, orgId, connection.id, { name: String(input.name) })
      return { connection: { id: connection.id, name: String(input.name) } }
    },
  },
  {
    name: 'remove_money_connection',
    needs: [
      ['money', 'write'],
      ['money', 'delete'],
    ],
    title: 'Remove a payment account',
    description:
      '"Remove account": deletes the account with every payment and subscription read from it, for every product it served. Nothing changes at the gateway. Cannot be undone: confirm with the person first.',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_money_connections.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'money')
      await removeAccount(orgId, connection)
      return { removed: connection.name }
    },
  },
  {
    name: 'list_cost_connections',
    needs: [['costs', 'read']],
    title: 'Cost connections',
    description:
      "Where costs come from: providers read with a key (OpenAI, Anthropic...) and fixed bills typed in, with how each is split (equal, traffic or percent), which products take part and by which tags, the provider's tags by name to pick from (its projects, workspaces or keys, for share_cost), this month's spend no product takes (withoutProductThisMonth: it counts in no product's cost until share_cost gives it one), and each product's monthly budget.",
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [all, shares, bills, budgets, projects, settings] = await Promise.all([
        listConnections(db, orgId),
        listCostShares(db, orgId),
        listFixedCosts(db, orgId),
        listCostBudgets(db, orgId),
        listProjects(db, orgId),
        getOrganizationSettings(db, orgId),
      ])
      const costs = all.filter(isCost)
      const [named, summaries] = await Promise.all([
        tagsByConnection(costs.filter((c) => c.integration !== 'fixed')),
        loadAccounts(orgId),
      ])
      const waiting = new Map(summaries.map((a) => [a.id, a.unassigned]))
      return {
        connections: costs.map((c) => {
          const bill = bills.find((b) => b.connectionId === c.id)
          const tags = named.get(c.id)
          return {
            id: c.id,
            name: c.name,
            provider: c.integration,
            ...(c.integration === 'fixed' ? {} : { keyEndsWith: c.key_hint }),
            ...(tags ? { tagsToPick: tags } : {}),
            status: c.status,
            split: c.split,
            ...(waiting.get(c.id)?.length
              ? {
                  withoutProductThisMonth: (waiting.get(c.id) ?? []).map((a) => ({
                    amount: major(a.amount, a.currency),
                    currency: a.currency,
                  })),
                }
              : {}),
            ...(bill
              ? {
                  bill: {
                    amount: major(bill.amount, bill.currency),
                    currency: bill.currency,
                    every: bill.every,
                    startsOn: bill.startsOn,
                  },
                }
              : {}),
            products: shares
              .filter((s) => s.connectionId === c.id)
              .map((s) => ({
                product: slugOf(projects, s.projectId),
                tags: s.tags,
                sharesTheRest: s.rest,
                ...(s.percent !== null ? { percent: s.percent } : {}),
              })),
          }
        }),
        budgets: budgets.map((b) => ({
          product: slugOf(projects, b.projectId),
          amount: major(b.amount, settings.currency),
          currency: settings.currency,
          warnAtPercent: b.warn,
        })),
      }
    },
  },
  {
    name: 'add_fixed_cost',
    needs: [['costs', 'write']],
    title: 'Add a fixed bill',
    description:
      'A cost with no key to read, typed in: a server, a tool, a subscription. Its amount, currency, every month or year, and since when. With a product, that product takes all of it; others join later through share_cost or set_account_parts. Without one, it counts for no product until set_account_parts says who shares it.',
    input: z.object({
      product: oneProductInput.optional(),
      name: z.string().trim().min(1).max(80).describe('Such as "Hetzner server".'),
      amount: z.string().describe('In the currency, as typed: "49.90".'),
      currency: z.string().length(3).describe('Such as USD, EUR, BRL.'),
      every: z.enum(['month', 'year']),
      starts_on: z.string().describe('YYYY-MM-DD'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const currency = String(input.currency).toUpperCase()
      if (!isCurrency(currency)) throw new Error(`Unknown currency ${currency}.`)
      const amount = minorUnits(input.amount, currency)
      const startsOn = String(input.starts_on)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(Date.parse(startsOn)))
        throw new Error('starts_on is a date: YYYY-MM-DD.')
      const connection = await createConnection(db, orgId, randomUUID(), {
        integration: 'fixed',
        name: String(input.name),
        secrets: '{}',
        keyHint: '',
        webhookToken: randomBytes(16).toString('hex'),
      })
      await markConnection(db, connection.id, { status: 'ok' })
      await saveFixedCost(db, orgId, {
        connectionId: connection.id,
        amount,
        currency,
        every: input.every as 'month' | 'year',
        startsOn,
      })
      await applyAccountParts(
        orgId,
        connection.id,
        'equal',
        project ? [{ projectId: project.id, tags: [], rest: true, percent: null }] : [],
      )
      return {
        product: project?.slug ?? null,
        connection: { id: connection.id, name: connection.name },
      }
    },
  },
  {
    name: 'update_fixed_cost',
    needs: [['costs', 'write']],
    title: 'Change a fixed bill',
    description:
      'Changes a fixed bill\'s name, amount, currency, how often or since when ("Change the bill"). What is left out stays.',
    input: z.object({
      connection: z.string().describe('The bill name or id, from list_cost_connections.'),
      name: z.string().trim().min(1).max(80).optional(),
      amount: z.string().optional(),
      currency: z.string().length(3).optional(),
      every: z.enum(['month', 'year']).optional(),
      starts_on: z.string().optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const connection = await oneConnection(orgId, input.connection, 'costs')
      if (connection.integration !== 'fixed')
        throw new Error(`${connection.name} is not a fixed bill.`)
      const bill = (await listFixedCosts(db, orgId)).find((b) => b.connectionId === connection.id)
      if (!bill) throw new Error('No bill saved for it.')
      const currency = input.currency ? String(input.currency).toUpperCase() : bill.currency
      if (!isCurrency(currency)) throw new Error(`Unknown currency ${currency}.`)
      const startsOn = input.starts_on ? String(input.starts_on) : bill.startsOn
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(Date.parse(startsOn)))
        throw new Error('starts_on is a date: YYYY-MM-DD.')
      const next = {
        connectionId: connection.id,
        amount: input.amount ? minorUnits(input.amount, currency) : bill.amount,
        currency,
        every: (input.every as 'month' | 'year' | undefined) ?? bill.every,
        startsOn,
      }
      if (input.name && input.name !== connection.name)
        await updateConnection(db, orgId, connection.id, { name: String(input.name) })
      await saveFixedCost(db, orgId, next)
      return {
        connection: input.name ?? connection.name,
        amount: major(next.amount, currency),
        currency,
        every: next.every,
        startsOn,
      }
    },
  },
  {
    name: 'share_cost',
    needs: [['costs', 'write']],
    title: "Set a product's part of a cost",
    description:
      'Which part of a cost connection a product takes ("Use it here too" and "Save"): the provider tags (projects, workspaces) that are its own, whether it also shares the rest, and how the rest is split among the products that share it (equal, by traffic, or by percent; the split is the connection\'s, for every product). Holds from today on.',
    input: z.object({
      product: oneProductInput,
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
      tags: z.array(z.string()).optional().describe("Provider tags that are only this product's."),
      shares_the_rest: z.boolean().optional().describe('Default true.'),
      split: z.enum(SPLIT_MODES as [CostSplit, ...CostSplit[]]).optional(),
      percent: z.number().min(0).max(100).optional().describe('With split percent: its part.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const connection = await oneConnection(orgId, input.connection, 'costs')
      const tags = [
        ...new Set(((input.tags as string[]) ?? []).map((t) => t.trim()).filter(Boolean)),
      ].slice(0, 200)
      const taken = (await listCostShares(db, orgId)).find(
        (s) =>
          s.connectionId === connection.id &&
          s.projectId !== project.id &&
          s.tags.some((tag) => tags.includes(tag)),
      )
      if (taken) {
        const other = slugOf(await listProjects(db, orgId), taken.projectId)
        throw new Error(`A tag given is already ${other}'s.`)
      }
      const split = (input.split as CostSplit | undefined) ?? (connection.split as CostSplit)
      const share = {
        tags,
        rest: input.shares_the_rest === undefined ? true : Boolean(input.shares_the_rest),
        percent: input.percent === undefined ? null : Number(input.percent),
      }
      await setConnectionSplit(db, orgId, connection.id, split)
      await setCostShare(db, orgId, connection.id, project.id, share)
      await recordCostSplit(db, orgId, connection.id)
      await setProjectArea(db, orgId, project.id, 'costs', 'set_up')
      return { product: project.slug, connection: connection.name, split, ...share }
    },
  },
  {
    name: 'stop_cost_connection',
    needs: [['costs', 'write']],
    title: 'Stop using a cost for a product',
    description:
      '"Stop using here": the product leaves the cost connection and stops counting any part of it. The account stays, with the other products\' parts; remove_cost_connection deletes it.',
    input: z.object({
      product: oneProductInput,
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const connection = await oneConnection(orgId, input.connection, 'costs')
      await removeCostShare(db, orgId, connection.id, project.id)
      await recordCostSplit(db, orgId, connection.id)
      const shares = await listCostShares(db, orgId)
      if (!shares.some((s) => s.projectId === project.id))
        await setProjectArea(db, orgId, project.id, 'costs', null)
      return { product: project.slug, connection: connection.name }
    },
  },
  {
    name: 'account_parts',
    needs: [['costs', 'read']],
    title: 'Every part of a cost account',
    description:
      "One cost account seen whole, as its page in Integrations shows it: each project or key the provider lists (a key sits under its project), what it spent this month, the product that takes it (or the product it reaches through its project), a product whose name it carries as a suggestion, and the rest: this month's spend no product takes, who shares it and how. Spend without a product counts for no product. A suggestion is never applied on its own: confirm with the person, then set_account_parts.",
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'costs')
      const account = await loadAccountParts(orgId, connection.id)
      if (!account) throw new Error('No such connection.')
      const slug = (id: string | null) =>
        id ? (account.products.find((p) => p.id === id)?.slug ?? null) : null
      const amounts = (list: { amount: number; currency: string }[]) =>
        list.map((a) => ({ amount: major(a.amount, a.currency), currency: a.currency }))
      return {
        connection: { id: connection.id, name: account.label },
        month: account.month,
        ...(account.provider
          ? {
              providerListed: account.listed,
              rows: account.rows.map((r) => ({
                id: r.id,
                name: r.name,
                ...(r.parent ? { project: r.parent } : {}),
                spentThisMonth: amounts(r.spend),
                product: slug(r.owner),
                ...(r.inherited ? { throughItsProject: slug(r.inherited) } : {}),
                ...(r.suggestion ? { suggestion: slug(r.suggestion) } : {}),
                ...(r.gone ? { goneAtProvider: true } : {}),
              })),
              restThisMonth: amounts(account.rest),
            }
          : { bill: account.bill }),
        restSharedBy: account.restProducts.map((r) => ({
          product: slug(r.projectId),
          ...(r.percent !== null ? { percent: r.percent } : {}),
        })),
        split: account.split,
      }
    },
  },
  {
    name: 'set_account_parts',
    needs: [['costs', 'write']],
    title: "Set the products' parts of a cost account",
    description:
      'Changes several parts of one cost account at once, as Save on its page: which product takes each project or key (product null gives it back to the rest; a key with no product of its own follows its project), and who shares the rest and how. What is left out stays as it is. Holds from today on; past days keep the parts they had.',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
      owners: z
        .array(
          z.object({
            row: z.string().describe('A row id from account_parts: a project, or project/key.'),
            product: z.string().nullable().describe('Product slug or name; null for none.'),
          }),
        )
        .max(500)
        .optional(),
      rest: z
        .object({
          products: z
            .array(z.string())
            .describe('The products that share the rest; empty: it counts for no product.'),
          split: z.enum(SPLIT_MODES as [CostSplit, ...CostSplit[]]).optional(),
          percents: z
            .record(z.string(), z.number().min(0).max(100))
            .optional()
            .describe('With split percent: product slug to its percent.'),
        })
        .optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const connection = await oneConnection(orgId, input.connection, 'costs')
      const [projects, shares] = await Promise.all([
        listProjects(db, orgId),
        listCostShares(db, orgId),
      ])
      const productId = async (chosen: string) => (await oneProduct(orgId, chosen)).id
      const mine = shares.filter((s) => s.connectionId === connection.id)
      const owner = new Map<string, string>()
      for (const s of mine) for (const tag of s.tags) owner.set(tag, s.projectId)
      for (const o of (input.owners as { row: string; product: string | null }[]) ?? []) {
        const row = String(o.row).trim()
        if (!row) continue
        if (o.product === null || o.product === '') owner.delete(row)
        else owner.set(row, await productId(String(o.product)))
      }
      const restInput = input.rest as
        | { products: string[]; split?: CostSplit; percents?: Record<string, number> }
        | undefined
      const split = restInput?.split ?? (connection.split as CostSplit)
      const restOf = new Map<string, number | null>()
      if (restInput) {
        for (const chosen of restInput.products) restOf.set(await productId(chosen), null)
        for (const [chosen, percent] of Object.entries(restInput.percents ?? {})) {
          const id = await productId(chosen)
          if (!restOf.has(id))
            throw new Error(`${chosen} has a percent but does not share the rest.`)
          restOf.set(id, percent)
        }
      } else for (const s of mine) if (s.rest) restOf.set(s.projectId, s.percent)
      const ids = new Set([...owner.values(), ...restOf.keys()])
      const next = [...ids].map((projectId) => ({
        projectId,
        tags: [...owner].filter(([, p]) => p === projectId).map(([tag]) => tag),
        rest: restOf.has(projectId),
        percent: split === 'percent' ? (restOf.get(projectId) ?? null) : null,
      }))
      await applyAccountParts(orgId, connection.id, split, next)
      return {
        connection: connection.name,
        split,
        products: next.map((s) => ({
          product: slugOf(projects, s.projectId),
          rows: s.tags,
          sharesTheRest: s.rest,
          ...(s.percent !== null ? { percent: s.percent } : {}),
        })),
      }
    },
  },
  {
    name: 'rename_cost_connection',
    needs: [['costs', 'write']],
    title: 'Rename a cost account',
    description:
      'Its own name, to tell two accounts of one provider apart (such as Main and Clients).',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
      name: z.string().trim().min(1).max(80),
    }),
    writes: true,
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'costs')
      await updateConnection(services().db, orgId, connection.id, { name: String(input.name) })
      return { connection: { id: connection.id, name: String(input.name) } }
    },
  },
  {
    name: 'remove_cost_connection',
    needs: [
      ['costs', 'write'],
      ['costs', 'delete'],
    ],
    title: 'Remove a cost account',
    description:
      '"Remove account": deletes the account with every cost read from it, for every product it served. Nothing changes at the provider. Cannot be undone: confirm with the person first.',
    input: z.object({
      connection: z.string().describe('Connection name or id, from list_cost_connections.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection, 'costs')
      await removeAccount(orgId, connection)
      return { removed: connection.name }
    },
  },
  {
    name: 'set_cost_budget',
    needs: [['costs', 'write']],
    title: "Set a product's monthly budget",
    description:
      "A product's monthly budget in the organization's currency, and the percent at which the forecast warns (default 80). amount null clears it.",
    input: z.object({
      product: oneProductInput,
      amount: z.string().nullable().describe('As typed: "500". null clears the budget.'),
      warn_at_percent: z.number().int().min(1).max(100).optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      if (input.amount === null || input.amount === '') {
        await setCostBudget(db, orgId, project.id, null)
        return { product: project.slug, budget: null }
      }
      const { currency } = await getOrganizationSettings(db, orgId)
      const amount = minorUnits(input.amount, currency)
      const warn = Number(input.warn_at_percent ?? 80)
      await setCostBudget(db, orgId, project.id, { amount, warn })
      return {
        product: project.slug,
        budget: major(amount, currency),
        currency,
        warnAtPercent: warn,
      }
    },
  },
  {
    name: 'list_usage_prices',
    needs: [['costs', 'read']],
    title: 'Prices and free tiers',
    description:
      'The prices and free tiers set for the costs apps report with $cost: per provider and item, the price of one unit (for uses sent without an amount), the units and the credit free each period, the day a period starts, the products sharing the provider account (empty: every product) and every earlier version. Octadash never guesses these: they come from the person or an AI app reading the provider price list. Costs (the costs tool, usage.freeTiers) says how much of each free tier this period used.',
    input: z.object({
      product: oneProductInput.optional().describe('Only the prices that cover this product.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const [prices, projects] = await Promise.all([
        listUsagePrices(db, orgId),
        listProjects(db, orgId),
      ])
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      return {
        prices: prices
          .filter((p) => !project || p.products.length === 0 || p.products.includes(project.id))
          .map((p) => usagePriceOut(p, projects)),
      }
    },
  },
  {
    name: 'set_usage_price',
    needs: [['costs', 'write']],
    title: 'Set a price and free tier',
    description:
      "Creates or changes the price and free tier of one provider's item, from the provider's price list (never guess a number: read the provider's pricing page, or ask). The app keeps sending $cost events; uses it sends without $cost_amount take unit_price, and the free units and credit are taken off what every product sharing the provider account used, from the first use of each period. A change holds for the whole current period on; closed periods keep their terms. Give id to change one from list_usage_prices; without it, a provider and item that already have a price for these products is an error.",
    input: z.object({
      id: z.string().optional().describe('The price to change, from list_usage_prices.'),
      provider: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .describe('As the app sends it in $cost_provider: "Google Maps". Case does not matter.'),
      item: z
        .string()
        .trim()
        .max(200)
        .default('')
        .describe(
          'As the app sends it in $cost_item: the SKU or API ("Dynamic Maps"). Empty: every item of the provider with no price of its own.',
        ),
      products: z
        .array(z.string())
        .optional()
        .describe(
          'Products (slugs or names) that share this provider account, and so one free tier. Omitted or empty: every product.',
        ),
      unit_price: z
        .string()
        .nullable()
        .optional()
        .describe(
          'What one unit costs at list price, as text, never rounded: "0.007". null or omitted: only the amounts the app sends count.',
        ),
      currency: z.string().length(3).default('USD').describe('ISO 4217 of the prices: USD, BRL.'),
      free_quantity: z
        .string()
        .nullable()
        .optional()
        .describe('Units free each period, as text: "10000". null: none.'),
      free_amount: z
        .string()
        .nullable()
        .optional()
        .describe('Credit free each period in currency, as text: "200". null: none.'),
      reset_day: z
        .number()
        .int()
        .min(1)
        .max(28)
        .default(1)
        .describe('Day of the month a period starts: 1 for calendar months, or the billing day.'),
      warn_at_percent: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(80)
        .describe('Percent of the free tier at which the "Free tier" alert warns.'),
      account: z
        .string()
        .trim()
        .max(80)
        .default('')
        .describe('Optional name of the provider account, to tell two accounts apart.'),
      from: z
        .string()
        .optional()
        .describe(
          'YYYY-MM-DD: when these terms started, for a price that changed in the past. Default today; the terms hold from the start of the period that day falls in.',
        ),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const [projects, prices, settings] = await Promise.all([
        listProjects(db, orgId),
        listUsagePrices(db, orgId),
        getOrganizationSettings(db, orgId),
      ])
      const chosen = (input.products as string[] | undefined) ?? []
      const products: string[] = []
      for (const name of chosen) products.push((await oneProduct(orgId, name)).id)
      const id = input.id ? String(input.id) : undefined
      if (id && !prices.some((p) => p.id === id)) throw new Error('No such price.')
      const from = input.from ? String(input.from) : dayIn(new Date(), settings.timeZone)
      if (!isDay(from)) throw new Error('from is a day, YYYY-MM-DD.')
      const typed = (v: unknown) => (v === undefined ? null : v)
      const terms = usagePriceInputOf({
        provider: input.provider,
        item: input.item,
        account: input.account,
        products,
        unitPrice: typed(input.unit_price),
        currency: input.currency,
        freeQuantity: typed(input.free_quantity),
        freeAmount: typed(input.free_amount),
        resetDay: input.reset_day,
        warn: input.warn_at_percent,
      })
      const wrong = checkUsagePrice(terms, prices, id)
      if (wrong) throw new Error(USAGE_PRICE_PROBLEMS[wrong])
      const saved = await saveUsagePrice(db, orgId, terms, { id, from })
      if (!saved) throw new Error('No such price.')
      const price = (await listUsagePrices(db, orgId)).find((p) => p.id === saved)
      return price ? usagePriceOut(price, projects) : { id: saved }
    },
  },
  {
    name: 'delete_usage_price',
    needs: [
      ['costs', 'write'],
      ['costs', 'delete'],
    ],
    title: 'Delete a price and free tier',
    description:
      'Deletes a price and free tier with its history: the uses count at the amounts the apps sent again, and uses sent without an amount have no price. The uses stay. This cannot be undone.',
    input: z.object({ id: z.string().describe('The price id, from list_usage_prices.') }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const price = (await listUsagePrices(db, orgId)).find((p) => p.id === String(input.id))
      if (!price) throw new Error('No such price.')
      await deleteUsagePrice(db, orgId, price.id)
      return { deleted: { provider: price.provider, item: price.item } }
    },
  },
  {
    name: 'update_channel',
    needs: [['alerts', 'write']],
    title: 'Rename, turn on or off an alert channel',
    description:
      "Changes a channel's name, language of its messages, or turns it off and on. Its address and token stay; to change those, use panel_page channels.",
    input: z.object({
      channel: z.string().describe('Channel name or id, from list_channels.'),
      name: z.string().trim().min(1).max(80).optional(),
      language: z.enum(['en', 'pt-BR']).optional(),
      enabled: z.boolean().optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const channel = await oneChannel(orgId, input.channel)
      const updated = await updateChannel(db, orgId, channel.id, {
        name: input.name ? String(input.name) : channel.name,
        locale: (input.language as string | undefined) ?? channel.locale,
        config: channel.config as Record<string, unknown>,
        secrets: channel.secrets as Record<string, string>,
        enabled: input.enabled === undefined ? channel.enabled : Boolean(input.enabled),
      })
      if (!updated) throw new Error('No such channel.')
      return { channel: updated.name, language: updated.locale, enabled: updated.enabled }
    },
  },
  {
    name: 'test_channel',
    needs: [['alerts', 'write']],
    title: 'Send a test message',
    description: 'Sends a test message through a saved channel and says whether it went out.',
    input: z.object({ channel: z.string().describe('Channel name or id, from list_channels.') }),
    writes: true,
    async run(input, { orgId }) {
      const { db, env } = services()
      const found = await oneChannel(orgId, input.channel)
      const channel = await getChannel(db, orgId, found.id)
      const integration = channel && notifier(channel.integration)
      if (!channel || !integration) throw new Error('No such channel.')
      const config: Record<string, unknown> = { ...(channel.config as Record<string, unknown>) }
      for (const [key, value] of Object.entries(channel.secrets as Record<string, string>)) {
        config[key] = decryptSecret(value, env.OCTADASH_SECRET)
      }
      const parsed = integration.config.safeParse(config)
      if (!parsed.success) throw new Error('The channel is missing a field; fix it in the panel.')
      const result = await integration.test(parsed.data, {
        fetch,
        signal: AbortSignal.timeout(15_000),
      })
      return {
        channel: channel.name,
        sent: result.ok,
        ...(result.message ? { message: result.message } : {}),
      }
    },
  },
  {
    name: 'delete_channel',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete an alert channel',
    description:
      'Deletes a channel: alerts and the daily summary stop going to it. This cannot be undone.',
    input: z.object({ channel: z.string().describe('Channel name or id, from list_channels.') }),
    deletes: true,
    async run(input, { orgId }) {
      const channel = await oneChannel(orgId, input.channel)
      await deleteChannel(services().db, orgId, channel.id)
      return { deleted: channel.name }
    },
  },
  {
    name: 'organization',
    needs: [['settings', 'read']],
    title: 'The organization',
    description:
      "The organization's name, currency and time zone (used by Money, Costs, schedules and the daily summary), and its members with their roles (owner, admin, member, viewer) and the products each one sees: every product, or only the products and groups an owner or admin chose. Also whether two-step sign-in is required and how each member signs in with two steps (app code, passkey, Google or GitHub, or off); requiring it and resetting someone's are done by an owner in the panel.",
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [org, settings, members, limits, projects, groups, twoStepRequired] = await Promise.all(
        [
          db
            .selectFrom('auth_organization')
            .select('name')
            .where('id', '=', orgId)
            .executeTakeFirst(),
          getOrganizationSettings(db, orgId),
          listMembers(db, orgId),
          listMemberAccess(db, orgId),
          listProjects(db, orgId),
          listGroups(db, orgId),
          getRequireTwoFactor(db, orgId),
        ],
      )
      const strength = await signInStrength(members.map((m) => m.userId))
      const twoStep = (userId: string) => {
        const s = strength.get(userId)
        if (!s) return 'off'
        const ways = [
          s.twoFactor && 'app code',
          s.passkey && 'passkey',
          !s.twoFactor && !s.passkey && s.socialOnly && 'google or github',
        ].filter(Boolean)
        return ways.length ? ways.join(' and ') : 'off'
      }
      const sees = (userId: string, role: string) => {
        const limit = limits.get(userId)
        if (seesEverything(role) || !limit) return 'every product'
        return {
          groups: groups.filter((g) => limit.groupIds.includes(g.id)).map((g) => g.slug),
          products: projects.filter((p) => limit.projectIds.includes(p.id)).map((p) => p.slug),
        }
      }
      return {
        name: org?.name,
        currency: settings.currency,
        timeZone: settings.timeZone,
        twoStepRequired,
        members: members.map((m) => ({
          name: m.name,
          role: m.role,
          sees: sees(m.userId, m.role),
          twoStep: twoStep(m.userId),
        })),
        manageMembers: page('/settings/members'),
        twoStepSetting: page('/settings/general'),
      }
    },
  },
  {
    name: 'rename_organization',
    needs: [['settings', 'write']],
    title: 'Rename the organization',
    description: "Changes the organization's name. Its address in the panel stays.",
    input: z.object({ name: z.string().trim().min(1).max(80) }),
    writes: true,
    async run(input, { orgId }) {
      const name = String(input.name).trim()
      await services()
        .db.updateTable('auth_organization')
        .set({ name })
        .where('id', '=', orgId)
        .execute()
      return { name }
    },
  },
  {
    name: 'set_region',
    needs: [['settings', 'write']],
    title: 'Set currency and time zone',
    description:
      "The organization's currency (ISO code, such as BRL) and time zone (IANA, such as America/Sao_Paulo). What is left out stays.",
    input: z.object({
      currency: z.string().length(3).optional(),
      time_zone: z.string().optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const current = await getOrganizationSettings(db, orgId)
      const currency = input.currency ? String(input.currency).toUpperCase() : current.currency
      const timeZone = input.time_zone ? String(input.time_zone) : current.timeZone
      if (!isCurrency(currency)) throw new Error(`Unknown currency ${currency}.`)
      if (!isTimeZone(timeZone)) throw new Error(`Unknown time zone ${timeZone}.`)
      await saveOrganizationSettings(db, orgId, { currency, timeZone })
      return { currency, timeZone }
    },
  },
]

const USAGE_PRICE_PROBLEMS = {
  provider: 'Name the provider.',
  currency: 'currency is a three-letter code, such as USD.',
  nothing: 'Give unit_price, free_quantity or free_amount.',
  number: 'Numbers are zero or more, written as text: "0.007".',
  resetDay: 'reset_day is 1 to 28.',
  warn: 'warn_at_percent is 1 to 100.',
  conflict:
    'One of these products already has a price for this provider and item: change it with its id from list_usage_prices.',
} as const

/** A price as the MCP tools give it: numbers as the provider list has them, never rounded. */
function usagePriceOut(price: UsagePrice, projects: { id: string; slug: string }[]) {
  const terms = (v: UsagePrice['versions'][number]) => ({
    from: v.validFrom,
    unitPrice: v.unitPrice,
    currency: v.currency,
    freeQuantity: v.freeQuantity,
    freeAmount: v.freeAmount,
    resetDay: v.resetDay,
    warnAtPercent: v.warn,
  })
  const [current, ...earlier] = [...price.versions].reverse()
  return {
    id: price.id,
    provider: price.provider,
    item: price.item,
    account: price.account,
    products:
      price.products.length === 0
        ? 'every product'
        : price.products.map((id) => projects.find((p) => p.id === id)?.slug ?? id),
    terms: current ? terms(current) : null,
    earlier: earlier.map(terms),
  }
}
