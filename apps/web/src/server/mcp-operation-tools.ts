import { promises as dnsPromises } from 'node:dns'
import { personId } from '@octadash/core'
import {
  AREA_RETENTION,
  addChartNote,
  allows,
  areaRetention,
  checkEventAlert,
  checkMetricAlert,
  cleanRunbook,
  clickReport,
  closeIncident,
  confirmDomainByOwner,
  csatOf,
  deleteArtifactBundle,
  deleteChartNote,
  deleteEventAlert,
  deleteFunnel,
  deleteLogSearch,
  deleteMetricAlert,
  deleteSegment,
  deleteSurvey,
  erasePerson,
  erasePersonProfiles,
  getChartNote,
  getIncident,
  getIssue,
  getOrganizationSettings,
  getSegment,
  getSummarySettings,
  getSurvey,
  INCIDENT_KINDS,
  type IncidentKind,
  type IssueAction,
  lastSecurityRuns,
  listArtifactBundles,
  listChannels,
  listChartNotes,
  listCodeHosts,
  listCodeRepos,
  listDomainProofs,
  listEventAlerts,
  listFindings,
  listFunnels,
  listKeyEvents,
  listLogSearches,
  listMembers,
  listMetricAlerts,
  listProjectDomains,
  listRules,
  listSegments,
  listServiceWatches,
  listSignupEvents,
  listSubdomains,
  listSurveys,
  loginEventCandidates,
  loginFailureTotals,
  METRIC_AGGS,
  NOTICE_KINDS,
  npsByWeek,
  npsOf,
  personProfile,
  personTimeline,
  productServices,
  RETENTION_AREAS,
  type RetentionArea,
  RULE_DEFAULTS,
  recordDomainProofCheck,
  recordPersonDeletion,
  removeCodeHost,
  removeDomainProof,
  resetRule,
  SIGNUP_EVENTS,
  type Survey,
  type SurveyKind,
  saveEventAlert,
  saveFunnel,
  saveLogSearch,
  saveMetricAlert,
  saveRule,
  saveSegment,
  saveSummarySettings,
  saveSurvey,
  searchPeople,
  searchVisits,
  segmentRuleOf,
  segmentSize,
  setActivation,
  setAreaRetention,
  setClickCapture,
  setCodeRepos,
  setFindingAccepted,
  setKeyEvent,
  setLoginFailedEvent,
  setNorthStar,
  setPersonProfiles,
  setProjectArea,
  setServiceWatch,
  setSignupEvent,
  setSubdomains,
  startDomainProof,
  surveyResults,
  type TokenResource,
  takeIncidents,
  trimErrors,
  trimEvents,
  trimLogs,
  updateIssue,
  userPaths,
  zonedInstant,
} from '@octadash/db'
import { sourceMapEnv } from '@octadash/snippets'
import { lookForProof } from '@octadash/uptime/domain-proof'
import { z } from 'zod'
import { ALERT_WINDOWS, eventAlertInputOf } from '@/lib/event-alerts'
import { metricAlertInputOf } from '@/lib/metric-alerts'
import { parseSteps } from '@/lib/usage'
import { buttonsAddress, hasButtons } from './chat-actions'
import { authorOf, mentionIdsOf, noteOnEmergency } from './comments'
import { services } from './context'
import { loadLifecycle } from './lifecycle'
import { tellLive } from './live'
import {
  oneProduct,
  oneProductInput,
  panelUrl,
  product,
  productsOf,
  slugOf,
  type Tool,
} from './mcp-shared'
import { loadDataQuality } from './quality'
import { isOwner } from './session'

/**
 * The tools for running the products day to day, the same changes the panel
 * makes: alert rules and the daily summary, emergencies, error issues, key
 * events and funnels, saved log searches and how long data is kept. A tool
 * that acts as a person (taking an emergency, a note) acts as whoever made
 * the token or approved the app.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOTE_MAX = 2000
const EVENT_NAME = /^[^\s].{0,199}$/
const RULE_LEVELS = ['emergency', 'signal', 'off'] as const

const channelsInput = z
  .array(z.string())
  .optional()
  .describe('Channel names or ids, from list_channels. Leave out or empty for every channel.')

/** Channel ids from names or ids; null means every channel, as in the panel. */
async function channelIds(orgId: string, chosen: unknown): Promise<string[] | null> {
  const names = Array.isArray(chosen) ? chosen.map(String) : []
  if (names.length === 0) return null
  const all = await listChannels(services().db, orgId)
  return names.map((name) => {
    const wanted = name.trim().toLowerCase()
    const found = all.find((c) => c.id === wanted || c.name.toLowerCase() === wanted)
    if (!found) {
      throw new Error(
        `No channel "${name}". Channels: ${all.map((c) => c.name).join(', ') || 'none yet'}.`,
      )
    }
    return found.id
  })
}

/** The services of a product in the last week (and the ones set by hand), with how each is watched. */
async function serviceWatchList(orgId: string, projectId: string) {
  const { db, clickhouse } = services()
  const since = new Date(Date.now() - 8 * 86_400_000)
  const [heard, watches] = await Promise.all([
    productServices(clickhouse, orgId, projectId, since).catch(() => []),
    listServiceWatches(db, orgId, projectId),
  ])
  const names = [...new Set([...heard.map((s) => s.service), ...watches.map((w) => w.service)])]
  return names.map((service) => {
    const watch = watches.find((w) => w.service === service)
    const last = heard.find((s) => s.service === service)?.last
    return {
      service,
      lastData: last ? last.toISOString() : null,
      watch: watch?.mode ?? 'auto',
      ...(watch?.mode === 'fixed' ? { minutes: watch.minutes } : {}),
    }
  })
}

async function channelNames(orgId: string, ids: string[] | null) {
  if (!ids) return 'every channel'
  const all = await listChannels(services().db, orgId)
  return ids.map((id) => all.find((c) => c.id === id)?.name ?? id)
}

function uuidOf(value: unknown, what: string) {
  const id = String(value ?? '').trim()
  if (!UUID.test(id)) throw new Error(`Give the ${what} id, as the list tools return it.`)
  return id
}

function noteOf(value: unknown, what: string) {
  const note = String(value ?? '').trim()
  if (!note) throw new Error(`Write ${what}.`)
  if (note.length > NOTE_MAX) throw new Error(`At most ${NOTE_MAX} characters.`)
  return note
}

/** Each retention name and the token items its data belongs to. */
const RETENTION_ITEMS: Record<RetentionArea, TokenResource[]> = {
  events: ['traffic', 'usage'],
  errors: ['errors'],
  logs: ['logs'],
}

const TRIM = { errors: trimErrors, logs: trimLogs, events: trimEvents }

export const OPERATION_TOOLS: Tool[] = [
  {
    name: 'list_channels',
    needs: [['alerts', 'read']],
    title: 'Alert channels',
    description:
      'The channels alerts and the daily summary can go to (e-mail, Telegram, Slack, Discord, Teams, Google Chat, ntfy, Pushover, PagerDuty, webhook): name, kind, whether it is on, and whether its messages carry the "I\'m on it" and "Resolved" buttons. For Slack and Discord with buttons, buttons_address is what to paste in the chat app (Slack: Interactivity Request URL; Discord: Interactions Endpoint URL). Never their secrets.',
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db, env } = services()
      const all = await listChannels(db, orgId)
      return {
        channels: all.map((c) => {
          const config = (c.config as Record<string, unknown>) ?? {}
          const buttons = hasButtons(
            c.integration,
            config,
            Object.keys((c.secrets as object) ?? {}),
          )
          return {
            id: c.id,
            name: c.name,
            kind: c.integration,
            enabled: c.enabled,
            buttons,
            ...(buttons && c.integration !== 'telegram'
              ? { buttons_address: buttonsAddress(env.OCTADASH_URL, c.integration, c.id) }
              : {}),
          }
        }),
      }
    },
  },
  {
    name: 'list_alert_rules',
    needs: [['alerts', 'read']],
    title: 'Alert rules',
    description:
      "What opens an emergency or a signal, and where it goes: the organization's rules, or one product's (with overridden: true where the product has its own). With a product, also its services (the service.name of its logs, traces and metrics in the last week) and how Service went quiet watches each: auto, off or fixed minutes. Also the daily summary's settings.",
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for the defaults.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const rules = await listRules(db, orgId, project?.id ?? null)
      const summary = await getSummarySettings(db, orgId)
      const watched = project ? await serviceWatchList(orgId, project.id) : null
      return {
        scope: project?.slug ?? 'organization',
        ...(watched ? { services: watched } : {}),
        rules: await Promise.all(
          rules.map(async (rule) => ({
            kind: rule.kind,
            level: rule.level,
            params: rule.params,
            channels: await channelNames(orgId, rule.channelIds),
            ...(rule.runbook ? { runbook: rule.runbook } : {}),
            ...(project ? { overridden: rule.overridden } : {}),
          })),
        ),
        dailySummary: {
          enabled: summary.enabled,
          hour: summary.hour,
          channels: await channelNames(orgId, summary.channelIds),
        },
      }
    },
  },
  {
    name: 'set_alert_rule',
    needs: [['alerts', 'write']],
    title: 'Change an alert rule',
    description: `Sets one rule's level (emergency, signal or off), its numbers and its channels, for the organization or, with a product, for that product only. With a product, reset: true makes it follow the organization's rule again. Kinds and their numbers: ${INCIDENT_KINDS.map(
      (kind) => {
        const params = Object.keys(RULE_DEFAULTS[kind].params)
        return params.length ? `${kind} (${params.join(', ')})` : kind
      },
    ).join(
      '; ',
    )}. new_issue is a notice: emergency or off. Numbers left out keep their current value. runbook is what to do when it opens, shown on the emergency and in its first message ("" removes it); a monitor's own runbook wins over it.`,
    input: z.object({
      kind: z.enum(INCIDENT_KINDS as [IncidentKind, ...IncidentKind[]]),
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
      level: z.enum(RULE_LEVELS).optional(),
      params: z.record(z.string(), z.number()).optional(),
      channels: channelsInput,
      reset: z.boolean().optional(),
      runbook: z.string().max(4000).optional().describe('Plain text, up to 4,000 characters.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const kind = input.kind as IncidentKind
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      if (input.reset) {
        if (!project) throw new Error('reset needs a product.')
        await resetRule(db, orgId, project.id, kind)
        return { product: project.slug, kind, follows: 'organization' }
      }
      const current = (await listRules(db, orgId, project?.id ?? null)).find((r) => r.kind === kind)
      const level = (input.level as (typeof RULE_LEVELS)[number] | undefined) ?? current?.level
      if (!level) throw new Error('Give a level.')
      if (NOTICE_KINDS.includes(kind) && level === 'signal')
        throw new Error(`${kind} is a notice: emergency (send it) or off.`)
      const given = (input.params ?? {}) as Record<string, number>
      const params: Record<string, number> = {}
      for (const key of Object.keys(RULE_DEFAULTS[kind].params)) {
        const value = key in given ? given[key] : current?.params[key]
        // A multiple or a minimum of 0 would fire on every error.
        const min = [
          'times',
          'events',
          'expected',
          'longest',
          'silence',
          'before',
          'errors',
          'watch',
          'checks',
          'fall',
          'expect',
          'after',
          'span',
          'traffic',
          'quiet',
          'usual',
          'cancels',
          'hit',
          'weekly',
        ].includes(key)
          ? 1
          : 0
        if (!Number.isInteger(value) || (value as number) < min || (value as number) > 1440)
          throw new Error(`${key} must be a whole number from ${min} to 1440.`)
        params[key] = value as number
      }
      const unknown = Object.keys(given).filter((key) => !(key in RULE_DEFAULTS[kind].params))
      if (unknown.length) throw new Error(`${kind} has no ${unknown.join(', ')}.`)
      const channels =
        input.channels === undefined
          ? (current?.channelIds ?? null)
          : await channelIds(orgId, input.channels)
      if (input.runbook !== undefined && NOTICE_KINDS.includes(kind))
        throw new Error(`${kind} is a notice: it has no runbook.`)
      const runbook = input.runbook === undefined ? undefined : cleanRunbook(String(input.runbook))
      if (runbook === undefined && input.runbook !== undefined)
        throw new Error('A runbook has up to 4,000 characters.')
      const saved = await saveRule(db, orgId, project?.id ?? null, kind, {
        level,
        params,
        channelIds: channels,
        runbook,
      })
      if (!saved) throw new Error('Product not found.')
      return {
        scope: project?.slug ?? 'organization',
        kind,
        level,
        params,
        channels: await channelNames(orgId, channels),
        ...(runbook !== undefined ? { runbook } : {}),
      }
    },
  },
  {
    name: 'set_service_watch',
    needs: [['alerts', 'write']],
    title: 'Change how a service is watched',
    description:
      'How "Service went quiet" (service_silent) watches one service of a product, the service.name of its logs, traces and metrics. auto: the rule, only at times it sends on almost every day, after a multiple (longest) of the longest quiet it had at that time on the last 7 days. off: never opens (a service that logs only when it starts or fails; turning it off closes its open emergency). fixed: opens after `minutes` (1 to 1440) without data at any hour (a worker that must send all the time). list_alert_rules with the product lists its services.',
    input: z.object({
      product: z.string().describe('Product slug or name.'),
      service: z.string().min(1).max(200),
      watch: z.enum(['auto', 'off', 'fixed']),
      minutes: z.number().int().min(1).max(1440).optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const watch = input.watch as 'auto' | 'off' | 'fixed'
      if (watch === 'fixed' && input.minutes === undefined)
        throw new Error('fixed needs minutes (1 to 1440).')
      const service = String(input.service).trim()
      await setServiceWatch(services().db, orgId, project.id, service, {
        mode: watch,
        minutes: input.minutes as number | undefined,
      })
      return {
        product: project.slug,
        service,
        watch,
        ...(watch === 'fixed' ? { minutes: input.minutes } : {}),
      }
    },
  },
  {
    name: 'security_findings',
    needs: [['monitors', 'read']],
    title: 'Security findings',
    description:
      'What the daily security checks found on the sites, APIs and domains the monitors watch: missing security headers (hsts, csp, frame, nosniff, referrer), cookies without Secure, HttpOnly or SameSite, email records (spf, dmarc), domain registrations about to expire (domain_expiry) and the TLS of each https server: old versions accepted (tls_old), weak ciphers (tls_cipher), a short key (tls_key), a self-signed certificate (tls_self_signed), an incomplete chain (tls_chain), a certificate its authority revoked (tls_revoked, critical, read from its CRL or OCSP responder); orphan_subdomain and subdomain_new; and, only on domains the organization proved (domains, prove_domain), the active checks: a public .env (exposed_env), .git folder (exposed_git), database dump (exposed_sql) or Apache server-status (exposed_status), public source maps (source_map), and database ports open to the internet (open_port: 5432, 3306, 6379, 27017, 8123, 9000; not judged on the server Octadash runs on); and vulnerable_dependency, a package at the exact version the lockfile of a repository pins with a known advisory from OSV.dev (repositories lists them and their product). New findings of each severity also raise the security_critical, security_high, security_medium and security_low rules (set_alert_rule). Each finding has its severity, since when, and its state: open, reopened (it came back after it was fixed) or accepted (with the reason). state "resolved" lists the fixed ones instead. accept_finding accepts a risk.',
    input: z.object({
      product,
      state: z
        .enum(['active', 'resolved'])
        .optional()
        .describe('active (default): open, reopened and accepted.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = scope.map((p) => p.id)
      const [findings, runs] = await Promise.all([
        listFindings(db, orgId, ids, input.state === 'resolved' ? ['resolved'] : undefined),
        lastSecurityRuns(db, ids),
      ])
      return {
        lastChecked: scope.map((p) => ({ product: p.slug, at: runs.get(p.id) ?? null })),
        findings: findings.map((f) => ({
          id: f.id,
          product: slugOf(all, f.projectId),
          check: f.check,
          asset: f.asset,
          severity: f.severity,
          state: f.state,
          detail: f.detail,
          firstSeen: f.firstSeenAt,
          lastSeen: f.lastSeenAt,
          resolvedAt: f.resolvedAt,
          acceptedReason: f.acceptedReason,
        })),
      }
    },
  },
  {
    name: 'accept_finding',
    needs: [['monitors', 'write']],
    title: 'Accept or reopen a security finding',
    description:
      'Accepts the risk of one finding from security_findings, with the reason everyone will see (a cookie your scripts must read, a domain that sends no email), or takes the acceptance back (accepted false), which puts it back in the list until a check finds it fixed. Same as Accept risk and Undo in Security.',
    input: z.object({
      finding: z.string().describe('The finding id from security_findings.'),
      accepted: z.boolean().default(true),
      reason: z
        .string()
        .max(1000)
        .optional()
        .describe('Why the risk is acceptable. Needed to accept.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const accepted = input.accepted !== false
      const changed = await setFindingAccepted(services().db, orgId, String(input.finding), {
        accepted,
        reason: input.reason as string | undefined,
        userId,
      })
      if (!changed)
        throw new Error(
          accepted
            ? 'No open finding with this id. List them with security_findings.'
            : 'No accepted finding with this id.',
        )
      return { finding: input.finding, state: accepted ? 'accepted' : 'open' }
    },
  },
  {
    name: 'seo_findings',
    needs: [['monitors', 'read']],
    title: 'SEO findings and visits from search',
    description:
      'What the daily SEO checks found on the pages the site monitors watch, as SEO in the panel shows: a site meant to be found hidden from search (robots_blocks_all, noindex, robots_error, all critical), robots.txt or sitemap missing or unreadable (robots_missing, sitemap_missing, sitemap_invalid), sitemap pages that are broken, redirect or say noindex (sitemap_broken, sitemap_redirects, sitemap_noindex), canonical missing or pointing elsewhere, title missing or too long or short, description or html lang missing, link previews missing or with a broken image (open_graph_missing, open_graph_image_broken), JSON-LD missing or broken, and broken links to the same site. A site with noindex or robots.txt shut and no sitemap counts as not meant to be found (an app behind a login): one low not_for_search finding and nothing else. Each finding has its severity, since when, state (open, reopened, accepted: set aside with the reason) and what the check saw. Also the visits from search engines of each product in the last 7 whole days against a usual week (the 4 weeks before); a fall opens the organic_dropped signal, a hidden site the seo_blocked one (set_alert_rule). state "resolved" lists the fixed findings. set_seo_finding_aside sets one aside.',
    input: z.object({
      product,
      state: z
        .enum(['active', 'resolved'])
        .optional()
        .describe('active (default): open, reopened and set aside.'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = scope.map((p) => p.id)
      const [findings, runs, visits] = await Promise.all([
        listFindings(db, orgId, ids, input.state === 'resolved' ? ['resolved'] : undefined, 'seo'),
        lastSecurityRuns(db, ids, 'seo'),
        searchVisits(clickhouse, orgId, ids, new Date()).catch(() => []),
      ])
      return {
        lastChecked: scope.map((p) => ({ product: p.slug, at: runs.get(p.id) ?? null })),
        visitsFromSearch: visits.map((v) => ({
          product: slugOf(all, v.projectId),
          last7Days: v.week,
          usualWeek: Math.round(v.usualWeek * 10) / 10,
        })),
        findings: findings.map((f) => ({
          id: f.id,
          product: slugOf(all, f.projectId),
          check: f.check,
          page: f.asset,
          severity: f.severity,
          state: f.state,
          detail: f.detail,
          firstSeen: f.firstSeenAt,
          lastSeen: f.lastSeenAt,
          resolvedAt: f.resolvedAt,
          asideReason: f.acceptedReason,
        })),
      }
    },
  },
  {
    name: 'set_seo_finding_aside',
    needs: [['monitors', 'write']],
    title: 'Set an SEO finding aside or back',
    description:
      'Sets one finding from seo_findings aside, with the reason everyone will see (an app behind a login is not meant to be found, a page left without a description on purpose), or takes it back (aside false), which puts it back in the list until a check finds it fixed. Same as Set aside and Undo in SEO.',
    input: z.object({
      finding: z.string().describe('The finding id from seo_findings.'),
      aside: z.boolean().default(true),
      reason: z.string().max(1000).optional().describe('Why it is fine. Needed to set aside.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const aside = input.aside !== false
      const changed = await setFindingAccepted(
        services().db,
        orgId,
        String(input.finding),
        { accepted: aside, reason: input.reason as string | undefined, userId },
        'seo',
      )
      if (!changed)
        throw new Error(
          aside
            ? 'No open finding with this id. List them with seo_findings.'
            : 'No finding set aside with this id.',
        )
      return { finding: input.finding, state: aside ? 'accepted' : 'open' }
    },
  },
  {
    name: 'login_failures',
    needs: [['monitors', 'read']],
    title: 'Failed logins',
    description:
      'Failed logins per product, as Security › Failed logins shows: the event each product sends when a login fails (null until someone picks it; Octadash never guesses), how many came in the last 24 hours and 7 days, and the event names of the last 30 days that look like a failed login, to pick from with set_login_event. The login_failures rule (set_alert_rule, a signal by default) opens when an hour has at least its failures and its times the hourly normal of the week before.',
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const { db, clickhouse } = services()
      const ids = scope.map((p) => p.id)
      const rows =
        ids.length === 0
          ? []
          : await db
              .selectFrom('project')
              .select(['id', 'login_failed_event'])
              .where('org_id', '=', orgId)
              .where('id', 'in', ids)
              .execute()
      const events = new Map(rows.map((r) => [r.id, r.login_failed_event]))
      const now = new Date()
      const chosen = ids.flatMap((id) => {
        const event = events.get(id)
        return event ? [{ projectId: id, event }] : []
      })
      const [totals, candidates] = await Promise.all([
        loginFailureTotals(clickhouse, orgId, chosen, now),
        loginEventCandidates(clickhouse, orgId, ids, now),
      ])
      return {
        products: scope.map((p) => ({
          product: p.slug,
          event: events.get(p.id) ?? null,
          last24Hours: totals.get(p.id)?.day ?? null,
          last7Days: totals.get(p.id)?.week ?? null,
          candidates: candidates.get(p.id) ?? [],
        })),
      }
    },
  },
  {
    name: 'data_quality',
    needs: [['sources', 'read']],
    title: 'Data quality',
    description:
      'Whether what the products send can be trusted, as the Data quality page shows: what to fix first (findings, most serious first: data waiting inside Octadash, properties that went missing from an event, requests refused, a kind of data that stopped, test data in production, copies, invalid requests, clocks ahead, late events, sources that send nothing); per product, items of each kind in 7 days and the last arrival, delays of the last 24 hours in seconds (from the app and inside Octadash, median and 95th percentile), copies, test data, properties gone and what the ingest left out on purpose in 7 days with the reason; per source, the last data and this month invalid and refused requests. Counts of copies and test data are estimated from a share of the events when a product sends over 2 million a day (sampled below 1). The products_quiet rule (set_alert_rule) opens when several steady products stop sending events at once.',
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const report = await loadDataQuality(orgId, scope)
      const slug = new Map(scope.map((p) => [p.id, p.slug]))
      const sourceName = new Map(report.sources.map((s) => [s.id, s.name]))
      return {
        findings: report.findings.map((f) => ({
          kind: f.kind,
          severity: f.severity,
          product: slug.get(f.projectId) ?? null,
          source: f.sourceId ? (sourceName.get(f.sourceId) ?? null) : null,
          ...f.values,
        })),
        products: report.products.map((p) => ({
          product: p.slug,
          coverage: p.coverage,
          delaySeconds: p.delay,
          duplicates: p.duplicates,
          sampled: p.sampled,
          testData: p.testData,
          missingProperties: p.missing,
          leftOut: p.leftOut,
        })),
        sources: report.sources.map((s) => ({
          product: slug.get(s.projectId) ?? null,
          source: s.name,
          last: s.last,
          invalidRequests: report.counts ? s.invalid : null,
          refused: report.counts ? { overRate: s.overRate, overQuota: s.overQuota } : null,
        })),
        month: report.month,
      }
    },
  },
  {
    name: 'set_login_event',
    needs: [['monitors', 'write']],
    title: 'Set the failed-login event',
    description:
      'Picks the event a product sends when a login fails, so Security counts failed logins and the login_failures signal can open; event null stops counting. Use a name login_failures lists under candidates, or the one the app will send. Same as Choose the event in Security › Failed logins.',
    input: z.object({
      product: oneProductInput,
      event: z.string().min(1).max(200).nullable().describe('The event name, or null to stop.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const event = (input.event as string | null)?.trim() || null
      await setLoginFailedEvent(services().db, orgId, project.id, event)
      return { product: project.slug, event }
    },
  },
  {
    name: 'repositories',
    needs: [['monitors', 'read']],
    title: 'Repositories',
    description:
      'The code host connections, GitHub, GitLab (gitlab.com or a self-managed one, its address in baseUrl) or Bitbucket (a read-only token each, added only in the panel: Security › Repositories › Connect a code host; never ask for the token in the chat) and every repository they reach: its product, or not assigned, or set aside, and what the last daily read of its lockfiles found (files, packages, or the error). Only repositories with a product are read; their vulnerable packages are in security_findings as vulnerable_dependency. set_repositories assigns them; remove_code_host removes a connection.',
    input: z.object({
      product,
      state: z
        .enum(['all', 'not_assigned', 'assigned', 'set_aside'])
        .optional()
        .describe('all (default), or only one kind.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const { db } = services()
      const [hosts, repos] = await Promise.all([
        listCodeHosts(db, orgId),
        listCodeRepos(db, orgId, input.product ? scope.map((p) => p.id) : null),
      ])
      const state = (r: (typeof repos)[number]) =>
        r.ignored ? 'set_aside' : r.projectId ? 'assigned' : 'not_assigned'
      return {
        connections: hosts.map((h) => ({
          id: h.id,
          host: h.kind,
          baseUrl: h.baseUrl,
          account: h.name,
          tokenEndsWith: h.keyHint,
          status: h.status,
          error: h.lastError,
          readAt: h.syncedAt,
        })),
        repositories: repos
          .filter((r) => !input.state || input.state === 'all' || state(r) === input.state)
          .map((r) => ({
            id: r.id,
            repository: r.fullName,
            branch: r.defaultBranch,
            state: state(r),
            product: r.projectId ? slugOf(all, r.projectId) : null,
            lockfiles: r.lockfiles,
            packages: r.packages,
            readAt: r.scannedAt,
            error: r.scanError,
          })),
      }
    },
  },
  {
    name: 'set_repositories',
    needs: [['monitors', 'write']],
    title: 'Assign repositories',
    description:
      'Gives repositories (ids from repositories) to a product, so their lockfiles are read for vulnerable dependencies on its next daily check; or sets them aside (not code of a product), or puts them back as not assigned. Same as the list in Security › Repositories.',
    input: z.object({
      repositories: z
        .array(z.string())
        .min(1)
        .max(500)
        .describe('Repository ids from repositories.'),
      product: z.string().optional().describe('Product slug or name to give them to.'),
      setAside: z.boolean().optional().describe('true: not code of a product.'),
      unassign: z.boolean().optional().describe('true: back to not assigned.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const target = input.setAside
        ? { ignored: true as const }
        : input.unassign
          ? { unassigned: true as const }
          : input.product
            ? { projectId: (await oneProduct(orgId, String(input.product))).id }
            : null
      if (!target) throw new Error('Say where they go: product, setAside or unassign.')
      const changed = await setCodeRepos(
        services().db,
        orgId,
        input.repositories as string[],
        target,
      )
      return { changed }
    },
  },
  {
    name: 'remove_code_host',
    needs: [
      ['monitors', 'write'],
      ['monitors', 'delete'],
    ],
    title: 'Remove a code host connection',
    description:
      'Removes a code host connection (id from repositories) with its token and its repositories; their vulnerable dependencies leave Security on the next check. Cannot be undone: confirm with the person first, and remind them to revoke the token at the code host (GitHub, GitLab or Bitbucket).',
    input: z.object({ connection: z.string().describe('The connection id from repositories.') }),
    deletes: true,
    async run(input, { orgId }) {
      const removed = await removeCodeHost(services().db, orgId, String(input.connection))
      if (!removed) throw new Error('No connection with this id. List them with repositories.')
      return { removed: input.connection }
    },
  },
  {
    name: 'subdomains',
    needs: [['monitors', 'read']],
    title: 'Subdomains',
    description:
      'The subdomains certificate transparency logs (crt.sh, read once a day per domain) show under the domains the monitors use: each with its product, or not assigned, or set aside (not a product), and whether it is new (appeared after the domain was first read). Octadash never guesses whose a subdomain is; one a monitor watches goes to that product. Orphan subdomains (a CNAME to a service where it no longer exists) are in security_findings as orphan_subdomain. set_subdomains assigns them.',
    input: z.object({
      product,
      state: z
        .enum(['all', 'not_assigned', 'assigned', 'set_aside'])
        .optional()
        .describe('all (default), or only one kind.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const names = await listSubdomains(
        services().db,
        orgId,
        input.product ? scope.map((p) => p.id) : null,
      )
      const state = (s: (typeof names)[number]) =>
        s.ignored ? 'set_aside' : s.projectId ? 'assigned' : 'not_assigned'
      return {
        subdomains: names
          .filter((s) => !input.state || input.state === 'all' || state(s) === input.state)
          .map((s) => ({
            id: s.id,
            host: s.host,
            domain: s.domain,
            state: state(s),
            product: s.projectId ? slugOf(all, s.projectId) : null,
            new: s.isNew,
            firstSeen: s.firstSeenAt,
            lastSeen: s.lastSeenAt,
          })),
      }
    },
  },
  {
    name: 'set_subdomains',
    needs: [['monitors', 'write']],
    title: 'Assign or set aside subdomains',
    description:
      'Assigns subdomains from the subdomains tool to a product, sets them aside (not a product: a mail server, a provider name) or puts them back as not assigned. Same as Subdomains in Security. A new subdomain finding closes on the next check once its subdomain is assigned or set aside.',
    input: z.object({
      subdomains: z
        .array(z.string())
        .min(1)
        .max(1000)
        .describe('Subdomain ids (or hosts) from the subdomains tool.'),
      product: z.string().optional().describe('Product slug or name to assign them to.'),
      action: z
        .enum(['assign', 'set_aside', 'not_assigned'])
        .default('assign')
        .describe('assign (needs product), set_aside or not_assigned.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const action = (input.action as string | undefined) ?? 'assign'
      if (action === 'assign' && !input.product)
        throw new Error('Name the product to assign them to.')
      const known = await listSubdomains(db, orgId, null)
      const wanted = new Set((input.subdomains as string[]).map((v) => v.trim().toLowerCase()))
      const ids = known.filter((s) => wanted.has(s.id) || wanted.has(s.host)).map((s) => s.id)
      if (ids.length === 0) throw new Error('No such subdomains. List them with subdomains.')
      const project = action === 'assign' ? await oneProduct(orgId, String(input.product)) : null
      const changed = await setSubdomains(
        db,
        orgId,
        ids,
        project
          ? { projectId: project.id }
          : action === 'set_aside'
            ? { ignored: true }
            : { unassigned: true },
      )
      return { changed, action, product: project?.slug ?? null }
    },
  },
  {
    name: 'domains',
    needs: [['monitors', 'read']],
    title: 'Domains and their proof',
    description:
      "The registered domains the monitors use, each with whether it is proved to be the organization's: dns (a TXT record), owner (the owner confirmed, on installs without open sign-up), pending (record given, not found yet) or none, and the TXT record to add (name and value) once proving started. Passive checks run on any domain; the coming active checks (exposed files, open ports) will need a proved one. prove_domain starts, checks, confirms or forgets a proof.",
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { db } = services()
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const domains = await listProjectDomains(
        db,
        orgId,
        input.product ? scope.map((p) => p.id) : null,
      )
      const proofs = await listDomainProofs(db, orgId, domains)
      return {
        domains: domains.map((domain) => {
          const proof = proofs.get(domain)
          return {
            domain,
            proof: proof?.verifiedAt ? (proof.method ?? 'dns') : proof ? 'pending' : 'none',
            record: proof?.record ?? null,
            provedAt: proof?.verifiedAt ?? null,
            lastLooked: proof?.checkedAt ?? null,
          }
        }),
      }
    },
  },
  {
    name: 'prove_domain',
    needs: [['monitors', 'write']],
    title: 'Prove a domain is yours',
    description:
      "Proving a domain from the domains tool, like Prove in Security: start gives the TXT record to add at the DNS provider (the same one each time); check looks for it now (Octadash also looks every 10 minutes for two weeks); confirm is the owner's word instead of the record, only for the owner and only on an install without open sign-up; forget removes the proof.",
    input: z.object({
      domain: z.string().describe('A domain from the domains tool, such as example.com.'),
      step: z.enum(['start', 'check', 'confirm', 'forget']).default('start'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db, env } = services()
      const domain = String(input.domain).trim().toLowerCase()
      if (!(await listProjectDomains(db, orgId, null)).includes(domain))
        throw new Error('Not a domain the monitors use. List them with domains.')
      const step = (input.step as string | undefined) ?? 'start'
      const at = new Date()
      if (step === 'forget') {
        await removeDomainProof(db, orgId, domain)
        return { domain, proof: 'none' }
      }
      if (step === 'confirm') {
        const me = (await listMembers(db, orgId)).find((m) => m.userId === userId)
        if (env.OCTADASH_OPEN_SIGNUP || !me || !isOwner(me.role))
          throw new Error(
            'Only the owner can confirm, and only on an install without open sign-up. Add the TXT record instead (step start).',
          )
        await confirmDomainByOwner(db, orgId, domain, userId, at)
        return { domain, proof: 'owner' }
      }
      const proof = await startDomainProof(db, orgId, domain)
      if (step === 'start')
        return { domain, proof: proof.verifiedAt ? proof.method : 'pending', record: proof.record }
      const found = await lookForProof(dnsPromises, domain, proof.record.value)
      await recordDomainProofCheck(db, orgId, domain, found, at)
      return {
        domain,
        found,
        proof: found ? 'dns' : proof.verifiedAt ? proof.method : 'pending',
        record: proof.record,
      }
    },
  },
  {
    name: 'set_daily_summary',
    needs: [['alerts', 'write']],
    title: 'Change the daily summary',
    description:
      "Turns the daily summary on or off, sets its hour (0 to 23, the organization's time zone) and its channels. What is left out stays.",
    input: z.object({
      enabled: z.boolean().optional(),
      hour: z.number().int().min(0).max(23).optional(),
      channels: channelsInput,
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const current = await getSummarySettings(db, orgId)
      const next = {
        enabled: input.enabled === undefined ? current.enabled : Boolean(input.enabled),
        hour: input.hour === undefined ? current.hour : Number(input.hour),
        channelIds:
          input.channels === undefined
            ? current.channelIds
            : await channelIds(orgId, input.channels),
      }
      await saveSummarySettings(db, orgId, next)
      return {
        enabled: next.enabled,
        hour: next.hour,
        channels: await channelNames(orgId, next.channelIds),
      }
    },
  },
  {
    name: 'take_emergencies',
    needs: [['alerts', 'write']],
    title: 'Take emergencies ("I\'m on it")',
    description:
      "Takes open emergencies, from open_emergencies, as the person who approved this app: everyone's strip shows who is on them and since when, even when someone else had them.",
    input: z.object({
      emergencies: z.array(z.string()).min(1).describe('Emergency ids, from open_emergencies.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const ids = (input.emergencies as string[]).map((id) => uuidOf(id, 'emergency'))
      const taken = await takeIncidents(services().db, orgId, ids, userId, new Date())
      if (taken.length > 0) await tellLive(orgId, 'incidents')
      return { taken, alreadyYoursOrClosed: ids.filter((id) => !taken.includes(id)) }
    },
  },
  {
    name: 'add_emergency_note',
    needs: [['alerts', 'write']],
    title: 'Add a note to an emergency',
    description:
      'A team note on the emergency\'s timeline, as the person who approved this app. `mention` names members (name or e-mail, from `organization`) who should hear about it; "@Ana" in the note works too. They get it as they chose in Notifications, by e-mail by default.',
    input: z.object({
      emergency: z.string().describe('The emergency id, from open_emergencies.'),
      note: z.string().max(NOTE_MAX),
      mention: z.array(z.string()).optional().describe('Members to tell: names or e-mails.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const id = uuidOf(input.emergency, 'emergency')
      const note = noteOf(input.note, 'the note')
      const added = await noteOnEmergency({
        orgId,
        author: await authorOf(userId),
        incidentId: id,
        body: note,
        mentionIds: await mentionIdsOf(orgId, input.mention as string[] | undefined),
      })
      if (!added) throw new Error('No such emergency.')
      await tellLive(orgId, 'incidents')
      return { emergency: id, noted: true, mentioned: added.mentioned.map((m) => m.name) }
    },
  },
  {
    name: 'close_emergency',
    needs: [['alerts', 'write']],
    title: 'Close an emergency anyway',
    description:
      'Ends an emergency by hand, with why (a false alarm, or fixed while the checks still fail), like "Close anyway" in the panel. The ones grouped under it close too. Confirm with the person first.',
    input: z.object({
      emergency: z.string().describe('The emergency id, from open_emergencies.'),
      why: z.string().max(NOTE_MAX),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const id = uuidOf(input.emergency, 'emergency')
      const why = noteOf(input.why, 'why it closes')
      if (!(await getIncident(db, orgId, id))) throw new Error('No such emergency.')
      const closed = await closeIncident(db, orgId, id, userId, why, new Date())
      await tellLive(orgId, 'incidents')
      return { emergency: id, closed, ...(closed ? {} : { note: 'It was already closed.' }) }
    },
  },
  {
    name: 'update_issue',
    needs: [['errors', 'write']],
    title: 'Resolve, ignore or take an error issue',
    description:
      'Does what the issue page buttons do: resolve, resolveInNextRelease, ignore (until 100 more events, 50 more people, a day, or never), reopen, take ("I\'m on it", as the person who approved this app) or leave.',
    input: z.object({
      issue: z.string().describe('The issue id, from list_issues.'),
      action: z.enum(['resolve', 'resolveInNextRelease', 'ignore', 'reopen', 'take', 'leave']),
      until: z
        .enum(['events', 'people', 'day', 'never'])
        .optional()
        .describe('Ignore only: what brings it back as Regressed. Default never.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const id = uuidOf(input.issue, 'issue')
      if (!(await getIssue(db, orgId, id))) throw new Error('No such issue.')
      const now = new Date()
      let action: IssueAction
      if (input.action === 'ignore') {
        const until = String(input.until ?? 'never')
        action = {
          kind: 'ignore',
          until:
            until === 'events'
              ? { count: 100 }
              : until === 'people'
                ? { people: 50 }
                : until === 'day'
                  ? { until: now.getTime() + 86_400_000 }
                  : null,
        }
      } else {
        action = { kind: input.action as Exclude<IssueAction['kind'], 'ignore'> } as IssueAction
      }
      const changed = await updateIssue(db, orgId, id, userId, action, now)
      await tellLive(orgId, 'errors')
      const after = await getIssue(db, orgId, id)
      return { issue: id, changed, status: after?.status }
    },
  },
  {
    name: 'list_key_events',
    needs: [['key_events', 'read']],
    title: 'Key events',
    description:
      'The events marked as key (sign-up, purchase...) per product: they lead Product usage and the "key event stopped" rule watches them. Also which event counts as a sign-up: the known names, or the one a product chose (set_signup_event).',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = scope.map((p) => p.id)
      const [events, signups] = await Promise.all([
        listKeyEvents(services().db, orgId, ids),
        listSignupEvents(services().db, orgId, ids),
      ])
      return {
        keyEvents: events.map((e) => ({ product: slugOf(all, e.projectId), event: e.event })),
        signupEvents: {
          knownNames: signups.names,
          chosen: signups.custom.map((c) => ({
            product: slugOf(all, c.projectId),
            event: c.event,
          })),
        },
      }
    },
  },
  {
    name: 'set_key_event',
    needs: [['key_events', 'write']],
    title: 'Mark or unmark a key event',
    description:
      'Marks an event of a product as key (key: true), even one not seen yet, or unmarks it. Marking one sets Product usage up.',
    input: z.object({
      product: oneProductInput,
      event: z.string().max(200).describe('The event name exactly as sent, such as signed_up.'),
      key: z.boolean(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const event = String(input.event)
      if (!EVENT_NAME.test(event)) throw new Error('An event name, without a leading space.')
      await setKeyEvent(db, orgId, project.id, event, Boolean(input.key), userId)
      if (input.key) await setProjectArea(db, orgId, project.id, 'usage', 'set_up')
      return { product: project.slug, event, key: Boolean(input.key) }
    },
  },
  {
    name: 'set_signup_event',
    needs: [['key_events', 'write']],
    title: 'Choose the sign-up event',
    description:
      'Chooses the event that counts as a sign-up in a product, when the app names it differently from the names Octadash knows (signed_up, signup, sign_up, signup.completed, user_signed_up, user_signup, account_created). Leave event empty to go back to those names. Sign-ups, retention and the "Sign-ups dropped" signal read it.',
    input: z.object({
      product: oneProductInput,
      event: z
        .string()
        .max(200)
        .describe('The event name exactly as the app sends it, or empty for the known names.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const event = String(input.event ?? '').trim()
      if (event && !EVENT_NAME.test(event))
        throw new Error('An event name, without a leading space.')
      await setSignupEvent(db, orgId, project.id, event || null)
      return { product: project.slug, signupEvent: event || null, knownNames: SIGNUP_EVENTS }
    },
  },
  {
    name: 'list_funnels',
    needs: [['usage', 'read']],
    title: 'Funnels',
    description: 'The funnels of Product usage: name, steps in order and the days to finish them.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const funnels = await listFunnels(
        services().db,
        orgId,
        scope.map((p) => p.id),
      )
      return {
        funnels: funnels.map((f) => ({
          id: f.id,
          product: slugOf(all, f.projectId),
          name: f.name,
          steps: f.steps,
          windowDays: f.windowDays,
        })),
      }
    },
  },
  {
    name: 'save_funnel',
    needs: [['usage', 'write']],
    title: 'Create or change a funnel',
    description:
      'A funnel in Product usage: a name, 2 to 8 event names in order and the days people have to finish (1 to 90). With id, changes that funnel.',
    input: z.object({
      product: oneProductInput,
      id: z.string().optional().describe('To change one: its id, from list_funnels.'),
      name: z.string().trim().min(1).max(80),
      steps: z.array(z.string()).min(2).max(8),
      window_days: z.number().int().min(1).max(90),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const steps = parseSteps(
        (input.steps as string[]).map((s) => s.replace(/[\n,]/g, ' ')).join('\n'),
      )
      if (steps.length < 2) throw new Error('A funnel needs at least two steps.')
      let id: string | undefined
      if (input.id) {
        id = uuidOf(input.id, 'funnel')
        const own = await listFunnels(db, orgId, [project.id])
        if (!own.some((f) => f.id === id)) throw new Error(`No such funnel in ${project.slug}.`)
      }
      const saved = await saveFunnel(
        db,
        orgId,
        project.id,
        { name: String(input.name), steps, windowDays: Number(input.window_days) },
        userId,
        id,
      )
      if (!saved) throw new Error('No such funnel.')
      return { product: project.slug, id: saved, name: input.name, steps }
    },
  },
  {
    name: 'delete_funnel',
    needs: [
      ['usage', 'write'],
      ['usage', 'delete'],
    ],
    title: 'Delete a funnel',
    description: 'Deletes a funnel. The events stay. This cannot be undone.',
    input: z.object({
      product: oneProductInput,
      id: z.string().describe('The funnel id, from list_funnels.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const id = uuidOf(input.id, 'funnel')
      const own = await listFunnels(db, orgId, [project.id])
      if (!own.some((f) => f.id === id)) throw new Error(`No such funnel in ${project.slug}.`)
      await deleteFunnel(db, orgId, id)
      return { product: project.slug, deleted: id }
    },
  },
  {
    name: 'list_event_alerts',
    needs: [['alerts', 'read']],
    title: 'Event alerts',
    description:
      'The event alerts: a fixed limit on one event, filtered by its properties (at least or fewer than a number in a window), for one product or every product. Crossing it opens an emergency or a signal (kind event_alert) in that product.',
    input: z.object({
      product: z
        .string()
        .optional()
        .describe('Product slug or name: the alerts that watch it. Leave out for every alert.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all } = await productsOf(orgId, undefined)
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const alerts = await listEventAlerts(db, orgId, project?.id)
      return alerts.map((a) => ({
        id: a.id,
        name: a.name,
        product: a.projectId ? slugOf(all, a.projectId) : 'every product',
        event: a.event,
        filters: a.filters,
        measure: a.measure,
        measureProperty: a.measureProperty,
        comparison: a.comparison,
        threshold: a.threshold,
        windowMinutes: a.windowMinutes,
        level: a.level,
        enabled: a.enabled,
        segment: a.segmentId ?? null,
      }))
    },
  },
  {
    name: 'save_event_alert',
    needs: [['alerts', 'write']],
    title: 'Create or change an event alert',
    description: `Creates an event alert, or changes one with id (a change starts its count again from now). Example: event tool_called, filters [{property: "outcome", op: "is", value: "failed"}], comparison at_least, threshold 1, windowMinutes 60. Ops: is, is_not, contains, exists, missing, gt, lt (gt and lt take a number). measure sum adds up measureProperty instead of counting. fewer_than waits one whole window and, for every product, watches only products that sent the event in the last 7 days. The panel offers windows of ${ALERT_WINDOWS.join(', ')} minutes; any from 1 to 1440 works.`,
    input: z.object({
      id: z.string().optional().describe('To change one: its id, from list_event_alerts.'),
      product: z
        .string()
        .optional()
        .describe('Product slug or name. Leave out for every product, each on its own.'),
      name: z.string().trim().min(1).max(80),
      event: z.string().max(200).describe('The event name exactly as the app sends it.'),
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
        .describe('All must match. Default none: every event with this name counts.'),
      measure: z.enum(['count', 'sum']).optional().describe('Default count.'),
      measureProperty: z.string().max(200).optional().describe('The number property sum adds up.'),
      comparison: z.enum(['at_least', 'fewer_than']).optional().describe('Default at_least.'),
      threshold: z.number().min(0),
      windowMinutes: z.number().int().min(1).max(1440),
      level: z.enum(['emergency', 'signal']).optional().describe('Default emergency.'),
      enabled: z.boolean().optional().describe('Default true.'),
      segment: z
        .string()
        .optional()
        .describe(
          "Only the people of this segment of the alert's product (its id, from list_segments). Needs product.",
        ),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      if (input.segment) {
        const segment = await getSegment(db, orgId, uuidOf(input.segment, 'segment'))
        if (!project || segment?.projectId !== project.id)
          throw new Error(
            "No such segment in this product; list_segments names the product's segments.",
          )
      }
      const alert = eventAlertInputOf(
        {
          ...input,
          filters: ((input.filters as { value?: unknown }[] | undefined) ?? []).map((f) => ({
            ...f,
            value: String(f.value ?? ''),
          })),
        },
        project?.id ?? null,
      )
      const wrong = checkEventAlert(alert)
      if (wrong) throw new Error(`Check ${wrong}.`)
      const id = input.id ? uuidOf(input.id, 'alert') : undefined
      const saved = await saveEventAlert(db, orgId, alert, userId, id)
      if (!saved) throw new Error('No such alert.')
      return { id: saved, ...alert, product: project?.slug ?? 'every product' }
    },
  },
  {
    name: 'delete_event_alert',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete an event alert',
    description:
      'Deletes an event alert; its open emergencies close without a message. The events stay. This cannot be undone.',
    input: z.object({ id: z.string().describe('The alert id, from list_event_alerts.') }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const id = uuidOf(input.id, 'alert')
      const alert = (await listEventAlerts(db, orgId)).find((a) => a.id === id)
      if (!alert) throw new Error('No such alert.')
      await deleteEventAlert(db, orgId, id)
      return { deleted: alert.name }
    },
  },
  {
    name: 'list_metric_alerts',
    needs: [['alerts', 'read']],
    title: 'Metric alerts',
    description:
      'The metric alerts: a fixed limit on one OpenTelemetry metric read over a window (above or below a number), optionally one per value of a key, for one product or every product. Crossing it opens an emergency or a signal (kind metric_alert).',
    input: z.object({
      product: z
        .string()
        .optional()
        .describe('Product slug or name: the alerts that watch it. Leave out for every alert.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all } = await productsOf(orgId, undefined)
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const alerts = await listMetricAlerts(db, orgId, project?.id)
      return alerts.map((a) => ({
        id: a.id,
        name: a.name,
        product: a.projectId ? slugOf(all, a.projectId) : 'every product',
        metric: a.metric,
        filters: a.filters,
        agg: a.agg,
        groupBy: a.groupBy,
        comparison: a.comparison,
        threshold: a.threshold,
        windowMinutes: a.windowMinutes,
        level: a.level,
        enabled: a.enabled,
      }))
    },
  },
  {
    name: 'save_metric_alert',
    needs: [['alerts', 'write']],
    title: 'Create or change a metric alert',
    description: `Creates a metric alert, or changes one with id (a change waits one whole window from now). Example: metric queue.size, agg min, groupBy queue, comparison above, threshold 1000, windowMinutes 10 means "a queue above 1000 for 10 minutes", one emergency per queue (up to 50). agg: gauge avg, min, max, last; counter increase, rate (per second); distribution dist_avg, count. Filter keys: an attribute, service, or resource.<key>; ops is, is_not, contains, exists, missing, gt, lt. It closes when the value is back within the limit or no point arrives in the window. The panel offers windows of ${ALERT_WINDOWS.join(', ')} minutes; any from 1 to 1440 works.`,
    input: z.object({
      id: z.string().optional().describe('To change one: its id, from list_metric_alerts.'),
      product: z
        .string()
        .optional()
        .describe('Product slug or name. Leave out for every product, each on its own.'),
      name: z.string().trim().min(1).max(80),
      metric: z.string().max(200).describe('The metric name exactly as the app sends it.'),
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
        .describe('All must match. Default none: every point of the metric counts.'),
      agg: z.enum(METRIC_AGGS),
      groupBy: z
        .string()
        .max(200)
        .optional()
        .describe('A key such as queue or host.name: one emergency per value. Default none.'),
      comparison: z.enum(['above', 'below']).optional().describe('Default above.'),
      threshold: z.number(),
      windowMinutes: z.number().int().min(1).max(1440),
      level: z.enum(['emergency', 'signal']).optional().describe('Default emergency.'),
      enabled: z.boolean().optional().describe('Default true.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const alert = metricAlertInputOf(
        {
          ...input,
          filters: ((input.filters as { value?: unknown }[] | undefined) ?? []).map((f) => ({
            ...f,
            value: String(f.value ?? ''),
          })),
        },
        project?.id ?? null,
      )
      const wrong = checkMetricAlert(alert)
      if (wrong) throw new Error(`Check ${wrong}.`)
      const id = input.id ? uuidOf(input.id, 'alert') : undefined
      const saved = await saveMetricAlert(db, orgId, alert, userId, id)
      if (!saved) throw new Error('No such alert.')
      return { id: saved, ...alert, product: project?.slug ?? 'every product' }
    },
  },
  {
    name: 'delete_metric_alert',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete a metric alert',
    description:
      'Deletes a metric alert; its open emergencies close without a message. The metrics stay. This cannot be undone.',
    input: z.object({ id: z.string().describe('The alert id, from list_metric_alerts.') }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const id = uuidOf(input.id, 'alert')
      const alert = (await listMetricAlerts(db, orgId)).find((a) => a.id === id)
      if (!alert) throw new Error('No such alert.')
      await deleteMetricAlert(db, orgId, id)
      return { deleted: alert.name }
    },
  },
  {
    name: 'list_source_maps',
    needs: [['errors', 'read']],
    title: 'Source map uploads',
    description:
      "The source maps a product's builds uploaded (sentry-cli, the Sentry bundler plugins, React Native), newest first: release, how many maps and files, when it was uploaded and last used by an error. Also the variables a build needs to upload them; the token is an API token with write on errors, made in the panel (panel_page).",
    input: z.object({ product: oneProductInput }),
    async run(input, { orgId }) {
      const { db, env } = services()
      const project = await oneProduct(orgId, String(input.product))
      const uploads = await listArtifactBundles(db, orgId, project.id)
      return {
        setup: sourceMapEnv({ ingestUrl: env.OCTADASH_INGEST_URL, project: project.slug }),
        uploads: uploads.map((u) => ({
          id: u.id,
          release: u.release,
          dist: u.dist,
          maps: u.maps,
          files: u.files,
          bytes: u.bytes,
          everyProduct: u.projectIds.length === 0,
          uploadedAt: u.createdAt.toISOString(),
          lastUsedAt: u.lastUsedAt?.toISOString() ?? null,
        })),
      }
    },
  },
  {
    name: 'delete_source_map',
    needs: [
      ['errors', 'write'],
      ['errors', 'delete'],
    ],
    title: 'Remove a source map upload',
    description:
      'Removes one upload: errors from that build stop showing the source. Errors already received keep what they show. Uploading the build again brings it back.',
    input: z.object({ id: z.string().describe('The upload id, from list_source_maps.') }),
    deletes: true,
    async run(input, { orgId }) {
      const removed = await deleteArtifactBundle(services().db, orgId, uuidOf(input.id, 'upload'))
      if (!removed) throw new Error('No such upload.')
      return { deleted: input.id }
    },
  },
  {
    name: 'list_log_searches',
    needs: [['logs', 'read']],
    title: 'Saved log searches',
    description:
      'The saved Logs searches: name, query and whether Alert is on (a match opens an emergency, under the log_alert rule).',
    input: z.object({}),
    async run(_input, { orgId }) {
      const searches = await listLogSearches(services().db, orgId)
      return {
        searches: searches.map((s) => ({
          id: s.id,
          name: s.name,
          query: s.query,
          alert: s.alert,
          ...(s.alertSince ? { alertSince: s.alertSince } : {}),
        })),
      }
    },
  },
  {
    name: 'save_log_search',
    needs: [['logs', 'write']],
    title: 'Save a log search',
    description:
      'Saves a Logs search (the same query search_logs takes, such as level:error timeout), or changes one with id. alert: true opens an emergency when a new line matches.',
    input: z.object({
      id: z.string().optional().describe('To change one: its id, from list_log_searches.'),
      name: z.string().trim().min(1).max(80),
      query: z.string().trim().min(1).max(2000),
      alert: z.boolean().optional().describe('Default false.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const id = input.id ? uuidOf(input.id, 'search') : undefined
      const saved = await saveLogSearch(
        services().db,
        orgId,
        { name: String(input.name), query: String(input.query), alert: Boolean(input.alert) },
        userId,
        id,
      )
      if (!saved) throw new Error('No such search.')
      return { id: saved, name: input.name, query: input.query, alert: Boolean(input.alert) }
    },
  },
  {
    name: 'delete_log_search',
    needs: [
      ['logs', 'write'],
      ['logs', 'delete'],
    ],
    title: 'Delete a saved log search',
    description:
      'Deletes a saved search; with Alert on, its alert stops too. The log lines stay. This cannot be undone.',
    input: z.object({ id: z.string().describe('The search id, from list_log_searches.') }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const id = uuidOf(input.id, 'search')
      const search = (await listLogSearches(db, orgId)).find((s) => s.id === id)
      if (!search) throw new Error('No such search.')
      await deleteLogSearch(db, orgId, id)
      return { deleted: search.name }
    },
  },
  {
    name: 'data_kept',
    needs: [['products', 'read']],
    title: 'How long data is kept',
    description:
      'Days each product keeps its data, per part: events (Traffic and Product usage together), errors and logs, with the choices each takes.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const ids = scope.map((p) => p.id)
      const kept = Object.fromEntries(
        await Promise.all(
          RETENTION_AREAS.map(async (area) => [area, await areaRetention(db, area, ids)] as const),
        ),
      )
      return {
        choices: Object.fromEntries(RETENTION_AREAS.map((a) => [a, AREA_RETENTION[a].choices])),
        products: scope.map((p) => ({
          product: p.slug,
          days: Object.fromEntries(RETENTION_AREAS.map((a) => [a, kept[a]?.get(p.id)])),
        })),
      }
    },
  },
  {
    name: 'set_data_kept',
    needs: [['products', 'write']],
    title: 'Change how long data is kept',
    description:
      'Sets how many days a product keeps one part of its data: events (Traffic and Product usage), errors or logs, from the choices data_kept lists. A longer choice applies to what arrives next. A shorter one also deletes what is now too old, so it needs Delete on that item and the person must confirm first.',
    input: z.object({
      product: oneProductInput,
      part: z.enum(RETENTION_AREAS as [RetentionArea, ...RetentionArea[]]),
      days: z.number().int(),
    }),
    writes: true,
    async run(input, { orgId, scopes }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const area = input.part as RetentionArea
      const days = Number(input.days)
      const choices = AREA_RETENTION[area].choices as readonly number[]
      if (!choices.includes(days)) throw new Error(`${area} takes ${choices.join(', ')} days.`)
      const items = RETENTION_ITEMS[area]
      const missing = items.filter((item) => !allows(scopes, item, 'write'))
      if (missing.length) throw new Error(`This app needs write on ${missing.join(' and ')}.`)
      const before = (await areaRetention(db, area, [project.id])).get(project.id)
      if (before !== undefined && days < before) {
        const cannot = items.filter((item) => !allows(scopes, item, 'delete'))
        if (cannot.length)
          throw new Error(
            `Going from ${before} to ${days} days deletes the older data: this app needs Delete on ${cannot.join(' and ')}.`,
          )
      }
      const was = await setAreaRetention(db, orgId, project.id, area, days)
      if (was === null) throw new Error('Product not found.')
      if (days < was) await TRIM[area](clickhouse, orgId, project.id, days).catch(() => {})
      return { product: project.slug, part: area, days, before: was }
    },
  },
  {
    name: 'delete_person',
    needs: [
      ['products', 'write'],
      ['products', 'delete'],
    ],
    title: "Delete a person's data",
    description:
      'Deletes everything one product keeps about one person who asked for it (LGPD, GDPR): their events, person profile, errors, kept payloads, and logs, traces and metrics whose person attribute (enduser.id, user.id, customer...) holds the id; costs keep the amount and lose the id. id is the value the app sends for the person (user id, distinct_id, or the e-mail when used as id). Rows go within minutes and cannot come back, so the person must confirm first. Returns the rows found per table; the request is recorded with the person only as a hash, as in Product settings. The app must stop sending the id, and backups keep old data until replaced.',
    input: z.object({
      product: oneProductInput,
      id: z.string().describe('The id the app sends for the person.'),
    }),
    deletes: true,
    async run(input, { orgId, userId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const id = String(input.id ?? '').trim()
      if (!id || id.length > 200)
        throw new Error('Give the id the app sends for the person (up to 200 characters).')
      const rows = await erasePerson(clickhouse, orgId, project.id, id)
      const who = await db
        .selectFrom('auth_user')
        .select('name')
        .where('id', '=', userId)
        .executeTakeFirst()
      await recordPersonDeletion(db, {
        orgId,
        projectId: project.id,
        personHash: personId(project.id, id),
        requestedBy: `${who?.name || 'Someone'} (AI app)`,
        rows,
      })
      return {
        product: project.slug,
        rows,
        note: 'Rows are deleted in the background within minutes.',
      }
    },
  },
  {
    name: 'set_person_profiles',
    needs: [['usage', 'write']],
    title: 'Turn person profiles on or off',
    description:
      "Turns person profiles on or off in one product (off by default). On: the product keeps the id the app sends for each person (unless it looks like an e-mail or a document) and the properties set with $set (newest wins) and $set_once (first wins), and shows each person's timeline; e-mail, phone, CPF, CNPJ, password and address are still dropped. Off deletes the profiles kept and cannot be undone, so confirm with the person first.",
    input: z.object({ product: oneProductInput, on: z.boolean() }),
    writes: true,
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const on = Boolean(input.on)
      await setPersonProfiles(db, orgId, project.id, on)
      if (!on) await erasePersonProfiles(clickhouse, orgId, project.id)
      return { product: project.slug, personProfiles: on }
    },
  },
  {
    name: 'set_click_capture',
    needs: [['usage', 'write']],
    title: 'Turn click capture on or off',
    description:
      "Turns click capture on or off in one product (off by default). On: the Octadash browser script already on the product's pages starts sending, after its next page view, each click on a link, button or other control (its label or text, never a field's value, and a short selector), rage clicks (three within a second in one spot) and dead clicks (nothing changed on the page for 2.5 seconds); clicks reads them. Off stops new clicks and keeps those counted.",
    input: z.object({ product: oneProductInput, on: z.boolean() }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const on = Boolean(input.on)
      await setClickCapture(db, orgId, project.id, on)
      return { product: project.slug, clickCapture: on }
    },
  },
  {
    name: 'clicks',
    needs: [['usage', 'read']],
    title: 'Clicks of a product',
    description:
      'What people click on the pages of a product that captures clicks (set_click_capture), over the last days (7 by default, up to 90): totals of clicks, rage clicks, dead clicks and visitors who clicked; the pages with the most clicks; and, for every page or the one in page, the most clicked links and buttons, the rage clicks (three or more within a second in one spot: something did not work or was slow) and the dead clicks (nothing changed for 2.5 seconds: looks clickable but is not, or a button that does nothing), each with its text, selector, page, clicks and visitors or visits.',
    input: z.object({
      product: oneProductInput,
      days: z.number().int().min(1).max(90).optional(),
      page: z.string().max(1000).optional().describe('Only this page, as a path such as /pricing.'),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    async run(input, { orgId }) {
      const { clickhouse, env } = services()
      const project = await oneProduct(orgId, String(input.product))
      const days = Number(input.days ?? 7)
      const path = input.page ? String(input.page) : null
      const now = new Date()
      const report = await clickReport(
        clickhouse,
        {
          orgId,
          projectIds: [project.id],
          from: new Date(now.getTime() - days * 86_400_000),
          to: now,
          path,
        },
        Number(input.limit ?? 20),
      )
      const q = new URLSearchParams()
      if (path) q.set('page', path)
      if (days === 30 || days === 90) q.set('days', String(days))
      return {
        product: project.slug,
        clickCapture: project.click_capture,
        days,
        page: path,
        ...report,
        note: project.click_capture
          ? undefined
          : 'Click capture is off in this product: set_click_capture turns it on.',
        panelPage: `${panelUrl(env.OCTADASH_URL)}/p/${project.slug}/usage/clicks${q.size ? `?${q}` : ''}`,
      }
    },
  },
  {
    name: 'surveys',
    needs: [['usage', 'read']],
    title: 'Surveys of a product',
    description:
      'The in-app surveys of a product and their results over the last days (30 by default, up to 365): for each survey its id, kind (nps, csat, choice or feedback), question, options of a choice, the page and the segment it is limited to (null: every page, everyone), days after the first visit, whether it shows on the site, how many times it was shown, dismissed and answered, the answers by score or by option, the NPS (% of 9 and 10 minus % of 0 to 6) with the NPS of each week, or the CSAT average and % of 4 and 5; and the latest comments (feedback messages and comments sent with a score, masked) with their page.',
    input: z.object({
      product: oneProductInput,
      days: z.number().int().min(1).max(365).optional(),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse, env } = services()
      const project = await oneProduct(orgId, String(input.product))
      const days = Number(input.days ?? 30)
      const surveys = await listSurveys(db, orgId, [project.id])
      const now = new Date()
      const scope = {
        orgId,
        projectIds: [project.id],
        surveyIds: surveys.map((s) => s.id),
        choiceIds: surveys.filter((s) => s.kind === 'choice').map((s) => s.id),
        from: new Date(now.getTime() - days * 86_400_000),
        to: now,
      }
      const [results, weeks] = await Promise.all([
        surveyResults(clickhouse, scope),
        npsByWeek(clickhouse, {
          ...scope,
          surveyIds: surveys.filter((s) => s.kind === 'nps').map((s) => s.id),
        }),
      ])
      return {
        product: project.slug,
        days,
        surveys: surveys.map((s) => {
          const stats = results.stats.find((r) => r.surveyId === s.id)
          const scores = stats?.scores ?? {}
          return {
            id: s.id,
            kind: s.kind,
            question: s.question,
            ...(s.kind === 'choice' ? { options: s.options } : {}),
            page: s.page,
            segment: s.segmentId,
            afterDays: s.kind === 'feedback' ? null : s.afterDays,
            active: s.active,
            shown: stats?.shown ?? 0,
            dismissed: stats?.dismissed ?? 0,
            sent: stats?.sent ?? 0,
            ...(s.kind === 'choice' ? { answers: stats?.options ?? {} } : { scores }),
            ...(s.kind === 'nps'
              ? {
                  nps: npsOf(scores).nps,
                  weeks: weeks
                    .filter((w) => w.surveyId === s.id)
                    .map((w) => ({ week: w.week.toISOString().slice(0, 10), ...npsOf(w.scores) })),
                }
              : {}),
            ...(s.kind === 'csat' ? csatOf(scores) : {}),
          }
        }),
        comments: results.comments,
        panelPage: `${panelUrl(env.OCTADASH_URL)}/p/${project.slug}/usage/surveys${days === 90 || days === 365 ? `?days=${days}` : ''}`,
      }
    },
  },
  {
    name: 'save_survey',
    needs: [['usage', 'write']],
    title: 'Create or change a survey',
    description:
      "Creates an in-app survey of a product, or changes one with id. kind nps asks how likely people are to recommend the product (0 to 10), csat how satisfied they are (1 to 5): each once per person, after_days days after their first visit (0 on the first), with an optional comment after the score. kind choice asks one of 2 to 6 options, the same way. kind feedback puts a Feedback button on every page that opens a text box (the site can also call window.octadash.feedback()). active true shows it on the product's site through the Octadash browser script; a new survey starts off unless active is true. page limits it to one path, segment to the people of a segment (the list is refreshed every 10 minutes; deleting the segment turns the survey off). A change keeps what it leaves out. At most 10 per product.",
    input: z.object({
      product: oneProductInput,
      id: z.string().optional().describe('To change one: its id, from surveys.'),
      kind: z.enum(['nps', 'csat', 'choice', 'feedback']),
      question: z.string().trim().min(1).max(200),
      options: z
        .array(z.string().trim().min(1).max(80))
        .max(6)
        .optional()
        .describe('For kind choice: 2 to 6 different options.'),
      page: z
        .string()
        .max(200)
        .optional()
        .describe(
          'Only on this path, such as /pricing or /docs/* (* is any part); "" for every page.',
        ),
      segment: z
        .string()
        .optional()
        .describe('Only for the people of this segment (id from list_segments); "" for everyone.'),
      after_days: z.number().int().min(0).max(365).optional(),
      active: z.boolean().optional(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const id = input.id ? uuidOf(input.id, 'survey') : undefined
      let active = input.active
      // What a change leaves out stays as it was.
      let kept: Pick<Survey, 'options' | 'page' | 'segmentId'> = {
        options: [],
        page: null,
        segmentId: null,
      }
      if (id) {
        const own = await getSurvey(db, orgId, id)
        if (own?.projectId !== project.id) throw new Error('No such survey in this product.')
        active ??= own.active
        kept = own
      }
      const segment =
        input.segment === undefined
          ? kept.segmentId
          : input.segment
            ? uuidOf(String(input.segment), 'segment')
            : null
      const saved = await saveSurvey(
        db,
        orgId,
        project.id,
        {
          kind: input.kind as SurveyKind,
          question: String(input.question),
          afterDays: input.after_days === undefined ? undefined : Number(input.after_days),
          active: Boolean(active),
          options: (input.options as string[] | undefined) ?? kept.options,
          page: input.page === undefined ? kept.page : String(input.page),
          segmentId: segment,
        },
        userId,
        id,
      )
      if (!saved) throw new Error('No such survey in this product.')
      return { id: saved, product: project.slug, active: Boolean(active) }
    },
  },
  {
    name: 'delete_survey',
    needs: [
      ['usage', 'write'],
      ['usage', 'delete'],
    ],
    title: 'Delete a survey',
    description:
      'Deletes a survey: it stops showing on the site. Its answers stay among the product events. Cannot be undone, so confirm with the person first.',
    input: z.object({ id: z.string().describe('The survey id, from surveys.') }),
    deletes: true,
    async run(input, { orgId }) {
      const gone = await deleteSurvey(services().db, orgId, uuidOf(input.id, 'survey'))
      if (!gone) throw new Error('No such survey.')
      return { deleted: true }
    },
  },
  {
    name: 'search_people',
    needs: [['usage', 'read']],
    title: 'People of a product',
    description:
      "The people of a product that keeps person profiles, last seen first: Octadash's id for them (person), the id the app uses (null when it looked like an e-mail or a document), the name property and when they were first and last seen. query finds an exact app id (even when only its hash was kept), part of an id, or part of a property value.",
    input: z.object({
      product: oneProductInput,
      query: z
        .string()
        .max(200)
        .optional()
        .describe('Id, part of one, or part of a property value.'),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      if (!project.person_profiles)
        return { product: project.slug, personProfiles: false, people: [] }
      const people = await searchPeople(
        services().clickhouse,
        orgId,
        project.id,
        String(input.query ?? ''),
        Number(input.limit ?? 50),
      )
      return { product: project.slug, personProfiles: true, people }
    },
  },
  {
    name: 'person',
    needs: [['usage', 'read']],
    title: 'One person',
    description:
      "One person of a product that keeps person profiles, by the app's id or the person value search_people returns: the properties the app set, when they were first and last seen, and their latest events, errors and payments (payments matched by the $customer their events name, or by their id), newest first.",
    input: z.object({
      product: oneProductInput,
      id: z
        .string()
        .max(200)
        .describe("The app's id for the person, or person from search_people."),
    }),
    async run(input, { orgId }) {
      const { clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      if (!project.person_profiles)
        throw new Error('This product keeps no person profiles; set_person_profiles turns them on.')
      const profile = await personProfile(clickhouse, orgId, project.id, String(input.id ?? ''))
      if (!profile) throw new Error('No person with that id in this product.')
      const timeline = await personTimeline(clickhouse, orgId, project.id, {
        hash: profile.person,
        appId: profile.appId,
      })
      return { product: project.slug, ...profile, timeline }
    },
  },
  {
    name: 'set_activation',
    needs: [['usage', 'write']],
    title: 'Choose the activation event and inactive days',
    description:
      'Chooses, in one product, the event that means a new person got value (activation: share of sign-ups who do it within 7 days, and how long it takes) and how many days without any event make a person inactive (1 to 90, 14 by default). Leave event empty to clear it; leave inactiveDays out to keep it. The lifecycle tool and the "People going inactive" signal read them.',
    input: z.object({
      product: oneProductInput,
      event: z
        .string()
        .max(200)
        .optional()
        .describe(
          'The event name exactly as the app sends it, or empty for none. Leave out to keep it.',
        ),
      inactiveDays: z.number().int().min(1).max(90).optional(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const event = input.event === undefined ? undefined : String(input.event).trim()
      if (event && !EVENT_NAME.test(event))
        throw new Error('An event name, without a leading space.')
      const days = input.inactiveDays === undefined ? undefined : Number(input.inactiveDays)
      await setActivation(db, orgId, project.id, {
        ...(event === undefined ? {} : { event: event || null }),
        ...(days === undefined ? {} : { inactiveDays: days }),
      })
      return {
        product: project.slug,
        activationEvent: event === undefined ? project.activation_event : event || null,
        inactiveDays: days ?? project.inactive_days,
      }
    },
  },
  {
    name: 'lifecycle',
    needs: [['usage', 'read']],
    title: 'Activation, adoption and inactive people',
    description:
      "One product's activation (of the people who signed up in the period, up to 7 days ago, how many did the activation event within 7 days and the median time), key event adoption (share of active people who did each key event), and how many people went inactive (no event for inactiveDays, not back) or came back after that long. With person profiles on, it also names up to 20 of each.",
    input: z.object({
      product: oneProductInput,
      days: z
        .number()
        .int()
        .min(1)
        .max(180)
        .optional()
        .describe('The period in days, 30 by default.'),
    }),
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const data = await loadLifecycle(orgId, project, Number(input.days ?? 30))
      const { inactivePeople, reactivatedPeople, ...counts } = data.lifecycle
      return {
        product: project.slug,
        ...data,
        lifecycle: counts,
        inactivePeople: project.person_profiles ? data.inactivePeople : undefined,
        reactivatedPeople: project.person_profiles ? data.reactivatedPeople : undefined,
        personProfiles: project.person_profiles,
      }
    },
  },
  {
    name: 'list_segments',
    needs: [['usage', 'read']],
    title: 'Segments',
    description:
      "The segments of a product (named groups of people by what they did or by a profile property), each with its rule and how many people it holds now. Give a segment's id to usage, or to save_event_alert, to look only at its people.",
    input: z.object({ product: oneProductInput }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const project = await oneProduct(orgId, String(input.product))
      const segments = await listSegments(db, orgId, [project.id])
      const sizes = await Promise.all(
        segments.map((s) =>
          segmentSize(clickhouse, orgId, { ...s.rule, projectId: project.id }).catch(() => null),
        ),
      )
      return {
        product: project.slug,
        personProfiles: project.person_profiles,
        segments: segments.map((s, i) => ({
          id: s.id,
          name: s.name,
          rule: s.rule,
          people: sizes[i],
        })),
      }
    },
  },
  {
    name: 'save_segment',
    needs: [['usage', 'write']],
    title: 'Create or change a segment',
    description:
      'Creates a segment of a product, or changes one with id. Rules: {kind: "did", event, days (1 to 180), times (default 1)} is people who did the event at least that many times in the last days; {kind: "did_not", event, days} is people seen in the product who did not; {kind: "property", property, op: "is" | "contains" | "set", value} reads their profile and needs person profiles on (set_person_profiles). People are counted by the id the app sends, so visitors never identified are in no segment. Product usage, funnels, retention and event alerts can then be filtered to it.',
    input: z.object({
      product: oneProductInput,
      id: z.string().optional().describe('To change one: its id, from list_segments.'),
      name: z.string().trim().min(1).max(80),
      rule: z.object({
        kind: z.enum(['did', 'did_not', 'property']),
        event: z.string().max(200).optional(),
        days: z.number().int().min(1).max(180).optional(),
        times: z.number().int().min(1).max(10000).optional(),
        property: z.string().max(200).optional(),
        op: z.enum(['is', 'contains', 'set']).optional(),
        value: z.string().max(200).optional(),
      }),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const rule = segmentRuleOf(input.rule)
      if (!rule)
        throw new Error(
          'Check the rule: did and did_not need event and days; property needs property, op and (unless op is set) value.',
        )
      if (rule.kind === 'property' && !project.person_profiles)
        throw new Error(
          'Property segments read person profiles; set_person_profiles turns them on.',
        )
      const id = input.id ? uuidOf(input.id, 'segment') : undefined
      if (id) {
        const own = await getSegment(db, orgId, id)
        if (own?.projectId !== project.id) throw new Error('No such segment in this product.')
      }
      const saved = await saveSegment(
        db,
        orgId,
        project.id,
        { name: String(input.name), rule },
        userId,
        id,
      )
      if (!saved) throw new Error('No such segment in this product.')
      return { id: saved, product: project.slug, name: String(input.name).trim(), rule }
    },
  },
  {
    name: 'delete_segment',
    needs: [
      ['usage', 'write'],
      ['usage', 'delete'],
    ],
    title: 'Delete a segment',
    description:
      'Deletes a segment. Event alerts filtered to it go back to watching everyone. Cannot be undone, so confirm with the person first.',
    input: z.object({ id: z.string().describe('The segment id, from list_segments.') }),
    deletes: true,
    async run(input, { orgId }) {
      const gone = await deleteSegment(services().db, orgId, uuidOf(input.id, 'segment'))
      if (!gone) throw new Error('No such segment.')
      return { deleted: true }
    },
  },
  {
    name: 'set_north_star',
    needs: [['usage', 'write']],
    title: 'Choose the North Star',
    description:
      "Chooses a product's North Star: the one event that best says people get value, counted each week as the people who did it (measure people) or the times it happened (measure count). Product usage shows it on top; usage returns it. Leave event empty to clear it.",
    input: z.object({
      product: oneProductInput,
      event: z
        .string()
        .max(200)
        .describe('The event name exactly as the app sends it, or empty for none.'),
      measure: z.enum(['people', 'count']).optional().describe('Default people.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const event = String(input.event ?? '').trim()
      if (event && !EVENT_NAME.test(event))
        throw new Error('An event name, without a leading space.')
      const measure = input.measure === 'count' ? 'count' : 'people'
      await setNorthStar(services().db, orgId, project.id, { event: event || null, measure })
      return { product: project.slug, northStar: event || null, measure }
    },
  },
  {
    name: 'paths',
    needs: [['usage', 'read']],
    title: 'User paths',
    description:
      'User journeys in one product: from each person\'s first time doing event in the period, the next different events they did (or, with before, the ones that led to it), and how many people took each path, the most taken first. Page views show as "$pageview /address". People are counted by the id the app sends.',
    input: z.object({
      product: oneProductInput,
      event: z.string().max(200),
      before: z.boolean().optional().describe('The events that led to it instead of those after.'),
      depth: z.number().int().min(1).max(5).optional().describe('Steps per path, 3 by default.'),
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .describe('The period in days, 30 by default.'),
    }),
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const to = new Date()
      const days = Number(input.days ?? 30)
      const result = await userPaths(
        services().clickhouse,
        { orgId, projectIds: [project.id], from: new Date(to.getTime() - days * 86_400_000), to },
        String(input.event),
        { before: Boolean(input.before), depth: Number(input.depth ?? 3) },
      )
      return {
        product: project.slug,
        event: input.event,
        before: Boolean(input.before),
        days,
        ...result,
      }
    },
  },
  {
    name: 'list_chart_notes',
    needs: [['usage', 'read']],
    title: 'Chart notes',
    description:
      'The notes on the Product usage and Traffic charts ("launched the new plan") in a period: their time, text and product (null for every product).',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
      days: z
        .number()
        .int()
        .min(1)
        .max(400)
        .optional()
        .describe('How many days back, 30 by default.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.days ?? 30) * 86_400_000)
      const notes = await listChartNotes(
        services().db,
        orgId,
        scope.map((p) => p.id),
        from,
        new Date(to.getTime() + 366 * 86_400_000),
      )
      return notes.map((n) => ({
        id: n.id,
        at: n.at,
        text: n.text,
        product: n.projectId ? slugOf(all, n.projectId) : null,
      }))
    },
  },
  {
    name: 'add_chart_note',
    needs: [['usage', 'write']],
    title: 'Add a chart note',
    description:
      'Adds a note at a moment on the Product usage and Traffic charts of a product (or of every product when product is left out), like "launched the new pricing page", so a change in the numbers has its reason beside it. at is an ISO time; without a zone it is read in the organization\'s time zone.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
      at: z.string().max(40).describe('When, as an ISO time (2026-12-10T14:00 or with a zone).'),
      text: z.string().trim().min(1).max(140),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      const raw = String(input.at ?? '').trim()
      const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/.exec(raw)
      const at = local
        ? zonedInstant(
            local[1] as string,
            local[2] as string,
            (await getOrganizationSettings(db, orgId)).timeZone,
          )
        : new Date(raw)
      if (Number.isNaN(at.getTime())) throw new Error('Give at as an ISO time.')
      const id = await addChartNote(
        db,
        orgId,
        { projectId: project?.id ?? null, at, text: String(input.text) },
        userId,
      )
      return { id, at, text: String(input.text).trim(), product: project?.slug ?? null }
    },
  },
  {
    name: 'delete_chart_note',
    needs: [
      ['usage', 'write'],
      ['usage', 'delete'],
    ],
    title: 'Delete a chart note',
    description: 'Deletes a chart note. Cannot be undone, so confirm with the person first.',
    input: z.object({ id: z.string().describe('The note id, from list_chart_notes.') }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const note = await getChartNote(db, orgId, uuidOf(input.id, 'note'))
      if (!note) throw new Error('No such note.')
      await deleteChartNote(db, orgId, note.id)
      return { deleted: true }
    },
  },
]
