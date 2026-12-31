import {
  AI_GROUPS,
  type AiGroup,
  type AreaId,
  addSourceArea,
  aiByGroup,
  aiCallPaths,
  aiLoops,
  aiModelUse,
  aiPerformance,
  aiPromptVersions,
  aiTools,
  allows,
  compileLogQuery,
  crashFreeRate,
  crashFreeSessions,
  createProject,
  createSource,
  currencyDigits,
  currentRunbook,
  eventBreakdown,
  eventProperties,
  filtersOf,
  getIssue,
  getOrganizationSettings,
  getOverviewCards,
  getTrace,
  hasPageScript,
  hasTrafficImports,
  issueAccounts,
  issueEvent,
  issueStats,
  isTraceId,
  listGoals,
  listGroups,
  listIssues,
  listKeyEvents,
  listOpenIncidents,
  listOrgMonitors,
  listOrgSources,
  listProjects,
  listSegments,
  listSignupEvents,
  listSources,
  listTraces,
  listUptimeLocations,
  logPatterns,
  METRIC_AGGS,
  metricCatalog,
  metricSeries,
  metricStep,
  monitorStats,
  northStarWeeks,
  outboundCalls,
  type PlaceCheck,
  parseLogQuery,
  placesNow,
  rateWebVital,
  releaseIssueCounts,
  releaseIssueIds,
  releaseStats,
  requestIdOf,
  SCRIPT_PLATFORMS,
  SOURCE_AREAS,
  searchLogs,
  sentryDsn,
  setOverviewCards,
  setProjectArea,
  signupsByProduct,
  sourceAreas,
  sourcesLastData,
  type TokenScopes,
  type TrafficEngagement,
  type TrafficFilter,
  type TrafficRow,
  traceEndpoints,
  trafficEngagement,
  trafficLists,
  trafficSummary,
  usageClients,
  usageEvents,
  usageTotals,
  WEB_VITAL_LIMITS,
  WEB_VITALS,
  type WebVital,
  webVitals,
} from '@octadash/db'
import { AI_PRICES_DATE } from '@octadash/integrations'
import {
  errorPlatformOf,
  errorSnippet,
  isErrorPlatform,
  isTrafficPlatform,
  LOG_SOURCE_PLATFORMS,
  logSnippet,
  logTabOf,
  openrouterBroadcast,
  tabOf,
  trafficSnippet,
  usageSnippet,
} from '@octadash/snippets'
import { z } from 'zod'
import type { McpTool } from '@/lib/mcp'
import { cleanCards, OVERVIEW_CARDS, shownCards } from '@/lib/overview-cards'
import { isDay, type PeriodChoice, type Preset } from '@/lib/period'
import { SOURCE_PLATFORMS } from '@/lib/sources'
import { waterfall } from '@/lib/traces'
import { withAudit } from './audit'
import { services } from './context'
import { APP_CALLS, loadCosts } from './costs'
import { payingCustomers } from './customers'
import { ACCOUNT_TOOLS } from './mcp-account-tools'
import { ACTION_TOOLS } from './mcp-action-tools'
import { AI_TOOLS } from './mcp-ai-tools'
import { CHART_TOOLS } from './mcp-chart-tools'
import { CONFIG_TOOLS } from './mcp-config-tools'
import { CUSTOMER_TOOLS } from './mcp-customer-tools'
import { DEPLOY_TOOLS } from './mcp-deploy-tools'
import { EMAIL_TOOLS } from './mcp-email-tools'
import { EXPENSE_TOOLS } from './mcp-expense-tools'
import { GOAL_TOOLS } from './mcp-goal-tools'
import { IMPORT_TOOLS } from './mcp-import-tools'
import { INFRA_TOOLS } from './mcp-infra-tools'
import { ONCALL_TOOLS } from './mcp-oncall-tools'
import { OPERATION_TOOLS } from './mcp-operation-tools'
import { PLAY_TOOLS } from './mcp-play-tools'
import { POSTMORTEM_TOOLS } from './mcp-postmortem-tools'
import { SEARCH_TOOLS } from './mcp-search-tools'
import { SETUP_TOOLS } from './mcp-setup-tools'
import {
  type McpContext,
  oneProduct,
  panelUrl,
  product,
  productsOf,
  slugOf,
  type Tool,
} from './mcp-shared'
import { SSO_TOOLS } from './mcp-sso-tools'
import { STATUS_TOOLS } from './mcp-status-tools'
import { STORE_TOOLS } from './mcp-store-tools'
import { TEAM_TOOLS } from './mcp-team-tools'
import { TRACKER_TOOLS } from './mcp-tracker-tools'
import { loadMoney } from './money'
import { loadMoneyBreakdown } from './money-breakdown'
import { loadMoneyCredits } from './money-credits'
import { loadMoneyDepth } from './money-depth'
import { loadOverview } from './overview'
import { levelLine, slaReport } from './sla'
import { loadStore } from './store'

type AiDetailBy = AiGroup | 'speed' | 'tools' | 'prompts' | 'loops'

/** The detail ai_usage gives with `by`: one grouping, the speed per model, tools, prompts or loops. */
async function aiDetailFor(
  clickhouse: Parameters<typeof aiByGroup>[0],
  scope: Parameters<typeof aiByGroup>[1],
  by: AiDetailBy | undefined,
) {
  if (!by) return null
  if (by === 'prompts')
    return { kind: 'prompts' as const, rows: await aiPromptVersions(clickhouse, scope, 50) }
  if (by === 'loops') return { kind: 'loops' as const, rows: await aiLoops(clickhouse, scope) }
  if (by === 'speed')
    return { kind: 'speed' as const, rows: await aiPerformance(clickhouse, scope) }
  if (by === 'tools') return { kind: 'tools' as const, rows: await aiTools(clickhouse, scope) }
  return { kind: 'group' as const, rows: await aiByGroup(clickhouse, scope, by, 50) }
}

/**
 * The tools of Octadash's MCP server, one set per area. Each reading tool
 * takes an optional product slug; without it, every product of the
 * organization. Every step of the roadmap adds its own here. The setup tools
 * (`writes`) only add a product or a source and read install code, for a
 * coding assistant putting Octadash in a project; only a setup token sees them.
 */

/** Already in percent, to one decimal. */
const oneDecimal = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
/** A day as the panel's range picker takes it. */
const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** The period a tool was asked for: a range of days when both ends are given, else the preset. */
function choiceOf(input: { period?: unknown; from?: unknown; to?: unknown }): PeriodChoice {
  const from = typeof input.from === 'string' ? input.from : undefined
  const to = typeof input.to === 'string' ? input.to : undefined
  if (isDay(from) && isDay(to)) {
    return from <= to ? { id: 'custom', from, to } : { id: 'custom', from: to, to: from }
  }
  return { id: input.period as Preset }
}

const pct = (value: number | null) => (value === null ? null : Math.round(value * 10_000) / 100)

const READ_AND_ADD_TOOLS: Tool[] = [
  {
    name: 'list_products',
    needs: [['products', 'read']],
    title: 'Products and groups',
    description:
      'The products of the organization (slug and name) and the saved groups of products. Other tools take a product slug.',
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [projects, groups] = await Promise.all([listProjects(db, orgId), listGroups(db, orgId)])
      return {
        products: projects.map((p) => ({ slug: p.slug, name: p.name })),
        groups: groups.map((g) => ({
          slug: g.slug,
          name: g.name,
          products: g.project_ids.map((id) => slugOf(projects, id)),
        })),
      }
    },
  },
  {
    name: 'overview',
    needs: [['products', 'read']],
    title: 'Overview numbers',
    description:
      'The numbers at the top of the Overview, for every product or one, over a period against the one before: uptime and products up now, emergencies started and open, median response time, open security findings, visitors, page views, sign-ups, active users, errors, errors in logs, revenue, MRR and how it moved, churn, costs, the AI part of costs and this month result (Result page). Each section is there only when some product in scope uses that area and the token may read it. Amounts are in the organization currency.',
    input: z.object({
      product,
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('24h')
        .describe('today, 24h (default), 7d or 30d. from and to choose days instead.'),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId, userId, scopes }) {
      const chosen = input.product as string | undefined
      const { scope } = await productsOf(orgId, chosen)
      const cards = shownCards(cleanCards(await getOverviewCards(services().db, orgId, userId)))
      const o = await loadOverview(
        orgId,
        scope.map((p) => ({ id: p.id, slug: p.slug, name: p.name })),
        choiceOf(input),
        new Date(),
        { everyProduct: !chosen },
      )
      const can = (resource: Parameters<typeof allows>[1]) => allows(scopes, resource, 'read')
      const major = (minor: number, currency: string) => minor / 10 ** currencyDigits(currency)
      return {
        period: { from: o.period.from, to: o.period.to, timeZone: o.timeZone },
        products: o.rows.length,
        /** The cards the person who approved this app shows at the top, in order. */
        cardsShown: cards,
        ...(can('monitors') && o.uptime
          ? {
              uptime: {
                productsUpNow: o.uptime.upNow,
                productsWatched: o.uptime.products,
                uptimePercent: pct(o.uptime.ratio),
                medianResponseMs: o.uptime.responseMs,
                previousMedianResponseMs: o.uptime.previousResponseMs,
              },
            }
          : {}),
        ...(can('alerts')
          ? {
              emergencies: {
                started: o.emergencies.started,
                previous: o.emergencies.previous,
                openNow: o.emergencies.open,
              },
            }
          : {}),
        ...(can('monitors') && o.security
          ? { security: { openNow: o.security.open, highOrCritical: o.security.serious } }
          : {}),
        ...(can('traffic') && o.traffic
          ? {
              traffic: {
                visitors: o.traffic.visitors,
                previousVisitors: o.traffic.previous,
                pageviews: o.traffic.pageviews,
                previousPageviews: o.traffic.previousPageviews,
                onlineNow: o.traffic.online,
              },
            }
          : {}),
        ...(can('usage') && o.signups
          ? {
              usage: {
                signups: o.signups.count,
                previousSignups: o.signups.previous,
                activeUsers: o.signups.active,
                previousActiveUsers: o.signups.previousActive,
              },
            }
          : {}),
        ...(can('errors') && o.errors
          ? {
              errors: {
                events: o.errors.events,
                previous: o.errors.previous,
                newIssues: o.errors.newIssues,
              },
            }
          : {}),
        ...(can('logs') && o.logs
          ? {
              logs: {
                errorLines: o.logs.errors,
                previousErrorLines: o.logs.previous,
                warningLines: o.logs.warnings,
              },
            }
          : {}),
        ...(can('money') && o.money
          ? {
              money: {
                currency: o.money.currency,
                revenue: major(o.money.revenue, o.money.currency),
                previousRevenue: major(o.money.previous, o.money.currency),
                mrr: o.money.mrr === null ? null : major(o.money.mrr, o.money.currency),
                ...(o.money.movements
                  ? {
                      mrrAdded: major(o.money.movements.added, o.money.currency),
                      mrrLost: major(o.money.movements.lost, o.money.currency),
                    }
                  : {}),
                churnPercent: oneDecimal(o.money.churn),
              },
            }
          : {}),
        ...(can('costs') && o.costs
          ? {
              costs: {
                currency: o.costs.currency,
                spend: major(o.costs.spend, o.costs.currency),
                previousSpend: major(o.costs.previous, o.costs.currency),
                marginPercent: oneDecimal(o.costs.margin),
                aiSpend: major(o.costs.ai.spend, o.costs.currency),
                previousAiSpend: major(o.costs.ai.previous, o.costs.currency),
              },
            }
          : {}),
        ...(can('money') && can('costs') && o.result
          ? {
              result: {
                month: o.result.month,
                currency: o.result.currency,
                soFar: major(o.result.result, o.result.currency),
                marginPercent: oneDecimal(o.result.margin),
              },
            }
          : {}),
        ...(o.complete ? {} : { partial: true }),
      }
    },
  },
  {
    name: 'set_overview_cards',
    needs: [['settings', 'write']],
    title: 'Choose the Overview cards',
    description: `Which number cards show at the top of the Overview, groups and product pages, and in what order, for the person who approved this app only (each person has their own, as Customize in the panel). cards in the order wanted, from: ${OVERVIEW_CARDS.join(', ')}. Leave cards out (or empty) to show every card again. A card whose area no product in view uses stays hidden.`,
    input: z.object({
      cards: z
        .array(z.enum(OVERVIEW_CARDS))
        .max(OVERVIEW_CARDS.length)
        .optional()
        .describe('The cards, in order. Empty or left out: every card, in the default order.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const cards = cleanCards(input.cards)
      await setOverviewCards(services().db, orgId, userId, cards)
      return { cardsShown: shownCards(cards), everyCard: cards === null }
    },
  },
  {
    name: 'uptime_status',
    needs: [['monitors', 'read']],
    title: 'Uptime',
    description:
      'Every monitor (website, health endpoint, heartbeat, port, DNS record) with its state now, uptime and median response time over the last 24 hours and 30 days, where that time goes (DNS, connection, TLS, first byte), days left on the certificate, and for DNS monitors the records answered now. Heartbeats whose job calls /start also give how long the last run took and the median run over 30 days. With check locations (uptime_locations), what each place saw last: a monitor is down only when enough places agree.',
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = new Set(scope.map((p) => p.id))
      const monitors = (await listOrgMonitors(db, orgId)).filter((m) => ids.has(m.project_id))
      const monitorIds = monitors.map((m) => m.id)
      const [day, month, locations] = await Promise.all([
        monitorStats(clickhouse, orgId, monitorIds, 1),
        monitorStats(clickhouse, orgId, monitorIds, 30),
        listUptimeLocations(db),
      ])
      // Checked from other places too: what each place saw last, in the last 15 minutes.
      const names = new Map(locations.map((l) => [l.id, l.name]))
      const places =
        locations.length > 0 ? await placesNow(clickhouse, orgId, monitorIds) : new Map()
      const placesOf = (id: string) =>
        (places.get(id) ?? [])
          .filter((c: PlaceCheck) => c.location === '' || names.has(c.location))
          .map((c: PlaceCheck) => ({
            place: names.get(c.location) ?? 'This server',
            up: c.up,
            at: c.at,
            ...(c.up ? {} : { error: c.error }),
          }))
      return {
        monitors: monitors.map((m) => ({
          product: slugOf(all, m.project_id),
          name: m.name,
          kind: m.kind,
          url: m.url,
          status: m.paused ? 'paused' : m.status,
          since: m.status_since,
          lastCheck: day.get(m.id)?.lastAt ?? month.get(m.id)?.lastAt ?? null,
          lastError: day.get(m.id)?.lastError ?? null,
          uptime24hPercent: pct(day.get(m.id)?.uptime ?? null),
          uptime30dPercent: pct(month.get(m.id)?.uptime ?? null),
          medianMs24h: day.get(m.id)?.medianMs ?? null,
          // Where that time goes: DNS, connection, TLS and the wait for the first byte.
          ...(m.kind === 'site' || m.kind === 'health'
            ? { stagesMs24h: day.get(m.id)?.stages ?? null }
            : {}),
          // DNS: the records it answers now (seen twice in a row).
          ...(m.kind === 'dns' ? { dnsAnswer: m.dns_answer } : {}),
          certificateDaysLeft: month.get(m.id)?.certDays ?? null,
          ...(m.kind === 'heartbeat'
            ? {
                medianRunMs30d: month.get(m.id)?.medianRunMs ?? null,
                lastRunMs: month.get(m.id)?.lastRunMs ?? null,
              }
            : {}),
          ...(locations.length > 0 && m.kind !== 'heartbeat' ? { places: placesOf(m.id) } : {}),
        })),
      }
    },
  },
  {
    name: 'service_levels',
    needs: [['monitors', 'read']],
    title: 'Service levels (SLA)',
    description:
      'Availability of each product and monitor over a calendar month in the organization time zone (month "2026-11"; default the current month, counted up to now), measured in time down, not in checks, leaving out maintenance windows. With a target (SLO, set_slo): whether it was met and how much downtime the target still allows (budgetLeftSeconds, negative when over). A product is down while any of its monitors is. Monitors deleted since are not counted.',
    input: z.object({
      product,
      month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional()
        .describe('Calendar month, "2026-11". Default: this month.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const report = await slaReport(
        orgId,
        scope.map((p) => p.id),
        input.month as string | undefined,
      )
      return {
        month: report.month,
        timeZone: report.timeZone,
        from: report.from,
        to: report.to,
        partial: report.partial,
        products: report.products.map((p) => ({
          product: p.slug,
          ...levelLine(p.target, p.level, p.met),
          monitors: p.monitors.map((m) => ({
            name: m.name,
            kind: m.kind,
            ...(m.paused ? { paused: true } : {}),
            ...levelLine(m.target, m.level, m.met),
            targetFrom: m.ownTarget !== null ? 'monitor' : m.target !== null ? 'product' : null,
          })),
        })),
      }
    },
  },
  {
    name: 'open_emergencies',
    needs: [['alerts', 'read']],
    title: 'Open emergencies and signals',
    description:
      'What is open right now: emergencies (a site down, a missed heartbeat, an error spike, a key event that stopped, failing payments, runaway costs) and signals, with when each started, whether someone is on it, and in details what was seen when a monitor went down (the diagnosis, and a ping and the route from this server under evidence).',
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { db } = services()
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = new Set(scope.map((p) => p.id))
      const open = (await listOpenIncidents(db, orgId)).filter((i) => ids.has(i.project_id))
      return {
        open: await Promise.all(
          open.map(async (i) => ({
            id: i.id,
            product: i.project_slug,
            kind: i.kind,
            level: i.level,
            startedAt: i.started_at,
            onIt: i.acknowledged_at !== null,
            details: i.data,
            // What to do now: the monitor's runbook, else its rule's.
            runbook:
              (await currentRunbook(db, { ...i, org_id: orgId }).catch(() => null))?.text ?? null,
          })),
        ),
      }
    },
  },
  {
    name: 'traffic',
    needs: [['traffic', 'read']],
    title: 'Traffic',
    description:
      'Visitors and page views over the last days, against the days before, with the bounce rate (share of visits, a visitor\'s day, that saw one page), the average time on page in seconds (time the tab was visible, from page leaves), the top pages (with their time), entry and exit pages and channels (with their bounce rate), sources and countries, and any open "Page views dropped" signal (page views well under a usual day while the server kept its pace: an ad blocker or a broken script). Bots are counted apart.',
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(7)
        .describe('How many days back, 7 by default.'),
      top: z.number().int().min(1).max(50).default(10).describe('Rows per list, 10 by default.'),
      goal: z
        .string()
        .optional()
        .describe(
          'A goal id (from goals): every number then counts only the visits that reached it, so channels and sources say where converting visitors came from.',
        ),
    }),
    async run(input, { orgId }) {
      const { clickhouse, db } = services()
      const { all, scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const goals = input.goal
        ? await listGoals(
            db,
            orgId,
            chosen.map((p) => p.id),
          )
        : []
      if (input.goal && !goals.some((g) => g.id === input.goal)) {
        throw new Error('No such goal in these products: see goals for the ids.')
      }
      const days = Number(input.days)
      const top = Number(input.top)
      const ids = chosen.map((p) => p.id)
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const before = new Date(from.getTime() - days * 86_400_000)
      const scope = {
        orgId,
        projectIds: chosen.map((p) => p.id),
        from,
        to,
        goals,
        imported: await hasTrafficImports(services().db, orgId, ids, before, to).catch(() => false),
        filters: input.goal ? [{ dimension: 'goal' as const, value: String(input.goal) }] : [],
      }
      const [now, previous, engaged, engagedBefore, lists, incidents] = await Promise.all([
        trafficSummary(clickhouse, scope),
        trafficSummary(clickhouse, { ...scope, from: before, to: from }),
        trafficEngagement(clickhouse, scope),
        trafficEngagement(clickhouse, { ...scope, from: before, to: from }),
        trafficLists(clickhouse, scope, {
          page: top,
          entry: top,
          exit: top,
          source: top,
          channel: top,
          country: top,
          ...(chosen.length > 1 ? { product: top } : {}),
        }),
        listOpenIncidents(db, orgId),
      ])
      const listOf = (
        d: 'page' | 'entry' | 'exit' | 'source' | 'channel' | 'country' | 'product',
      ) => lists[d]?.rows ?? []
      const [pages, entries, exits, sources, channels, countries, products] = [
        listOf('page'),
        listOf('entry'),
        listOf('exit'),
        listOf('source'),
        listOf('channel'),
        listOf('country'),
        listOf('product'),
      ]
      const round = (n: number) => Math.round(n * 1000) / 1000
      const rows = (list: TrafficRow[]) =>
        list.map((r) => ({
          value: r.value || '(none)',
          visitors: r.visitors,
          pageviews: r.pageviews,
          ...(r.bounce !== undefined ? { bounceRate: round(r.bounce) } : {}),
          ...(r.seconds !== undefined ? { secondsOnPage: round(r.seconds) } : {}),
        }))
      const engagement = (e: TrafficEngagement) => ({
        bounceRate: e.visits > 0 ? round(e.bounces / e.visits) : null,
        secondsOnPage: e.timedViews > 0 ? round(e.viewMs / e.timedViews / 1000) : null,
      })
      return {
        period: { from, to, days },
        visitors: now.visitors,
        pageviews: now.pageviews,
        bots: now.bots,
        ...engagement(engaged),
        previousPeriod: {
          visitors: previous.visitors,
          pageviews: previous.pageviews,
          ...engagement(engagedBefore),
        },
        topPages: rows(pages),
        entryPages: rows(entries),
        exitPages: rows(exits),
        topSources: rows(sources),
        channels: rows(channels),
        countries: rows(countries),
        ...(products.length > 0
          ? {
              byProduct: products.map((r) => ({
                product: slugOf(all, r.value),
                visitors: r.visitors,
                pageviews: r.pageviews,
              })),
            }
          : {}),
        signals: incidents
          .filter((i) => i.kind === 'pageviews_dropped' && ids.includes(i.project_id))
          .map((i) => {
            const d = (i.data ?? {}) as Record<string, unknown>
            return {
              product: i.project_slug,
              since: i.started_at,
              last24h: d.count,
              expected: d.expected,
              percentUnder: d.percent,
              comparedWith: d.server === 'logs' ? 'server log lines' : 'server requests',
            }
          }),
      }
    },
  },
  {
    name: 'web_vitals',
    needs: [['traffic', 'read']],
    title: 'Web vitals',
    description:
      "Page speed as visitors' browsers measured it (Google's Core Web Vitals, from the Octadash browser script or posthog-js): for each vital the 75th percentile of page views (how Google judges a page), how many views measured it, and how many were good, needed improvement or poor by Google's limits. LCP (loading), INP (responsiveness), FCP (first paint) and TTFB (server response) in milliseconds, CLS (visual stability) without a unit. pages lists the pages with the most measured views with their own 75th percentiles. Give device (desktop, mobile, tablet) or page to narrow it. Bots are left out.",
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(7)
        .describe('How many days back, 7 by default.'),
      top: z.number().int().min(1).max(50).default(10).describe('Pages listed, 10 by default.'),
      device: z
        .enum(['desktop', 'mobile', 'tablet'])
        .optional()
        .describe('Only views on this kind of device.'),
      page: z.string().max(1000).optional().describe('Only this page, as a path ("/pricing").'),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const { all, scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const days = Number(input.days)
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const filters: TrafficFilter[] = [
        ...(input.device ? [{ dimension: 'device' as const, value: String(input.device) }] : []),
        ...(input.page ? [{ dimension: 'page' as const, value: String(input.page) }] : []),
      ]
      const found = await webVitals(
        clickhouse,
        { orgId, projectIds: chosen.map((p) => p.id), from, to, filters },
        Number(input.top),
      )
      const round = (n: number | null, vital: WebVital) =>
        n === null ? null : vital === 'CLS' ? Math.round(n * 10000) / 10000 : Math.round(n)
      return {
        period: { from, to, days },
        measuredViews: found.views,
        limits: Object.fromEntries(
          WEB_VITALS.map((v) => [
            v,
            { goodUpTo: WEB_VITAL_LIMITS[v][0], poorAbove: WEB_VITAL_LIMITS[v][1] },
          ]),
        ),
        vitals: Object.fromEntries(
          WEB_VITALS.map((v) => {
            const x = found.vitals[v]
            return [
              v,
              {
                p75: round(x.p75, v),
                rating: x.p75 === null ? null : rateWebVital(v, x.p75),
                views: x.samples,
                good: x.good,
                needsImprovement: x.improve,
                poor: x.poor,
              },
            ]
          }),
        ),
        pages: found.pages.map((p) => ({
          page: p.path || '/',
          ...(chosen.length > 1 ? { product: slugOf(all, p.product) } : {}),
          views: p.views,
          p75: Object.fromEntries(WEB_VITALS.map((v) => [v, round(p.p75[v], v)])),
        })),
      }
    },
  },
  {
    name: 'usage',
    needs: [['usage', 'read']],
    title: 'Product usage',
    description:
      'What people do in the product over the last days, against the days before: active people, sign-ups and key events, the top events with how many people did each, where the actions came from (byClient: the client property, web, ios, android, extension, mcp, api; "(not said)" for events without it), and any open "Sign-ups dropped" signal (sign-ups in the last 24 hours well under what is expected). With one product that chose a North Star, northStar has it week by week (8 weeks of 7 days, oldest first). Give client to count only the actions of one client, and segment (with one product) to count only the people of one of its segments (list_segments). Page views and bots are left out.',
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(7)
        .describe('How many days back, 7 by default.'),
      top: z.number().int().min(1).max(100).default(20).describe('Events listed, 20 by default.'),
      client: z
        .string()
        .max(32)
        .optional()
        .describe(
          'Only actions from this client (web, ios, android, extension, mcp, api), or "" for those that do not say. Leave out for every client.',
        ),
      segment: z
        .string()
        .max(80)
        .optional()
        .describe(
          'Only the people of this segment of the product: its id or name, from list_segments.',
        ),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const { all, scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const days = Number(input.days)
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const previous = { from: new Date(from.getTime() - days * 86_400_000), to: from }
      const ids = chosen.map((p) => p.id)
      const client = typeof input.client === 'string' ? input.client.trim().toLowerCase() : null
      const [keys, signupRule, segments] = await Promise.all([
        listKeyEvents(db, orgId, ids),
        listSignupEvents(db, orgId, ids),
        input.segment ? listSegments(db, orgId, ids) : Promise.resolve([]),
      ])
      const wanted = typeof input.segment === 'string' ? input.segment.trim() : ''
      const segment = wanted
        ? segments.find((s) => s.id === wanted || s.name.toLowerCase() === wanted.toLowerCase())
        : undefined
      if (wanted && (!segment || chosen.length !== 1))
        throw new Error('No such segment in this product; list_segments names them (one product).')
      const scope = {
        orgId,
        projectIds: ids,
        from,
        to,
        client,
        segment: segment ? { ...segment.rule, projectId: segment.projectId } : null,
      }
      const refs = keys.map((k) => ({ projectId: k.projectId, event: k.event }))
      const [now, before, events, signups, incidents, clients] = await Promise.all([
        usageTotals(clickhouse, scope, signupRule, refs),
        usageTotals(clickhouse, { ...scope, ...previous }, signupRule, refs),
        usageEvents(clickhouse, scope, [previous], Number(input.top)),
        chosen.length > 1 ? signupsByProduct(clickhouse, scope, signupRule) : new Map(),
        listOpenIncidents(db, orgId),
        usageClients(clickhouse, scope),
      ])
      const isKey = new Set(keys.map((k) => `${k.projectId}:${k.event}`))
      const star = chosen.length === 1 ? chosen[0] : undefined
      const northStar = star?.north_star_event
        ? {
            event: star.north_star_event,
            measure: star.north_star_measure,
            weeks: await northStarWeeks(
              clickhouse,
              scope,
              star.north_star_event,
              star.north_star_measure,
            ),
          }
        : undefined
      return {
        period: { from, to, days },
        ...(northStar ? { northStar } : {}),
        ...(client !== null ? { client: client || '(not said)' } : {}),
        ...(segment ? { segment: segment.name } : {}),
        activePeople: now.active,
        signups: now.signups,
        keyEvents: now.keyEvents,
        previousPeriod: {
          activePeople: before.active,
          signups: before.signups,
          keyEvents: before.keyEvents,
        },
        signupEvents: signupRule.names,
        chosenSignupEvents: signupRule.custom.map((c) => ({
          product: slugOf(all, c.projectId),
          event: c.event,
        })),
        markedKeyEvents: keys.map((k) => ({ product: slugOf(all, k.projectId), event: k.event })),
        topEvents: events.map((e) => ({
          ...(chosen.length > 1 ? { product: slugOf(all, e.projectId) } : {}),
          event: e.event,
          count: e.count,
          people: e.people,
          previousPeriod: e.baseline[0] ?? 0,
          key: isKey.has(`${e.projectId}:${e.event}`),
          last: e.last,
        })),
        byClient: clients.map((c) => ({
          client: c.client || '(not said)',
          actions: c.count,
          people: c.people,
          inferred: c.inferred,
        })),
        ...(signups.size > 0
          ? {
              signupsByProduct: [...signups].map(([id, count]) => ({
                product: slugOf(all, id),
                signups: count,
              })),
            }
          : {}),
        signals: incidents
          .filter((i) => i.kind === 'signups_dropped' && ids.includes(i.project_id))
          .map((i) => {
            const d = (i.data ?? {}) as Record<string, unknown>
            return {
              product: i.project_slug,
              since: i.started_at,
              last24h: d.count,
              expected: d.expected,
              percentUnder: d.percent,
            }
          }),
      }
    },
  },
  {
    name: 'sales',
    needs: [['usage', 'read']],
    title: 'Store sales',
    description:
      "Store sales from the standard ecommerce events the apps send (Segment and PostHog names such as Order Completed, GA4 names such as purchase, Shopify checkout_completed), over the last days: orders (each once, by order id), buyers and repeat buyers, revenue and average order per currency (exact decimal strings, never added across currencies), refunds, the steps of the visits (viewed a product, added to the cart, started the checkout, bought) with abandoned carts and checkouts, conversion by channel and device of the visit, what sells (views, orders, units, revenue per product) and the coupons used. A visit is a person's day, as on Traffic.",
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(30)
        .describe('How many days back, 30 by default.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadStore(
        orgId,
        input.product ? scope.map((p) => p.id) : all.length ? null : [],
        input.days as number,
      )
      return {
        scope: input.product ? scope.map((p) => p.slug) : 'every product',
        ...data,
      }
    },
  },
  {
    name: 'event_breakdown',
    needs: [['usage', 'read']],
    title: 'One event, filtered and split by a property',
    description:
      'One event of Product usage looked at closely: how many times and by how many people, filtered by its properties and split by one of them, per hour (per day past 8 days). Example: event call_ended, by outcome; or event call_ended, filters [{property: "outcome", op: "is", value: "failed"}], by reason. The values list the most common first; "(missing)" is events without the property; the rest add up to other. by client splits by where the person did it (web, ios, android, extension, mcp, api). Also lists the properties the event carries. Without a product, the event adds up across every product. Bots are left out.',
    input: z.object({
      product,
      event: z.string().min(1).max(200).describe('The event name exactly as the app sends it.'),
      by: z
        .string()
        .max(200)
        .optional()
        .describe('The property to split by. Leave out for the event as a whole.'),
      filters: z
        .array(
          z.object({
            property: z.string().max(200),
            op: z.enum(['is', 'is_not', 'contains', 'exists', 'missing', 'gt', 'lt']),
            value: z.union([z.string(), z.number(), z.boolean()]).optional(),
          }),
        )
        .max(10)
        .optional()
        .describe(
          'All must match. Ops: is, is_not, contains, exists, missing, gt, lt (gt and lt take a number).',
        ),
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(1)
        .describe('How many days back, 1 by default.'),
      values: z.number().int().min(1).max(100).default(20).describe('Values named, 20 by default.'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const { scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const { timeZone } = await getOrganizationSettings(db, orgId)
      const days = Number(input.days)
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const scope = { orgId, projectIds: chosen.map((p) => p.id), from, to, timeZone }
      const bucket = days > 8 ? 'day' : 'hour'
      const query = {
        event: String(input.event),
        by: typeof input.by === 'string' && input.by.trim() ? input.by.trim() : null,
        filters: filtersOf(
          ((input.filters as { value?: unknown }[] | undefined) ?? []).map((f) => ({
            ...f,
            value: String(f.value ?? ''),
          })),
        ),
      }
      const [found, properties] = await Promise.all([
        eventBreakdown(clickhouse, scope, query, bucket, { values: Number(input.values) }),
        eventProperties(clickhouse, scope, query.event, 50),
      ])
      const label = (line: { value: string | null | undefined; other?: true }) =>
        line.other ? '(other)' : line.value === null ? '(missing)' : (line.value ?? query.event)
      return {
        period: { from, to, days, timeZone, every: bucket },
        event: query.event,
        filters: query.filters,
        by: query.by,
        count: found.count,
        people: found.people,
        ...(query.by
          ? {
              values: found.values.map((v) => ({
                value: v.value ?? '(missing)',
                count: v.count,
                people: v.people,
              })),
              other: found.other,
            }
          : {}),
        series: found.lines.map((line) => ({
          line: label(line),
          points: line.points.map((p) => [p.at.toISOString(), p.count]),
        })),
        properties: properties.map((p) => p.key),
        ...(found.count === 0
          ? {
              note: 'No such event in the period with these filters. The usage tool lists the events sent.',
            }
          : {}),
      }
    },
  },
  {
    name: 'search_logs',
    needs: [['logs', 'read']],
    title: 'Search logs',
    description:
      'Log lines, newest first, with the same search the Logs page takes: words, "exact phrases", level:error, service:api, any attribute as key:value, request:<id> (every line of one request, by trace id or request id attribute), pattern:<id> (one pattern from groupBy pattern), and - to exclude (-pattern:<id> hides a noisy one). groupBy pattern returns the patterns instead: lines that differ only in numbers and ids, the most lines first, with their sources (to stop storing one, update_source with a logs drop rule on field pattern). Personal data was already masked when the line arrived.',
    input: z.object({
      product,
      query: z.string().max(500).default('').describe('The search, such as: level:error timeout'),
      groupBy: z
        .enum(['line', 'pattern'])
        .default('line')
        .describe('line: the lines. pattern: the patterns of the lines the search matches.'),
      minutes: z
        .number()
        .int()
        .min(1)
        .max(10_080)
        .default(60)
        .describe('How far back, in minutes. 60 by default, up to 7 days.'),
      limit: z.number().int().min(1).max(200).default(50).describe('Most lines, 50 by default.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.minutes) * 60_000)
      const query = compileLogQuery(
        parseLogQuery(String(input.query)),
        new Map(all.map((p) => [p.slug, p.id])),
      )
      const logScope = { orgId, projectIds: scope.map((p) => p.id), from, to }
      if (input.groupBy === 'pattern') {
        const [patterns, sources] = await Promise.all([
          logPatterns(clickhouse, logScope, query, Number(input.limit)),
          listOrgSources(services().db, orgId),
        ])
        return {
          period: { from, to },
          patterns: patterns.map((p) => ({
            pattern: p.id,
            example: p.example,
            lines: p.count,
            errors: p.errors,
            warnings: p.warnings,
            first: p.first,
            last: p.last,
            products: p.projectIds.map((id) => slugOf(all, id)),
            sources: p.sourceIds.flatMap((id) => {
              const found = sources.find((s) => s.id === id)
              return found ? [{ id: found.id, name: found.name }] : []
            }),
            services: p.services,
          })),
        }
      }
      const lines = await searchLogs(clickhouse, logScope, query, { limit: Number(input.limit) })
      return {
        period: { from, to },
        lines: lines.map((l) => {
          const request = requestIdOf(l.attributes, l.resource)
          return {
            product: slugOf(all, l.projectId),
            at: l.timestamp,
            level: l.level,
            service: l.service,
            body: l.body,
            ...(l.traceId ? { traceId: l.traceId } : {}),
            ...(request ? { requestId: request } : {}),
            attributes: l.attributes,
          }
        }),
      }
    },
  },
  {
    name: 'metrics',
    needs: [['logs', 'read']],
    title: 'Metrics',
    description:
      'OpenTelemetry metrics. Without metric: every metric each product sent in the period, with its kind (gauge = a level, counter = a running total, distribution = histogram or summary), unit, services and attribute keys. With metric: its value over time, one point per step. agg: gauge avg, min, max or last (last adds up the last value of each series); counter increase or rate (per second, resets counted from zero); distribution dist_avg (sum over count) or count. by splits it into one line per value of a key (an attribute, service, or resource.<key>), top 10.',
    input: z.object({
      product,
      metric: z.string().max(200).optional().describe('The metric name. Leave out for the list.'),
      agg: z
        .enum(METRIC_AGGS)
        .optional()
        .describe(
          'How to read it. Default: avg for a gauge, rate for a counter, dist_avg for a distribution.',
        ),
      by: z.string().max(200).optional().describe('A key to split by, such as queue or host.name.'),
      hours: z
        .number()
        .min(1)
        .max(720)
        .default(24)
        .describe('How far back, in hours. 24 by default.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.hours) * 3_600_000)
      const metricScope = { orgId, projectIds: scope.map((p) => p.id), from, to }
      const catalog = await metricCatalog(clickhouse, metricScope)
      if (!input.metric) {
        return {
          period: { from, to },
          metrics: catalog.map((m) => ({
            product: slugOf(all, m.projectId),
            name: m.name,
            kind: m.kind,
            unit: m.unit,
            description: m.description,
            services: m.services,
            keys: m.keys,
            points: m.points,
            last: m.last,
          })),
        }
      }
      const name = String(input.metric)
      const info = catalog.find((m) => m.name === name)
      if (!info)
        throw new Error(
          `No metric "${name}" in the period. Call metrics without metric for the list.`,
        )
      const agg =
        (input.agg as (typeof METRIC_AGGS)[number] | undefined) ??
        ({ gauge: 'avg', counter: 'rate', distribution: 'dist_avg' } as const)[info.kind]
      const step = metricStep(from, to)
      const points = await metricSeries(
        clickhouse,
        metricScope,
        { name, filters: [] },
        agg,
        step,
        (input.by as string | undefined) || null,
      )
      return {
        period: { from, to },
        metric: name,
        kind: info.kind,
        unit: info.unit,
        agg,
        stepSeconds: step,
        points: points.map((pt) => ({
          product: slugOf(all, pt.projectId),
          at: pt.at,
          ...(input.by ? { group: pt.group } : {}),
          value: pt.value,
        })),
      }
    },
  },
  {
    name: 'traces',
    needs: [['logs', 'read']],
    title: 'Traces',
    description:
      'Requests from OpenTelemetry traces and Sentry transactions. endpoints: where requests entered each service (a route, a queue job), with count, perMinute, failed (error status or 5xx), p50, p95, p99 and slowest in ms, and total ms (the one costing the most time first). calls: where the services call out to (a database, an API host, a queue), from client and producer spans, with the same numbers and the traceId of the slowest call: a slow call is the usual reason an endpoint is slow. traces: the slowest requests (or newest), one per trace, filtered by endpoint (service and name), min_ms or errors_only. Health checks are left out. Open one with trace.',
    input: z.object({
      product,
      hours: z
        .number()
        .min(1)
        .max(720)
        .default(24)
        .describe('How far back, in hours. 24 by default.'),
      service: z.string().max(100).optional().describe('Only this service (service.name).'),
      name: z.string().max(1000).optional().describe('Only this endpoint, such as GET /orders.'),
      min_ms: z.number().min(0).optional().describe('Only requests at least this long.'),
      errors_only: z.boolean().default(false).describe('Only requests that failed.'),
      order: z.enum(['slowest', 'newest']).default('slowest'),
      limit: z.number().int().min(1).max(100).default(20).describe('Most requests, 20 by default.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse, env } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.hours) * 3_600_000)
      const traceScope = {
        orgId,
        projectIds: scope.map((p) => p.id),
        from,
        to,
        hideHealthChecks: true,
      }
      const [endpoints, calls, traces] = await Promise.all([
        traceEndpoints(clickhouse, traceScope, 50),
        outboundCalls(clickhouse, traceScope, 30),
        listTraces(
          clickhouse,
          traceScope,
          {
            service: (input.service as string | undefined) ?? null,
            name: (input.name as string | undefined) ?? null,
            minMs: (input.min_ms as number | undefined) ?? null,
            errorsOnly: Boolean(input.errors_only),
            order: input.order as 'slowest' | 'newest',
          },
          Number(input.limit),
        ),
      ])
      const round = (ms: number) => Math.round(ms * 100) / 100
      return {
        period: { from, to },
        endpoints: endpoints.map((e) => ({
          product: slugOf(all, e.projectId),
          service: e.service,
          name: e.name,
          count: e.count,
          perMinute: round(e.count / (Number(input.hours) * 60)),
          failed: e.errors,
          p50Ms: round(e.p50Ms),
          p95Ms: round(e.p95Ms),
          p99Ms: round(e.p99Ms),
          slowestMs: round(e.maxMs),
          totalMs: round(e.totalMs),
        })),
        calls: calls.map((c) => ({
          product: slugOf(all, c.projectId),
          service: c.service,
          target: c.target,
          type: c.type,
          example: c.example,
          count: c.count,
          failed: c.errors,
          p50Ms: round(c.p50Ms),
          p95Ms: round(c.p95Ms),
          p99Ms: round(c.p99Ms),
          slowestMs: round(c.maxMs),
          totalMs: round(c.totalMs),
          slowestTraceId: c.slowestTraceId,
        })),
        traces: traces.map((t) => {
          const slug = slugOf(all, t.projectId)
          return {
            traceId: t.traceId,
            product: slug,
            service: t.service,
            name: t.name,
            at: t.start,
            durationMs: round(t.durationMs),
            ...(t.httpStatus ? { httpStatus: t.httpStatus } : {}),
            failed: t.error,
            spans: t.spans,
            services: t.services,
            failedSpans: t.errorSpans,
            url: `${panelUrl(env.OCTADASH_URL)}/p/${slug}/logs/traces/${t.traceId}`,
          }
        }),
      }
    },
  },
  {
    name: 'trace',
    needs: [['logs', 'read']],
    title: 'One trace',
    description:
      'One trace whole, from any product of the organization: its spans in waterfall order (offsetMs from the first start, depth under the span that called it), the log lines and the errors with the same trace id. Takes the trace id a log line, an error or traces gives.',
    input: z.object({
      trace_id: z.string().describe('32 hex digits.'),
      spans: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .default(300)
        .describe('Most spans, 300 by default; the slowest are kept when cut.'),
      attributes: z
        .boolean()
        .default(false)
        .describe('Add each span attributes. Off by default to keep the answer short.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse, env } = services()
      const id = String(input.trace_id).trim().toLowerCase()
      if (!isTraceId(id)) throw new Error('A trace id is 32 hex digits.')
      const all = await listProjects(services().db, orgId)
      const trace = await getTrace(
        clickhouse,
        orgId,
        all.map((p) => p.id),
        id,
      )
      if (!trace) throw new Error(`No span, log line or error with trace id ${id}.`)
      const rows = waterfall(trace.spans)
      const max = Number(input.spans)
      const keep =
        rows.length > max
          ? new Set(
              [...rows]
                .sort((a, b) => b.span.durationMs - a.span.durationMs)
                .slice(0, max)
                .map((r) => r.span.spanId),
            )
          : null
      const round = (ms: number) => Math.round(ms * 1000) / 1000
      const first = trace.spans[0]
      const slug = first ? slugOf(all, first.projectId) : null
      return {
        traceId: id,
        start: trace.start,
        durationMs: round(trace.durationMs),
        spanCount: trace.spanCount,
        ...(slug ? { url: `${panelUrl(env.OCTADASH_URL)}/p/${slug}/logs/traces/${id}` } : {}),
        spans: rows
          .filter((r) => !keep || keep.has(r.span.spanId))
          .map(({ span, depth }) => ({
            spanId: span.spanId,
            parentSpanId: span.parentSpanId || undefined,
            depth,
            product: slugOf(all, span.projectId),
            service: span.service,
            name: span.name,
            kind: span.kind,
            offsetMs: round(span.offsetMs),
            durationMs: round(span.durationMs),
            status: span.status,
            ...(span.statusMessage ? { statusMessage: span.statusMessage } : {}),
            ...(span.events.length > 0
              ? { events: span.events.map((e) => ({ offsetMs: round(e.offsetMs), name: e.name })) }
              : {}),
            ...(input.attributes ? { attributes: span.attributes } : {}),
          })),
        logs: trace.logs.slice(0, 100).map((l) => ({
          product: slugOf(all, l.projectId),
          at: l.timestamp,
          level: l.level,
          service: l.service,
          body: l.body,
          ...(l.spanId ? { spanId: l.spanId } : {}),
        })),
        errors: trace.errors.map((e) => {
          const where = slugOf(all, e.projectId)
          return {
            product: where,
            issueId: e.issueId,
            type: e.type,
            value: e.value,
            at: e.timestamp,
            url: `${panelUrl(env.OCTADASH_URL)}/p/${where}/errors/${e.issueId}`,
          }
        }),
      }
    },
  },
  {
    name: 'list_issues',
    needs: [['errors', 'read']],
    title: 'Error issues',
    description:
      'Error issues (events grouped by where they happen), most recently seen first, with how many events and people each had in the period. Use issue_details for the stack trace of one.',
    input: z.object({
      product,
      status: z
        .enum(['unresolved', 'new', 'regressed', 'resolved', 'ignored'])
        .default('unresolved')
        .describe(
          'unresolved by default; new = began in the period; regressed = came back after resolved.',
        ),
      hours: z
        .number()
        .int()
        .min(1)
        .max(720)
        .default(24)
        .describe('The period for event counts (and for "new"), in hours. 24 by default.'),
      limit: z.number().int().min(1).max(100).default(25).describe('Most issues, 25 by default.'),
      release: z
        .string()
        .max(200)
        .optional()
        .describe('Only the issues with events in this release, in the period.'),
      sort: z
        .enum(['recent', 'paying'])
        .default('recent')
        .describe(
          'recent (last seen first) by default; paying = the issues that hit the most paying customers first (needs Money: read).',
        ),
    }),
    async run(input, { orgId, scopes }) {
      const { db, clickhouse, env } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.hours) * 3_600_000)
      const projectIds = scope.map((p) => p.id)
      const money = allows(scopes, 'money', 'read')
      const release = input.release ? String(input.release) : null
      const byPaying = input.sort === 'paying' && money
      const window = { orgId, projectIds, from, to }
      const [records, stats, hit, paid, inRelease] = await Promise.all([
        listIssues(db, orgId, {
          projectIds,
          tab: input.status as 'unresolved',
          since: from,
          userId: '',
          // Filtered or sorted here, so read them all first.
          limit: release || byPaying ? 500 : Number(input.limit),
        }),
        issueStats(clickhouse, window, 1).catch(
          () => new Map<string, { events: number; people: number }>(),
        ),
        issueAccounts(clickhouse, window).catch(() => []),
        money ? payingCustomers(orgId, projectIds, to).catch(() => () => false) : () => false,
        release
          ? releaseIssueIds(clickhouse, window, release).catch(() => new Set<string>())
          : null,
      ])
      const customersOf = new Map<string, { customers: number; paying: number }>()
      for (const h of hit) {
        const entry = customersOf.get(h.issueId) ?? { customers: 0, paying: 0 }
        entry.customers += 1
        if (paid(h.projectId, h.account)) entry.paying += 1
        customersOf.set(h.issueId, entry)
      }
      let issues = inRelease ? records.filter((i) => inRelease.has(i.id)) : records
      if (byPaying)
        issues = [...issues].sort(
          (a, b) =>
            (customersOf.get(b.id)?.paying ?? 0) - (customersOf.get(a.id)?.paying ?? 0) ||
            b.last_seen.getTime() - a.last_seen.getTime(),
        )
      issues = issues.slice(0, Number(input.limit))
      return {
        period: { from, to },
        issues: issues.map((issue) => {
          const slug = slugOf(all, issue.project_id)
          return {
            id: issue.id,
            product: slug,
            type: issue.type,
            message: issue.value,
            culprit: issue.culprit,
            level: issue.level,
            handled: issue.handled,
            status: issue.status,
            firstSeen: issue.first_seen,
            lastSeen: issue.last_seen,
            timesSeen: issue.times_seen,
            eventsInPeriod: stats.get(issue.id)?.events ?? 0,
            peopleInPeriod: stats.get(issue.id)?.people ?? 0,
            customersInPeriod: customersOf.get(issue.id)?.customers ?? 0,
            ...(money ? { payingCustomersInPeriod: customersOf.get(issue.id)?.paying ?? 0 } : {}),
            ...(issue.regressed_at ? { regressedAt: issue.regressed_at } : {}),
            ...(issue.last_release ? { lastRelease: issue.last_release } : {}),
            url: `${panelUrl(env.OCTADASH_URL)}/p/${slug}/errors/${issue.id}`,
          }
        }),
      }
    },
  },
  {
    name: 'releases',
    needs: [['errors', 'read']],
    title: 'Errors per release',
    description:
      'Errors per release in the period, the newest release first: events, people and issues seen in it, issues that started in it and unresolved issues that came back in it. Releases come from the SDK release or data-release on the script. list_issues with release lists the issues of one.',
    input: z.object({
      product,
      hours: z
        .number()
        .int()
        .min(1)
        .max(2160)
        .default(168)
        .describe('The period, in hours. 168 (7 days) by default.'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.hours) * 3_600_000)
      const projectIds = scope.map((p) => p.id)
      const rows = await releaseStats(clickhouse, { orgId, projectIds, from, to })
      const counts = await releaseIssueCounts(db, orgId, projectIds, [
        ...new Set(rows.map((r) => r.release)),
      ])
      return {
        period: { from, to },
        releases: rows.map((r) => {
          const c = counts.get(`${r.projectId}:${r.release}`)
          return {
            product: slugOf(all, r.projectId),
            release: r.release,
            firstError: r.firstSeen,
            lastError: r.lastSeen,
            events: r.events,
            people: r.people,
            issues: r.issues,
            started: c?.started ?? 0,
            cameBack: c?.back ?? 0,
          }
        }),
      }
    },
  },
  {
    name: 'crash_free_sessions',
    needs: [['errors', 'read']],
    title: 'Crash-free sessions',
    description:
      'For apps sending with the React Native SDK: how many app sessions the period had, how many ended in a crash (a fatal error the app did not handle) and the crash-free share, overall and for the app versions with most sessions. Errors shows the same.',
    input: z.object({
      product,
      hours: z
        .number()
        .int()
        .min(1)
        .max(2160)
        .default(168)
        .describe('The period, in hours. 168 (7 days) by default.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.hours) * 3_600_000)
      const data = await crashFreeSessions(
        clickhouse,
        { orgId, projectIds: scope.map((p) => p.id), from, to },
        10,
      )
      return {
        period: { from, to },
        sessions: data.sessions,
        crashed: data.crashed,
        crashFree: crashFreeRate(data),
        versions: data.versions.map((v) => ({ ...v, crashFree: crashFreeRate(v) })),
      }
    },
  },
  {
    name: 'issue_details',
    needs: [['errors', 'read']],
    title: 'One error issue',
    description:
      'One issue with its newest event: the exception chain with the stack trace (the app’s own frames marked inApp), the last breadcrumbs, tags, release, environment, page and browser. Personal data was already masked when the event arrived.',
    input: z.object({
      issue: z.string().uuid().describe('The issue id, from list_issues.'),
    }),
    async run(input, { orgId, scopes }) {
      const { db, clickhouse, env } = services()
      const issue = await getIssue(db, orgId, String(input.issue))
      if (!issue) throw new Error('No such issue in this organization.')
      const { all } = await productsOf(orgId, undefined)
      const to = new Date()
      const window = {
        orgId,
        projectIds: [issue.project_id],
        from: new Date(to.getTime() - 30 * 86_400_000),
        to,
      }
      const money = allows(scopes, 'money', 'read')
      const [event, hit, paid] = await Promise.all([
        issueEvent(clickhouse, orgId, issue.id),
        issueAccounts(clickhouse, window, [issue.id], 50).catch(() => []),
        money
          ? payingCustomers(orgId, [issue.project_id], to).catch(() => () => false)
          : () => false,
      ])
      const slug = slugOf(all, issue.project_id)
      return {
        id: issue.id,
        product: slug,
        type: issue.type,
        message: issue.value,
        culprit: issue.culprit,
        level: issue.level,
        handled: issue.handled,
        status: issue.status,
        firstSeen: issue.first_seen,
        lastSeen: issue.last_seen,
        timesSeen: issue.times_seen,
        firstRelease: issue.first_release,
        lastRelease: issue.last_release,
        url: `${panelUrl(env.OCTADASH_URL)}/p/${slug}/errors/${issue.id}`,
        // The customers it hit in the last 30 days (the customer tag), the most hit first.
        customers: hit.map((h) => ({
          id: h.account,
          events: h.events,
          ...(money ? { paying: paid(h.projectId, h.account) } : {}),
        })),
        latestEvent: event && {
          id: event.event_id,
          at: event.timestamp,
          release: event.release,
          environment: event.environment,
          platform: event.platform,
          sdk: event.sdk,
          url: event.url,
          browser: event.browser,
          os: event.os,
          traceId: event.trace_id || undefined,
          exceptions: event.exception.map((e) => ({
            type: e.type,
            value: e.value,
            handled: e.mechanism?.handled,
            // Innermost frames last, as SDKs send them; the last 40 are where it broke.
            frames: e.frames.slice(-40).map((f) => ({
              function: f.function,
              file: f.filename || f.module,
              line: f.lineno,
              column: f.colno,
              inApp: f.in_app,
              ...(f.context_line ? { code: f.context_line.trim() } : {}),
              // Where it was in the built file, when a source map gave the lines above.
              ...(f.minified
                ? {
                    built: [f.minified.filename, f.minified.lineno, f.minified.colno]
                      .filter((part) => part !== undefined)
                      .join(':'),
                  }
                : {}),
            })),
          })),
          breadcrumbs: event.breadcrumbs.slice(-20).map((b) => ({
            at: b.timestamp ? new Date(b.timestamp).toISOString() : undefined,
            category: b.category,
            level: b.level,
            message: b.message,
          })),
          tags: event.tags,
        },
      }
    },
  },
  {
    name: 'money',
    needs: [['money', 'read']],
    title: 'Money',
    description:
      'Revenue, MRR, new subscriptions, churn and failed charges for a period, against the period before, per product and with the latest payments. mrrMovements says how MRR moved per customer (start + new + reactivation + expansion - contraction - churn = end), with churn split into voluntary and involuntary (lost to failed payments). problems: charges overdue and pending now (up to a year old) and refused in the period by the gateway reason. refunds and chargebacks (open, won, lost) of the charges made in the period, with rates; open and lost chargebacks are already out of revenue. trials: started, ended, converted (a paid charge from a day before the trial ended) and in a trial now; absent when no subscription had a trial. paidNotSeen: first charges of customers the product has not named with $customer since paying (a customer who paid and may not get in), for products that send $customer with the gateway customer id; productsChecked 0 means none does. totals.taxPaidByCustomers: tax customers paid with their payments (Paddle, Stripe invoices, RevenueCat), already out of revenue. App Store sales (gateway app-store-connect) come from Apple a day late, one payment per unit at noon of its day, with no customer; their fee is the commission of Apple and the tax it keeps. Amounts are in the organization currency, converted at each day rate.',
    input: z.object({
      product,
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('30d')
        .describe('today, 24h, 7d or 30d (default). from and to choose days instead.'),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadMoney(orgId, input.product ? scope.map((p) => p.id) : null, {
        period: choiceOf(input),
        metric: 'revenue',
      })
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      const share = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
      return {
        currency: data.currency,
        period: { from: data.period.from, to: data.period.to },
        productsWithGateway: data.connected,
        totals: {
          revenue: major(data.totals.revenue),
          oneOffRevenue: major(data.totals.oneOffRevenue),
          refunded: major(data.totals.refunded),
          taxPaidByCustomers: major(data.totals.tax),
          mrr: major(data.totals.mrr),
          newSubscriptions: data.totals.started,
          churnPercent: share(data.totals.churn),
          failedChargesPercent: share(data.totals.failed),
          buyers: data.totals.buyers,
          returningBuyers: data.totals.returning,
        },
        previous: {
          revenue: major(data.previous.revenue),
          mrr: major(data.previous.mrr),
          newSubscriptions: data.previous.started,
        },
        ...(data.failingNow
          ? { failingNow: { product: data.failingNow.name, percent: share(data.failingNow.share) } }
          : {}),
        ...(data.movements
          ? {
              mrrMovements: {
                start: major(data.movements.start),
                new: major(data.movements.newMrr),
                reactivation: major(data.movements.reactivation),
                expansion: major(data.movements.expansion),
                contraction: major(data.movements.contraction),
                churn: major(data.movements.churn),
                churnVoluntary: major(data.movements.churn - data.movements.involuntary),
                churnInvoluntary: major(data.movements.involuntary),
                end: major(data.movements.end),
                customers: data.movements.customers,
              },
            }
          : {}),
        problems: {
          overdue: {
            count: data.health.overdue.count,
            amount: major(data.health.overdue.amount),
            oldest: data.health.overdue.oldest,
          },
          pending: {
            count: data.health.pending.count,
            amount: major(data.health.pending.amount),
            oldest: data.health.pending.oldest,
          },
          refused: {
            count: data.health.declined.count,
            amount: major(data.health.declined.amount),
            byReason: data.health.declined.reasons.map((r) => ({
              reason: r.reason || null,
              count: r.count,
              amount: major(r.amount),
            })),
          },
        },
        refunds: {
          count: data.health.refunds.count,
          amount: major(data.health.refunds.amount),
          percentOfPaid: share(data.health.refunds.rate),
        },
        chargebacks: {
          open: {
            ...data.health.chargebacks.open,
            amount: major(data.health.chargebacks.open.amount),
          },
          won: {
            ...data.health.chargebacks.won,
            amount: major(data.health.chargebacks.won.amount),
          },
          lost: {
            ...data.health.chargebacks.lost,
            amount: major(data.health.chargebacks.lost.amount),
          },
          percentOfCharges: share(data.health.chargebacks.rate),
        },
        ...(data.health.trials
          ? {
              trials: {
                started: data.health.trials.started,
                ended: data.health.trials.ended,
                converted: data.health.trials.converted,
                conversionPercent: share(data.health.trials.rate),
                inTrial: data.health.trials.inTrial,
              },
            }
          : {}),
        paidNotSeen: {
          productsChecked: data.unseen.watching,
          charges: data.unseen.items.map((p) => ({
            product: p.product.slug,
            gateway: p.gateway,
            charge: p.id,
            paidAt: p.at,
            amount: p.amount / 10 ** currencyDigits(p.currency),
            currency: p.currency,
          })),
        },
        byProduct: data.byProduct.map((p) => ({
          product: p.project.slug,
          gateway: p.connected,
          revenue: major(p.revenue),
          mrr: major(p.mrr),
          mrrChangePercent: p.mrrChange,
          today: major(p.today),
          paying: p.paying,
          churnPercent: share(p.churn),
          failedNowPercent: share(p.failedNow),
        })),
        latestPayments: data.latest.slice(0, 10).map((pay) => ({
          product: pay.product.slug,
          at: pay.at,
          status: pay.status,
          amount: pay.amount / 10 ** currencyDigits(pay.currency),
          currency: pay.currency,
          gateway: pay.gateway,
          subscription: pay.subscription,
          ...(pay.failure ? { failure: pay.failure } : {}),
        })),
        ...(data.unconverted.length > 0 ? { leftOutNoRate: data.unconverted } : {}),
        ...(data.complete ? {} : { partial: true }),
      }
    },
  },
  {
    name: 'money_depth',
    needs: [['money', 'read']],
    title: 'Money in depth',
    description:
      'The Money in depth page: retention (NRR and GRR in percent from the MRR movements of the customers paying when the period began; ARPU = MRR per paying customer at the end; churnPerMonthPercent = customers lost, scaled to 30 days; LTV = ARPU / monthly churn, null with no churn; absent with one-off sales only), fees per payment method (charges, paid, fees and the fee share over the charges whose fee the gateway reported), revenue concentration (customers who paid, revenue less refunds, share from the biggest and the 10 biggest, how many make half) and revenue cohorts by month of first payment for the last 12 months (customers, first month revenue and each month after with its share of the first), recoveredCharges (subscriptions whose charge failed in the period, once each: recovered by a later paid charge within 30 days, still open, lost) and balances (what each Stripe, Asaas or AbacatePay account serving these products holds now, read live: available and on its way, in the account currency). Amounts are in the organization currency, converted at each day rate.',
    input: z.object({
      product,
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('30d')
        .describe(
          'today, 24h, 7d or 30d (default). from and to choose days instead. Cohorts always cover the last 12 months.',
        ),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadMoneyDepth(orgId, input.product ? scope.map((p) => p.id) : null, {
        period: choiceOf(input),
      })
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      const share = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
      const r = data.retention
      return {
        currency: data.currency,
        period: { from: data.period.from, to: data.period.to },
        ...(r
          ? {
              retention: {
                nrrPercent: share(r.nrr),
                grrPercent: share(r.grr),
                arpu: r.arpu === null ? null : major(r.arpu),
                churnPerMonthPercent: share(r.churn),
                ltv: r.ltv === null ? null : major(r.ltv),
              },
            }
          : {}),
        paymentMethods: data.methods.map((m) => ({
          method: m.method || null,
          charges: m.count,
          paid: major(m.paid),
          refunded: major(m.refunded),
          fees: major(m.fee),
          feePercent: m.feeShare === null ? null : Math.round(m.feeShare * 100) / 100,
          chargesWithoutFee: m.noFee,
        })),
        concentration: {
          customers: data.concentration.customers,
          revenue: major(data.concentration.total),
          biggestPercent: share(data.concentration.top1),
          biggest10Percent: share(data.concentration.top10),
          customersForHalf: data.concentration.half,
        },
        cohorts: data.cohorts
          .filter((c) => c.customers > 0)
          .map((c) => ({
            month: c.cohort,
            customers: c.customers,
            months: c.months.map((m, i) => ({
              after: i,
              revenue: major(m.amount),
              customers: m.customers,
              percentOfFirst: share(m.share),
            })),
          })),
        recoveredCharges: {
          failingSubscriptions: data.recovery.failing,
          recovered: data.recovery.recovered,
          recoveredAmount: major(data.recovery.recoveredAmount),
          open: data.recovery.open,
          openAmount: major(data.recovery.openAmount),
          lost: data.recovery.lost,
          lostAmount: major(data.recovery.lostAmount),
          recoveredPercent: share(data.recovery.rate),
          medianDaysToRecover: data.recovery.medianDays,
        },
        balances: data.balances.map((b) => ({
          account: b.connection.name,
          gateway: b.connection.gateway,
          ...(b.balance
            ? {
                available: b.balance.available.map((x) => ({
                  currency: x.currency,
                  amount: x.amount / 10 ** currencyDigits(x.currency),
                })),
                onItsWay: b.balance.incoming.map((x) => ({
                  currency: x.currency,
                  amount: x.amount / 10 ** currencyDigits(x.currency),
                  ...(x.count === undefined ? {} : { charges: x.count }),
                })),
              }
            : { unread: 'the gateway did not answer or the key cannot read the balance' }),
        })),
        ...(data.unconverted.length > 0 ? { leftOutCurrencies: data.unconverted } : {}),
        ...(data.complete ? {} : { incomplete: true }),
      }
    },
  },
  {
    name: 'money_breakdown',
    needs: [['money', 'read']],
    title: 'Revenue by plan, country and channel; why they canceled',
    description:
      'Where the revenue comes from and why subscriptions end, for a period. byPlan, byCountry, byChannel: revenue (paid less refunded, each payment at its day rate), share of revenue in percent, customers who paid, and MRR and subscriptions at the end of the period (trials out); the 10 largest, the rest summed as key "*". Plan: the gateway plan or product id, with its name when the gateway lists it (Asaas: the subscription description); a renewal counts under its subscription plan. Country: ISO code from the billing address or card (Stripe), address (Paddle), store account (RevenueCat), BR for Asaas and AbacatePay; else the last one known for the same customer. Channel: the store for apps sold through RevenueCat (app_store, play_store...), else the gateway. key "" means not known. cancellations: subscriptions that ended in the period (trials that never paid out) by reason, with the MRR they had: Stripe cancellation feedback (too_expensive, unused...), RevenueCat expiration reasons, payment_failed (said or inferred from a refused charge in the 30 days before), voluntary (no reason given), "" (not known). Amounts in the organization currency.',
    input: z.object({
      product,
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('30d')
        .describe('today, 24h, 7d or 30d (default). from and to choose days instead.'),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadMoneyBreakdown(orgId, input.product ? scope.map((p) => p.id) : null, {
        period: choiceOf(input),
      })
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      const share = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
      const rows = (list: typeof data.plan, plan = false) =>
        list.map((r) => ({
          key: r.key,
          ...(plan && r.key !== '*' && r.key !== ''
            ? { name: data.planNames[`${r.connectionId}:${r.key}`] ?? null }
            : {}),
          revenue: major(r.revenue),
          sharePercent: share(r.share),
          customers: r.customers,
          mrr: major(r.mrr),
          subscriptions: r.subscriptions,
        }))
      return {
        currency: data.currency,
        period: { from: data.period.from, to: data.period.to },
        mrrAt: data.mrrAt,
        byPlan: rows(data.plan, true),
        byCountry: rows(data.country),
        byChannel: rows(data.channel),
        cancellations: {
          ended: data.cancellations.total,
          mrrLost: major(data.cancellations.mrr),
          byReason: data.cancellations.rows.map((r) => ({
            reason: r.reason,
            count: r.count,
            sharePercent: share(r.share),
            mrr: major(r.mrr),
          })),
        },
        ...(data.unconverted.length > 0 ? { leftOutNoRate: data.unconverted } : {}),
        ...(data.complete ? {} : { partial: true }),
      }
    },
  },
  {
    name: 'credits',
    needs: [['money', 'read']],
    title: 'Credits used and left',
    description:
      'Credits (credit packs, prepaid usage) the apps report on their events: $credits_used (spent by the event), $credits_added (bought or given) and $credits_left (the balance after it, as the app counts it). used and added in the period; left: the last balance each holder reported in the last year, summed (credits sold, not spent yet); out: holders at zero after spending in the last 30 days; low: holders with less left than they spent in the last 30 days. topUsers: who spent most in the period (customer is the $customer, null for a person). reporting false when no product sends credits.',
    input: z.object({
      product,
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('30d')
        .describe('today, 24h, 7d or 30d (default). from and to choose days instead.'),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadMoneyCredits(orgId, input.product ? scope.map((p) => p.id) : null, {
        period: choiceOf(input),
      })
      return {
        period: { from: data.period.from, to: data.period.to },
        reporting: data.totals !== null,
        ...(data.totals ? { totals: data.totals } : {}),
        byProduct: data.byProduct.map(({ projectId: _, name: __, slug, ...rest }) => ({
          product: slug,
          ...rest,
        })),
        topUsers: data.holders.map((h) => ({
          product: h.product.slug,
          customer: h.customer || null,
          used: h.used,
          left: h.left,
          usedLast30Days: h.recent,
        })),
        ...(data.complete ? {} : { partial: true }),
      }
    },
  },
  {
    name: 'costs',
    needs: [['costs', 'read']],
    title: 'Costs and margin',
    description:
      'What the products cost (AI providers and fixed bills, split between products, plus the usage the apps report with $cost events), revenue and margin for a period against the period before, this month forecast against budgets, AI spend today against its average, the usage the apps reported per provider and item at list price and after the free tiers set with set_usage_price, how much of each free tier this period used, and cost, revenue and margin per customer the apps named with $customer, least profitable first. Amounts in the organization currency unless said otherwise.',
    input: z.object({
      product,
      period: z
        .enum(['today', 'month', '7d', '30d'])
        .default('month')
        .describe(
          'today, month (this calendar month, default), 7d or 30d. from and to choose days instead.',
        ),
      from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const data = await loadCosts(orgId, input.product ? scope.map((p) => p.id) : null, {
        period: choiceOf(input),
      })
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      return {
        currency: data.currency,
        period: { from: data.period.from, to: data.period.to },
        totals: {
          spend: major(data.totals.spend),
          revenue: major(data.totals.revenue),
          marginPercent: oneDecimal(data.totals.margin),
        },
        previous: {
          spend: major(data.previous.spend),
          marginPercent: oneDecimal(data.previous.margin),
        },
        month: {
          spent: major(data.month.spent),
          forecast: major(data.month.forecast),
          ...(data.month.budget
            ? {
                budget: major(data.month.budget.amount),
                budgetForecast: major(data.month.budget.forecast),
              }
            : {}),
        },
        aiToday: {
          spend: major(data.ai.today),
          dailyAverage: major(data.ai.average),
          ...(data.ai.top ? { furthestAbove: data.ai.top } : {}),
        },
        byProduct: data.byProduct.map((p) => ({
          product: p.project.slug,
          cost: major(p.cost),
          revenue: major(p.revenue),
          marginPercent: oneDecimal(p.margin),
          ...(p.aiTimes ? { aiTodayTimesAverage: p.aiTimes } : {}),
          ...(p.budget ? { budget: p.budget } : {}),
        })),
        byProvider: data.byProvider.map((c) => ({
          name:
            c.provider === APP_CALLS
              ? 'AI calls the apps report (days no bill covers yet)'
              : c.name,
          provider: c.provider,
          amount: major(c.amount),
          status: c.status,
          syncedAt: c.syncedAt,
        })),
        usage: {
          note: 'Per product, provider and item in the period. listPrice is at the amounts the apps sent or the unit price set with set_usage_price; cost is what is left after the free tier, what the provider charges. Both in the organization currency.',
          listPrice: major(data.usage.list),
          cost: major(data.usage.cost),
          rows: data.usage.rows.map((r) => ({
            product: r.product.slug,
            provider: r.provider,
            item: r.item,
            unit: r.unit,
            uses: r.events,
            quantity: r.quantity,
            listPrice: major(r.list),
            cost: major(r.cost),
            ...(r.freeUnits ? { freeUnits: r.freeUnits } : {}),
            ...(r.noPrice
              ? { unitsWithoutPrice: r.noPrice, fix: 'set_usage_price with unit_price' }
              : {}),
          })),
          freeTiers: data.usage.freeTiers.map((f) => ({
            id: f.id,
            provider: f.provider,
            item: f.item,
            ...(f.account ? { account: f.account } : {}),
            products: f.products.length === 0 ? 'every product' : f.products.map((p) => p.slug),
            period: f.period,
            used: f.used,
            freeQuantity: f.terms.freeQuantity,
            freeUsed: f.freeUsed,
            ...(f.credit ? { credit: major(f.credit), creditUsed: major(f.creditUsed) } : {}),
            charged: major(f.cost),
            percentUsed: oneDecimal(f.percent),
            ...(f.state ? { state: f.state } : {}),
          })),
        },
        customers: {
          note: 'Cost is what the apps reported for the customer ($cost and AI calls with $customer); bills and fixed costs are not split by customer. Revenue is the gateway customer with the same id.',
          count: data.customerCount,
          rows: data.customers.map((c) => ({
            product: c.product.slug,
            customer: c.id,
            ...(c.name ? { name: c.name } : {}),
            revenue: major(c.revenue),
            cost: major(c.cost),
            profit: major(c.profit),
            marginPercent: oneDecimal(c.margin),
          })),
        },
        ...(data.unconverted.length > 0 ? { leftOutNoRate: data.unconverted } : {}),
        ...(data.complete ? {} : { partial: true }),
      }
    },
  },
  {
    name: 'ai_usage',
    needs: [['costs', 'read']],
    title: 'AI calls',
    description:
      'Model calls the products reported themselves (OpenTelemetry gen_ai spans, PostHog AI events, OpenRouter Broadcast) over the last days: per product and model, the calls, failures, input, output and cached tokens, and the cost in US dollars at list price unless the app sent its own. A call with the same generation id on two paths counts once; twoPaths names products that receive calls both from OpenRouter Broadcast and from the app. With by, the same calls taken apart: by feature, person (coded id), session (conversation), agent, customer or modality (kind of output), the most expensive first, calls that did not say in a row with an empty key; by speed, per model the answer time (median and 95th percentile), time to first token, tokens a second, cache share, reasoning tokens, rate-limited calls and calls answered by another model; by tools, the tools agents called from the traces (execute_tool spans and MCP tools/call); by prompts, per feature, prompt, prompt version and model the calls, failures, cost, median answer time, first and last call, and the ratings of its answers (good, bad, unrated: from $ai_metric, $ai_feedback, $ai_rating or gen_ai.evaluation.result); by loops, traces where an agent may be going round in circles (a tool 10 times or more in a row, or 50 model calls or more in one trace) with what they cost. Apart from the bills of connected AI accounts, which the costs tool reads.',
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(7)
        .describe('How many days back, 7 by default.'),
      by: z
        .enum([...AI_GROUPS, 'speed', 'tools', 'prompts', 'loops'])
        .optional()
        .describe(
          'Also take the calls apart: feature, person, session, agent, customer, modality, speed, tools, prompts (prompt versions with ratings) or loops (traces that look like an agent loop).',
        ),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const { all, scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const days = Number(input.days)
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const scope = { orgId, projectIds: chosen.map((p) => p.id), from, to }
      const by = input.by as AiDetailBy | undefined
      const [rows, paths, detail] = await Promise.all([
        aiModelUse(clickhouse, scope),
        aiCallPaths(clickhouse, scope),
        aiDetailFor(clickhouse, scope, by),
      ])
      const usd = (value: number) => Math.round(value * 1e6) / 1e6
      const round = (value: number | null) => (value === null ? null : Math.round(value))
      return {
        period: { from, to, days },
        pricesFrom: `LiteLLM price list of ${AI_PRICES_DATE}`,
        calls: rows.reduce((n, r) => n + r.calls, 0),
        costUsd: usd(rows.reduce((n, r) => n + r.cost, 0)),
        models: rows.map((r) => ({
          product: slugOf(all, r.projectId),
          provider: r.provider,
          model: r.model,
          calls: r.calls,
          failed: r.errors,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          cachedInputTokens: r.cacheReadTokens,
          costUsd: usd(r.cost),
          callsWithoutPrice: r.unpriced,
        })),
        ...(paths.length > 0
          ? {
              twoPaths: paths.map((p) => ({
                product: slugOf(all, p.projectId),
                fromOpenRouterBroadcast: p.broadcast,
                fromTheApp: p.app,
                withoutGenerationId: p.withoutId,
                note: 'Calls with the same generation id count once; calls without one may count twice. Send the OpenRouter response id as $ai_response_id (PostHog events) or gen_ai.response.id (spans), or keep only one path.',
              })),
            }
          : {}),
        ...(detail?.kind === 'group'
          ? {
              by,
              groups: detail.rows.map((r) => ({
                product: slugOf(all, r.projectId),
                key: r.key || null,
                calls: r.calls,
                failed: r.errors,
                inputTokens: r.inputTokens,
                outputTokens: r.outputTokens,
                costUsd: usd(r.cost),
              })),
            }
          : {}),
        ...(detail?.kind === 'speed'
          ? {
              by,
              speed: detail.rows.map((r) => ({
                product: slugOf(all, r.projectId),
                model: r.model,
                calls: r.calls,
                answerMsMedian: round(r.latencyP50),
                answerMsP95: round(r.latencyP95),
                firstTokenMsMedian: round(r.firstTokenP50),
                tokensPerSecond: round(r.tokensPerSecond),
                cachedInputShare:
                  r.inputTokens > 0
                    ? Math.round((r.cacheReadTokens / r.inputTokens) * 1000) / 1000
                    : null,
                reasoningTokens: r.reasoningTokens,
                rateLimited: r.rateLimited,
                answeredByAnotherModel: r.fallbacks,
                failed: r.errors,
              })),
            }
          : {}),
        ...(detail?.kind === 'tools'
          ? {
              by,
              tools: detail.rows.map((r) => ({
                product: slugOf(all, r.projectId),
                tool: r.tool,
                kind: r.kind,
                calls: r.calls,
                failed: r.errors,
                msMedian: round(r.durationP50),
                msP95: round(r.durationP95),
              })),
            }
          : {}),
        ...(detail?.kind === 'prompts'
          ? {
              by,
              prompts: detail.rows.map((r) => ({
                product: slugOf(all, r.projectId),
                feature: r.feature || null,
                prompt: r.prompt || null,
                version: r.version || null,
                model: r.model,
                calls: r.calls,
                failed: r.errors,
                costUsd: usd(r.cost),
                answerMsMedian: round(r.latencyP50),
                firstCall: r.firstAt,
                lastCall: r.lastAt,
                ratedGood: r.good,
                ratedBad: r.bad,
                ratedWithoutVerdict: r.unrated,
              })),
            }
          : {}),
        ...(detail?.kind === 'loops'
          ? {
              by,
              loops: detail.rows.map((r) => ({
                product: slugOf(all, r.projectId),
                traceId: r.traceId,
                kind: r.kind,
                name: r.name,
                times: r.times,
                startedAt: r.startedAt,
                costUsd: usd(r.cost),
              })),
            }
          : {}),
      }
    },
  },
  {
    name: 'list_sources',
    needs: [['sources', 'read']],
    title: 'Sources and their data',
    description:
      'The sources of one product (each app, site or server that sends data), with where it runs, the areas it feeds and when it last sent each kind of data in the last 30 days. Use it to check that the first data arrived after installing.',
    input: z.object({
      product: z.string().describe('Product slug or name, from list_products.'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const now = new Date()
      const [sources, last] = await Promise.all([
        listSources(db, orgId, project.id),
        sourcesLastData(clickhouse, orgId, [project.id], new Date(now.getTime() - 30 * 86_400_000)),
      ])
      return {
        product: project.slug,
        sources: sources.map((s) => {
          const seen = last.get(s.id)
          return {
            id: s.id,
            name: s.name,
            platform: s.platform,
            areas: s.areas,
            lastData: seen
              ? {
                  any: seen.any,
                  pageview: seen.pageview ?? null,
                  event: seen.event ?? null,
                  error: seen.error ?? null,
                  log: seen.log ?? null,
                }
              : null,
          }
        }),
      }
    },
  },
  {
    name: 'create_product',
    needs: [['products', 'write']],
    title: 'Create a product',
    description:
      'Creates a product by name, or returns the one with that name if it exists (existed: true). A product is one thing you sell or run (a SaaS, a site) and holds its sources.',
    input: z.object({
      name: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .describe('The product name people know, such as "Pagebird".'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db, env } = services()
      const name = String(input.name).trim()
      const all = await listProjects(db, orgId)
      const found = all.find((p) => p.name.toLowerCase() === name.toLowerCase())
      const project = found ?? (await createProject(db, orgId, { name }))
      return {
        existed: Boolean(found),
        slug: project.slug,
        name: project.name,
        url: `${panelUrl(env.OCTADASH_URL)}/p/${project.slug}`,
      }
    },
  },
  {
    name: 'create_source',
    needs: [['sources', 'write']],
    title: 'Add a source',
    description:
      "Adds a source to a product: one app, site or server that sends data, with its own key, and turns on the areas it feeds, as the panel's Set up does. Returns the existing one when the product already has a source with that name (existed: true), adding any area given. Then call source_setup for its key and code.",
    input: z.object({
      product: z.string().describe('Product slug or name, from list_products or create_product.'),
      name: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .describe('What it is, so people tell sources apart: "Site", "App", "API", "Worker".'),
      platform: z
        .enum(SOURCE_PLATFORMS)
        .describe(
          'Where its code runs. html (any page), nextjs, react (any browser app built with a bundler), wordpress, gtm (Google Tag Manager), node, python, dotnet, java, go, php, ruby, react-native (React Native or Expo app: @octadash/react-native sends screens, events and errors), mobile (native iOS, Android or Flutter app: Sentry SDK with the DSN), other.',
        ),
      areas: z
        .array(z.enum(SOURCE_AREAS))
        .optional()
        .describe(
          'What it sends: traffic, usage, errors, logs. Default: traffic for a page (the page script also brings errors and usage), errors for a server or app. A page script on a page always feeds traffic, errors and usage.',
        ),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const name = String(input.name).trim()
      const existing = (await listSources(db, orgId, project.id)).find(
        (s) => s.name.toLowerCase() === name.toLowerCase(),
      )
      const platform = existing?.platform ?? String(input.platform)
      const given = (input.areas as string[] | undefined) ?? []
      const wanted = given.length > 0 || existing ? given : defaultAreas(platform)
      const created = existing
        ? undefined
        : await createSource(db, orgId, project.id, { name, platform, areas: wanted })
      const source = existing ?? created
      if (!source) throw new Error(`No product "${String(input.product)}".`)
      if (existing) for (const area of wanted) await addSourceArea(db, orgId, source.id, area)
      const areas = sourceAreas(platform, [...(existing?.areas ?? []), ...wanted])
      // The product's cards for these areas leave "Set up", as after the panel's Set up.
      for (const area of areas)
        await setProjectArea(db, orgId, project.id, area as AreaId, 'set_up')
      return {
        existed: Boolean(existing),
        product: project.slug,
        source: { id: source.id, name: source.name, platform: source.platform, areas },
      }
    },
  },
  {
    name: 'source_setup',
    needs: [
      ['sources', 'read'],
      ['keys', 'read'],
    ],
    title: 'Install code of a source',
    description:
      "The source's public key and the exact code to install, per area it can feed: traffic (page script), errors (Sentry SDK with the DSN, or the page script), usage (track and identify), logs (OpenTelemetry), and openrouter (what to paste in OpenRouter's Observability for AI cost with no code). Public keys are meant to ship in client code; keep them in environment variables anyway.",
    input: z.object({
      product: z.string().describe('Product slug or name.'),
      source: z.string().describe('Source id or name, from create_source or list_sources.'),
    }),
    async run(input, { orgId }) {
      const { db, env } = services()
      const project = await oneProduct(orgId, String(input.product))
      const wanted = String(input.source).trim().toLowerCase()
      const sources = await listSources(db, orgId, project.id)
      const source = sources.find((s) => s.id === wanted || s.name.toLowerCase() === wanted)
      if (!source) {
        throw new Error(
          `No source "${String(input.source)}" in ${project.slug}. Sources: ${sources.map((s) => s.name).join(', ') || 'none yet'}.`,
        )
      }
      if (!source.public_key)
        throw new Error('This source has no working key. Rotate it in the panel.')
      const ingestUrl = env.OCTADASH_INGEST_URL.replace(/\/+$/, '')
      const publicKey = source.public_key
      const browserUrl = project.browser_address
      const dsn = sentryDsn(ingestUrl, publicKey, String(project.ingest_id))
      const platform = source.platform
      const browser =
        isTrafficPlatform(platform) && platform !== 'other' && platform !== 'react-native'
      const app = platform === 'react-native'
      const docs = 'https://docs.octadash.com/send-data'
      return {
        product: project.slug,
        source: { id: source.id, name: source.name, platform },
        ingestUrl,
        browserAddress: browserUrl,
        publicKey,
        dsn,
        env: { OCTADASH_KEY: publicKey, OCTADASH_HOST: ingestUrl, SENTRY_DSN: dsn },
        code: {
          ...(browser || app
            ? {
                traffic: {
                  ...trafficSnippet(platform, {
                    ingestUrl,
                    browserUrl,
                    publicKey,
                    persistent: source.visitor_mode === 'persistent',
                    local: false,
                  }),
                  docs: `${docs}/traffic`,
                },
              }
            : {}),
          ...(isErrorPlatform(platform) || platform === 'mobile'
            ? {
                errors: {
                  ...errorSnippet(errorPlatformOf(platform), {
                    ingestUrl,
                    browserUrl,
                    publicKey,
                    dsn,
                  }),
                  docs: `${docs}/errors`,
                },
              }
            : {}),
          usage: {
            ...usageSnippet(tabOf(platform), {
              ingestUrl,
              browserUrl,
              publicKey,
              hasScript: browser && hasPageScript(platform, ['traffic']),
            }),
            docs: `${docs}/product-usage`,
          },
          ...((LOG_SOURCE_PLATFORMS as readonly string[]).includes(platform)
            ? {
                logs: {
                  ...logSnippet(logTabOf(platform), {
                    ingestUrl,
                    publicKey,
                    service: serviceName(source.name),
                  }),
                  docs: `${docs}/logs`,
                },
              }
            : {}),
          openrouter: {
            ...openrouterBroadcast({ ingestUrl, publicKey }),
            how: 'AI cost with no code: in OpenRouter › Observability (Traces), add the "OpenTelemetry Collector" destination with this Endpoint and Headers, Privacy Mode on, and in its API key filter only the keys of this product.',
            docs: `${docs}/ai#openrouter-with-no-code`,
          },
        },
        ...(platform === 'node' ? { nodeSdk: `${docs}/node` } : {}),
        ...(app ? { reactNativeSdk: `${docs}/react-native` } : {}),
        check:
          'After installing, open the app once and call list_sources: lastData shows what arrived.',
      }
    },
  },
]

/** Every tool; a token sees those its scopes allow. */
/** What a new source feeds when the call names nothing: the page script on a page, errors elsewhere. */
function defaultAreas(platform: string): string[] {
  return SCRIPT_PLATFORMS.includes(platform) || platform === 'react-native'
    ? ['traffic']
    : ['errors']
}

export const MCP_TOOLS: Tool[] = withAudit([
  ...READ_AND_ADD_TOOLS,
  ...SETUP_TOOLS,
  ...OPERATION_TOOLS,
  ...ONCALL_TOOLS,
  ...AI_TOOLS,
  ...ACTION_TOOLS,
  ...POSTMORTEM_TOOLS,
  ...ACCOUNT_TOOLS,
  ...EXPENSE_TOOLS,
  ...INFRA_TOOLS,
  ...DEPLOY_TOOLS,
  ...EMAIL_TOOLS,
  ...TRACKER_TOOLS,
  ...CHART_TOOLS,
  ...GOAL_TOOLS,
  ...IMPORT_TOOLS,
  ...STORE_TOOLS,
  ...PLAY_TOOLS,
  ...SEARCH_TOOLS,
  ...CUSTOMER_TOOLS,
  ...SSO_TOOLS,
  ...TEAM_TOOLS,
  ...STATUS_TOOLS,
  ...CONFIG_TOOLS,
])

const serviceName = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'api'

/** The tools a token sees: those its scopes allow, every need of each. */
export function toolsFor(scopes: TokenScopes): McpTool<McpContext>[] {
  return MCP_TOOLS.filter((tool) =>
    tool.needs.every(([resource, need]) => allows(scopes, resource, need)),
  )
}

export function instructionsFor(scopes: TokenScopes): string {
  const parts = [
    'Questions about the products of one Octadash organization. Start with list_products; the other tools take a product slug, or none for every product. This token sees only the tools its scopes allow.',
  ]
  if (allows(scopes, 'products', 'write') && allows(scopes, 'sources', 'write')) {
    parts.push(
      'To set a product up: create_product, create_source, then source_setup for the key and the exact code to install, and list_sources to check the first data arrived.',
    )
  }
  if (allows(scopes, 'monitors', 'write')) {
    parts.push(
      'Watch each public address with create_monitor: "site" for pages, "health" for /health endpoints, "heartbeat" for scheduled jobs; check_url tries an address first.',
    )
  }
  if (allows(scopes, 'alerts', 'write')) {
    parts.push(
      'Taking an emergency, a note or closing one acts as the person who approved this app: use the ids open_emergencies returns.',
    )
  }
  parts.push(
    'Tools that change or delete something do exactly what the same button in the panel does; deleting cannot be undone, so confirm with the person first. Never ask the person to paste a secret key in the chat: for keys, new channels, members, single sign-on, the watcher and TV links, panel_page gives the page where they do it.',
  )
  return parts.join(' ')
}
