import { formatMoney } from '@octadash/core/money'
import {
  currentRunbook,
  getOrganizationSettings,
  getPostmortem,
  INCIDENT_KINDS,
  type IncidentKind,
  listActionRuns,
  listActions,
  NOTICE_KINDS,
  providerOutages,
} from '@octadash/db'
import { coolifyStatus } from '@octadash/integrations'
import type { Evidence } from '@octadash/uptime/icmp'
import { CheckIcon, DiamondIcon, TriangleIcon, XIcon } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { ActOnly } from '@/components/can-act'
import { EmergencyActions } from '@/components/emergency-actions'
import { EmergencyChart } from '@/components/emergency-chart'
import { CloseDialog, NoteForm, SameTimeForm, TakeButton } from '@/components/emergency-controls'
import { EmergencyExplain } from '@/components/emergency-explain'
import { EmergencyTimeline } from '@/components/emergency-timeline'
import { InfoTip } from '@/components/info-tip'
import { RunbookText } from '@/components/runbook-text'
import { ServiceWatchForm } from '@/components/service-watch-form'
import { serviceWatchLabels, serviceWatchOf } from '@/components/service-watches'
import { StatusIncidentDialog } from '@/components/status-page-forms'
import { Badge } from '@/components/ui/badge'
import { issueTitle } from '@/lib/errors'
import { diskLeft, TITLE_KINDS, titleValues } from '@/lib/incident-title'
import { infraWord } from '@/lib/infra'
import { moneySignalSummary } from '@/lib/money-signals'
import { describeFailure } from '@/lib/monitors'
import { SECURITY_CHECKS } from '@/lib/security-checks'
import { statusCodeOf } from '@/lib/uptime-board'
import { cn } from '@/lib/utils'
import { aiReady, loadExplanations } from '@/server/ai-explain'
import { services } from '@/server/context'
import { loadEmergency } from '@/server/emergency'
import { canManage, canOperate, requireOrg } from '@/server/session'
import { incidentPagesFor } from '@/server/status-page'
import { emergencyDraft } from '@/server/trackers'
import { ExternalIssueLinks, OpenIssueButton } from '@/views/external-issues'
import { MoneySignalDetails } from '@/views/money-signal-details'
import { duration } from '@/views/overview-parts'

const KINDS = TITLE_KINDS

/** A number the check saved, or 0. */
const num = (value: unknown) => (typeof value === 'number' ? value : 0)

const AREA_OF: Record<Kind | 'other', string> = {
  monitor_down: 'uptime',
  monitor_slow: 'uptime',
  heartbeat_missed: 'uptime',
  provider_down: 'uptime',
  cert_expiring: 'uptime',
  domain_expiring: 'uptime',
  container_down: 'uptime',
  container_restarting: 'uptime',
  disk_filling: 'uptime',
  deploy_failed: 'uptime',
  deploy_errors: 'errors',
  deploy_signups: 'usage',
  deploy_security: 'security',
  traffic_no_signups: 'usage',
  traffic_no_charges: 'money',
  churn_after_errors: 'money',
  ai_outgrows_revenue: 'costs',
  error_spike: 'errors',
  key_event_stopped: 'usage',
  service_silent: 'logs',
  log_alert: 'logs',
  event_alert: 'usage',
  metric_alert: 'logs',
  payments_failing: 'money',
  cost_runaway: 'costs',
  free_tier: 'costs',
  cost_budget: 'costs',
  signups_dropped: 'usage',
  pageviews_dropped: 'traffic',
  people_inactive: 'usage',
  log_volume: 'logs',
  nps_dropped: 'usage',
  email_problems: 'email',
  email_dkim: 'email',
  email_onboarding: 'email',
  activation_dropped: 'usage',
  churn_involuntary: 'money',
  login_failures: 'security',
  products_quiet: 'quality',
  paid_not_seen: 'money',
  checkout_errors: 'money',
  customer_unprofitable: 'costs',
  export_failing: 'other',
  security_critical: 'security',
  security_high: 'security',
  security_medium: 'security',
  security_low: 'security',
  seo_blocked: 'seo',
  organic_dropped: 'seo',
  manual: 'manual',
  other: 'other',
}
type Kind = (typeof KINDS)[number]

/** The SEO findings an SEO incident names, as the worker saved them. */
function seoNamed(data: Record<string, unknown>): { check: string; asset: string }[] {
  const list = (data as { findings?: unknown }).findings
  return Array.isArray(list)
    ? list.filter(
        (f): f is { check: string; asset: string } =>
          !!f && typeof f.check === 'string' && typeof f.asset === 'string',
      )
    : []
}

/** An issue named on an Error spike, as the worker saved it. */
interface SpikeIssue {
  id: string
  count: number
  type: string
  value: string
  culprit: string
}

/**
 * One emergency, as closed in the Uptime canvas (frame 4). On top: what, since
 * when and who is on it, live. The chart of the monitor's checks around it,
 * then "What happened", the record everyone writes to. On the side: what
 * Octadash checked to rule out its own network, the other emergencies open at
 * the same time (same address shown as a hint, never merged), and the last
 * time this happened.
 */
export default async function EmergencyPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>
}) {
  const { slug, id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const { org, user, access } = await requireOrg()
  const now = new Date()
  const [emergency, settings, t, tu, common, ti, ts, tsp, locale, tm] = await Promise.all([
    loadEmergency(org.id, id, now, access),
    getOrganizationSettings(services().db, org.id),
    getTranslations('emergency'),
    getTranslations('uptime'),
    getTranslations('common'),
    getTranslations('infra'),
    getTranslations('security'),
    getTranslations('statusPages'),
    getLocale(),
    getTranslations('comments.mention'),
  ])
  if (!emergency || emergency.incident.project_slug !== slug) notFound()
  // Customers learn about it only when a person writes it on a status page.
  const windowEnd = emergency.incident.resolved_at ?? now
  const [statusPages, ai, explanations, postmortem, tp, outages, actions, runs, runbook, tr] =
    await Promise.all([
      incidentPagesFor(org.id, emergency.incident.project_id),
      aiReady(org.id),
      loadExplanations(org.id, emergency.incident.id),
      getPostmortem(services().db, org.id, emergency.incident.id),
      getTranslations('postmortem'),
      // Providers the product uses that were down around it: 30 minutes before it began.
      providerOutages(
        services().db,
        org.id,
        [emergency.incident.project_id],
        new Date(emergency.incident.started_at.getTime() - 30 * 60_000),
        windowEnd,
      ),
      listActions(services().db, org.id, [emergency.incident.project_id]),
      listActionRuns(services().db, org.id, emergency.incident.id),
      currentRunbook(services().db, { ...emergency.incident, org_id: org.id }),
      getTranslations('emergency.runbook'),
    ])
  const providers = outages.filter((o) => o.monitorId !== emergency.incident.monitor_id)
  const { incident, data, checked, evidence } = emergency
  const runbookable =
    INCIDENT_KINDS.includes(incident.kind as IncidentKind) &&
    !NOTICE_KINDS.includes(incident.kind as IncidentKind)
  // A monitor's own runbook is the closest; the rule's covers every monitor.
  const runbookHref =
    runbook?.from === 'rule' || !incident.monitor_id
      ? '/settings/alerts#runbooks-title'
      : `/p/${slug}/uptime/${incident.monitor_id}/edit`
  const timeZone = settings.timeZone
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone })
  const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone })
  const usd = (cents: number) => formatMoney(cents, 'USD', locale)
  const cash = (minor: unknown) =>
    formatMoney(
      typeof minor === 'number' ? minor : 0,
      typeof data.currency === 'string' && data.currency ? data.currency : 'USD',
      locale,
    )
  const open = incident.resolved_at === null
  const name = typeof data.name === 'string' ? data.name : (incident.monitor_name ?? '')
  const reason = typeof data.reason === 'string' ? data.reason : null
  const readable = (r: string) =>
    statusCodeOf(r)
      ? t('httpStatus', { code: statusCodeOf(r) as string })
      : describeFailure(r, (key, values) => tu(`failure.${key}`, values))
  const lasted = duration(locale, (incident.resolved_at ?? now).getTime() - +incident.started_at)
  const mine = incident.acknowledged_by === user.id
  const kind = KINDS.includes(incident.kind as Kind) ? (incident.kind as Kind) : 'other'
  // A quiet service: how it is watched, changeable right here (a web app that
  // logs only when it fails is better off).
  const quietName =
    kind === 'service_silent' && typeof data.service === 'string' ? data.service : null
  const quietService =
    quietName && incident.project_id
      ? {
          name: quietName,
          ...(await serviceWatchOf(org.id, incident.project_id, quietName)),
          labels: await serviceWatchLabels(quietName),
        }
      : null
  const spike = {
    count: typeof data.count === 'number' ? data.count : 0,
    minutes: typeof data.minutes === 'number' ? data.minutes : 15,
    normal: Math.round(typeof data.normal === 'number' ? data.normal : 0),
    issues: Array.isArray(data.issues) ? (data.issues as SpikeIssue[]) : [],
  }
  /** A deploy a diagnosis names: its name with its version or short commit. */
  const deployName = [
    name,
    typeof data.version === 'string' && data.version
      ? data.version
      : typeof data.commit === 'string'
        ? data.commit.slice(0, 7)
        : '',
  ]
    .filter(Boolean)
    .join(' ')
  /** Security: the findings its rule named, still listed after they were handled. */
  const securityFindings = Array.isArray(data.findings)
    ? (data.findings as { check: string; asset: string }[])
    : []
  const title = t(open ? `titles.${kind}` : `titlesOver.${kind}`, {
    ...titleValues(incident.project_name, data, name),
    count: securityFindings.length,
  })
  const words = { ok: t('checked.ok'), fail: t('checked.fail') }
  const failureAt = emergency.timeline.find((e) => e.kind === 'firstFailure')?.at ?? null

  const summary = !open
    ? t('summary.closed', { time: time.format(incident.resolved_at as Date), duration: lasted })
    : kind === 'container_down'
      ? t('summary.containerDown', {
          name,
          status: typeof data.status === 'string' ? data.status : '',
          state: ti(
            `states.${infraWord(coolifyStatus(String(data.status ?? '')))}`,
          ).toLocaleLowerCase(locale),
          platform: typeof data.platform === 'string' ? data.platform : 'Coolify',
        })
      : kind === 'container_restarting'
        ? t(data.gaveUp === true ? 'summary.containerGaveUp' : 'summary.containerRestarting', {
            name,
            count: typeof data.count === 'number' ? data.count : 0,
            reason: typeof data.why === 'string' && data.why ? data.why : 'none',
            platform: typeof data.platform === 'string' ? data.platform : 'Coolify',
          })
        : kind === 'disk_filling'
          ? t('summary.diskFilling', {
              name,
              percent: typeof data.percent === 'number' ? data.percent : 0,
              ...diskLeft(data.hoursLeft),
            })
          : kind === 'deploy_errors'
            ? t('summary.deployErrors', {
                name: [
                  name,
                  typeof data.version === 'string' && data.version
                    ? data.version
                    : typeof data.commit === 'string'
                      ? data.commit.slice(0, 7)
                      : '',
                ]
                  .filter(Boolean)
                  .join(' '),
                after: typeof data.after === 'number' ? data.after : 0,
                before: typeof data.before === 'number' ? data.before : 0,
                minutes: typeof data.minutes === 'number' ? data.minutes : 30,
                fresh: typeof data.newIssues === 'number' ? data.newIssues : 0,
              })
            : kind === 'monitor_slow'
              ? t('summary.slow', {
                  ms: typeof data.ms === 'number' ? data.ms : 0,
                  threshold: typeof data.threshold === 'number' ? data.threshold : 0,
                  checks: typeof data.checks === 'number' ? data.checks : 0,
                })
              : kind === 'deploy_signups'
                ? t('summary.deploySignups', {
                    name: deployName,
                    count: typeof data.count === 'number' ? data.count : 0,
                    expected: typeof data.expected === 'number' ? data.expected : 0,
                    hours: typeof data.hours === 'number' ? data.hours : 2,
                  })
                : kind === 'deploy_security'
                  ? t('summary.deploySecurity', {
                      name: deployName,
                      count: typeof data.count === 'number' ? data.count : securityFindings.length,
                    })
                  : kind === 'traffic_no_signups'
                    ? t('summary.trafficNoSignups', {
                        hours: typeof data.hours === 'number' ? data.hours : 6,
                        views: typeof data.views === 'number' ? data.views : 0,
                        usual: typeof data.usualViews === 'number' ? data.usualViews : 0,
                        expected: typeof data.expected === 'number' ? data.expected : 0,
                      })
                    : kind === 'traffic_no_charges'
                      ? t('summary.trafficNoCharges', {
                          hours: typeof data.hours === 'number' ? data.hours : 12,
                          views: typeof data.views === 'number' ? data.views : 0,
                          usual: typeof data.usualViews === 'number' ? data.usualViews : 0,
                          expected: typeof data.expected === 'number' ? data.expected : 0,
                        })
                      : kind === 'churn_after_errors'
                        ? t('summary.churnErrors', {
                            count: typeof data.count === 'number' ? data.count : 0,
                            hit: typeof data.hit === 'number' ? data.hit : 0,
                            percent: typeof data.percent === 'number' ? data.percent : 0,
                            usual: typeof data.usualPercent === 'number' ? data.usualPercent : 0,
                          })
                        : kind === 'cost_budget'
                          ? t('summary.budget', {
                              stage: data.stage === 'over' ? 'over' : 'near',
                              forecast: formatMoney(
                                typeof data.forecast === 'number' ? data.forecast : 0,
                                typeof data.currency === 'string' ? data.currency : 'USD',
                                locale,
                              ),
                              budget: formatMoney(
                                typeof data.budget === 'number' ? data.budget : 0,
                                typeof data.currency === 'string' ? data.currency : 'USD',
                                locale,
                              ),
                              spent: formatMoney(
                                typeof data.spent === 'number' ? data.spent : 0,
                                typeof data.currency === 'string' ? data.currency : 'USD',
                                locale,
                              ),
                              warn: typeof data.warn === 'number' ? data.warn : 80,
                            })
                          : kind === 'ai_outgrows_revenue'
                            ? t('summary.aiRevenue', {
                                ai: usd((typeof data.aiWeek === 'number' ? data.aiWeek : 0) * 100),
                                usual: usd(
                                  (typeof data.aiUsual === 'number' ? data.aiUsual : 0) * 100,
                                ),
                                rise: typeof data.percent === 'number' ? data.percent : 0,
                                revenueRise:
                                  typeof data.revenueRise === 'number' ? data.revenueRise : 0,
                                share: typeof data.share === 'number' ? String(data.share) : 'none',
                              })
                            : kind === 'deploy_failed'
                              ? t('summary.deployFailed', {
                                  name,
                                  commit:
                                    typeof data.commit === 'string' && data.commit
                                      ? data.commit.slice(0, 7)
                                      : 'none',
                                })
                              : kind === 'monitor_down' && reason
                                ? t('summary.down', {
                                    reason: readable(reason),
                                    count: emergency.failures ?? 3,
                                  })
                                : kind === 'heartbeat_missed'
                                  ? t('summary.heartbeat', {
                                      reason: reason ? readable(reason) : '',
                                    })
                                  : kind === 'provider_down'
                                    ? [
                                        t('summary.provider', {
                                          reason: reason ? readable(reason) : '',
                                        }),
                                        Array.isArray(data.usedBy) && data.usedBy.length > 0
                                          ? t('summary.providerShared', {
                                              products: new Intl.ListFormat(locale, {
                                                type: 'conjunction',
                                              }).format(
                                                data.usedBy.filter(
                                                  (n): n is string => typeof n === 'string',
                                                ),
                                              ),
                                            })
                                          : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' ')
                                    : kind === 'error_spike'
                                      ? t(
                                          spike.normal > 0 ? 'summary.spike' : 'summary.spikeNone',
                                          {
                                            count: spike.count,
                                            minutes: spike.minutes,
                                            normal: spike.normal,
                                          },
                                        )
                                      : kind === 'key_event_stopped'
                                        ? t('summary.keyEvent', {
                                            event: typeof data.event === 'string' ? data.event : '',
                                            time: time.format(
                                              typeof data.last === 'string'
                                                ? new Date(data.last)
                                                : incident.started_at,
                                            ),
                                            normal:
                                              typeof data.normal === 'number'
                                                ? Math.round(data.normal * 10) / 10
                                                : 0,
                                          })
                                        : kind === 'service_silent'
                                          ? data.fixed === true
                                            ? t('summary.serviceSilentFixed', {
                                                service:
                                                  typeof data.service === 'string'
                                                    ? data.service
                                                    : '',
                                                time: time.format(
                                                  typeof data.last === 'string'
                                                    ? new Date(data.last)
                                                    : incident.started_at,
                                                ),
                                                minutes:
                                                  typeof data.minutes === 'number'
                                                    ? data.minutes
                                                    : 0,
                                              })
                                            : typeof data.longest === 'number'
                                              ? t('summary.serviceSilentLongest', {
                                                  service:
                                                    typeof data.service === 'string'
                                                      ? data.service
                                                      : '',
                                                  time: time.format(
                                                    typeof data.last === 'string'
                                                      ? new Date(data.last)
                                                      : incident.started_at,
                                                  ),
                                                  longest: data.longest,
                                                })
                                              : t('summary.serviceSilent', {
                                                  service:
                                                    typeof data.service === 'string'
                                                      ? data.service
                                                      : '',
                                                  time: time.format(
                                                    typeof data.last === 'string'
                                                      ? new Date(data.last)
                                                      : incident.started_at,
                                                  ),
                                                  normal: Math.max(
                                                    1,
                                                    Math.round(
                                                      typeof data.normal === 'number'
                                                        ? data.normal
                                                        : 0,
                                                    ),
                                                  ),
                                                })
                                          : kind === 'log_alert'
                                            ? t('summary.logAlert', {
                                                search:
                                                  typeof data.search === 'string'
                                                    ? data.search
                                                    : '',
                                                query:
                                                  typeof data.query === 'string' ? data.query : '',
                                                minutes:
                                                  typeof data.minutes === 'number'
                                                    ? data.minutes
                                                    : 15,
                                              })
                                            : kind === 'metric_alert'
                                              ? t('summary.metricAlert', {
                                                  alert:
                                                    typeof data.alert === 'string'
                                                      ? data.alert
                                                      : '',
                                                  metric:
                                                    typeof data.metric === 'string'
                                                      ? data.metric
                                                      : '',
                                                  value:
                                                    typeof data.value === 'number' ? data.value : 0,
                                                  threshold:
                                                    typeof data.threshold === 'number'
                                                      ? data.threshold
                                                      : 0,
                                                  comparison:
                                                    data.comparison === 'below' ? 'below' : 'above',
                                                  minutes:
                                                    typeof data.minutes === 'number'
                                                      ? data.minutes
                                                      : 10,
                                                  group:
                                                    typeof data.group === 'string' && data.group
                                                      ? data.group
                                                      : 'none',
                                                })
                                              : kind === 'event_alert'
                                                ? t('summary.eventAlert', {
                                                    alert:
                                                      typeof data.alert === 'string'
                                                        ? data.alert
                                                        : '',
                                                    event:
                                                      typeof data.event === 'string'
                                                        ? data.event
                                                        : '',
                                                    value:
                                                      typeof data.value === 'number'
                                                        ? data.value
                                                        : 0,
                                                    threshold:
                                                      typeof data.threshold === 'number'
                                                        ? data.threshold
                                                        : 0,
                                                    comparison:
                                                      data.comparison === 'fewer_than'
                                                        ? 'fewer_than'
                                                        : 'at_least',
                                                    // "none" picks the count wording; a sum names its property.
                                                    property:
                                                      typeof data.measureProperty === 'string' &&
                                                      data.measureProperty
                                                        ? data.measureProperty
                                                        : 'none',
                                                    minutes:
                                                      typeof data.minutes === 'number'
                                                        ? data.minutes
                                                        : 60,
                                                  })
                                                : kind === 'payments_failing'
                                                  ? t('summary.paymentsFailing', {
                                                      failed:
                                                        typeof data.failed === 'number'
                                                          ? data.failed
                                                          : 0,
                                                      total:
                                                        typeof data.total === 'number'
                                                          ? data.total
                                                          : 0,
                                                      minutes:
                                                        typeof data.minutes === 'number'
                                                          ? data.minutes
                                                          : 15,
                                                    })
                                                  : kind === 'cost_runaway'
                                                    ? t('summary.costRunaway', {
                                                        spent: usd(
                                                          typeof data.spent === 'number'
                                                            ? data.spent
                                                            : 0,
                                                        ),
                                                        normal: usd(
                                                          typeof data.normal === 'number'
                                                            ? data.normal
                                                            : 0,
                                                        ),
                                                        times:
                                                          typeof data.times === 'number'
                                                            ? data.times
                                                            : 0,
                                                      })
                                                    : kind === 'free_tier'
                                                      ? t('summary.freeTier', {
                                                          name:
                                                            typeof data.name === 'string'
                                                              ? data.name
                                                              : '',
                                                          stage:
                                                            data.stage === 'over' ? 'over' : 'near',
                                                          percent:
                                                            typeof data.percent === 'number'
                                                              ? data.percent
                                                              : 0,
                                                          used:
                                                            typeof data.used === 'number'
                                                              ? data.used
                                                              : 0,
                                                          free:
                                                            typeof data.free === 'number'
                                                              ? data.free
                                                              : 0,
                                                          renews:
                                                            typeof data.renews === 'string'
                                                              ? new Date(`${data.renews}T12:00:00Z`)
                                                              : incident.started_at,
                                                        })
                                                      : kind === 'signups_dropped'
                                                        ? t('summary.signupsDropped', {
                                                            count:
                                                              typeof data.count === 'number'
                                                                ? data.count
                                                                : 0,
                                                            expected:
                                                              typeof data.expected === 'number'
                                                                ? data.expected
                                                                : 0,
                                                            percent:
                                                              typeof data.percent === 'number'
                                                                ? Math.abs(data.percent)
                                                                : 0,
                                                            lastWeek:
                                                              typeof data.lastWeek === 'number'
                                                                ? data.lastWeek
                                                                : 0,
                                                            sameHours:
                                                              typeof data.sameHours === 'number'
                                                                ? data.sameHours
                                                                : 0,
                                                          })
                                                        : kind === 'login_failures'
                                                          ? t('summary.loginFailures', {
                                                              count:
                                                                typeof data.count === 'number'
                                                                  ? data.count
                                                                  : 0,
                                                              expected:
                                                                typeof data.expected === 'number'
                                                                  ? data.expected
                                                                  : 0,
                                                              event:
                                                                typeof data.event === 'string'
                                                                  ? data.event
                                                                  : '',
                                                            })
                                                          : kind === 'export_failing'
                                                            ? t('summary.exportFailing', {
                                                                name:
                                                                  typeof data.name === 'string'
                                                                    ? data.name
                                                                    : '',
                                                                error:
                                                                  typeof data.error === 'string'
                                                                    ? data.error
                                                                    : '',
                                                                backfill:
                                                                  data.backfill === true
                                                                    ? 'yes'
                                                                    : 'no',
                                                              })
                                                            : kind === 'products_quiet'
                                                              ? t(
                                                                  data.all === true
                                                                    ? 'summary.productsQuietAll'
                                                                    : 'summary.productsQuiet',
                                                                  {
                                                                    products: (Array.isArray(
                                                                      data.products,
                                                                    )
                                                                      ? (data.products as {
                                                                          name?: unknown
                                                                        }[])
                                                                      : []
                                                                    )
                                                                      .map((p) =>
                                                                        typeof p.name === 'string'
                                                                          ? p.name
                                                                          : '',
                                                                      )
                                                                      .filter(Boolean)
                                                                      .join(', '),
                                                                  },
                                                                )
                                                              : kind === 'pageviews_dropped'
                                                                ? t(
                                                                    data.server === 'logs'
                                                                      ? 'summary.pageviewsDroppedLogs'
                                                                      : 'summary.pageviewsDropped',
                                                                    {
                                                                      count:
                                                                        typeof data.count ===
                                                                        'number'
                                                                          ? data.count
                                                                          : 0,
                                                                      expected:
                                                                        typeof data.expected ===
                                                                        'number'
                                                                          ? data.expected
                                                                          : 0,
                                                                      percent:
                                                                        typeof data.percent ===
                                                                        'number'
                                                                          ? Math.abs(data.percent)
                                                                          : 0,
                                                                      server:
                                                                        typeof data.serverPercent ===
                                                                        'number'
                                                                          ? data.serverPercent
                                                                          : 0,
                                                                    },
                                                                  )
                                                                : kind === 'people_inactive'
                                                                  ? t('summary.peopleInactive', {
                                                                      count:
                                                                        typeof data.count ===
                                                                        'number'
                                                                          ? data.count
                                                                          : 0,
                                                                      expected:
                                                                        typeof data.expected ===
                                                                        'number'
                                                                          ? data.expected
                                                                          : 0,
                                                                      days:
                                                                        typeof data.days ===
                                                                        'number'
                                                                          ? data.days
                                                                          : 14,
                                                                    })
                                                                  : kind === 'email_problems'
                                                                    ? t('summary.emailProblems', {
                                                                        emails: num(data.emails),
                                                                        bounced: num(data.bounced),
                                                                        complained: num(
                                                                          data.complained,
                                                                        ),
                                                                        bounce: num(
                                                                          data.bouncePercent,
                                                                        ),
                                                                        complaint: num(
                                                                          data.complaintPercent,
                                                                        ),
                                                                      })
                                                                    : kind === 'email_onboarding'
                                                                      ? t(
                                                                          'summary.emailOnboarding',
                                                                          {
                                                                            reason:
                                                                              data.reason ===
                                                                              'bouncing'
                                                                                ? 'bouncing'
                                                                                : 'missing',
                                                                            signups: num(
                                                                              data.signups,
                                                                            ),
                                                                            usual: num(data.usual),
                                                                            bounced: num(
                                                                              data.bounced,
                                                                            ),
                                                                            emails: num(
                                                                              data.emails,
                                                                            ),
                                                                          },
                                                                        )
                                                                      : kind ===
                                                                          'activation_dropped'
                                                                        ? t(
                                                                            'summary.activationDropped',
                                                                            {
                                                                              activated: num(
                                                                                data.activated,
                                                                              ),
                                                                              signups: num(
                                                                                data.signups,
                                                                              ),
                                                                              event:
                                                                                typeof data.event ===
                                                                                'string'
                                                                                  ? data.event
                                                                                  : '',
                                                                              percent: num(
                                                                                data.percent,
                                                                              ),
                                                                              usual: num(
                                                                                data.usual,
                                                                              ),
                                                                            },
                                                                          )
                                                                        : kind ===
                                                                            'churn_involuntary'
                                                                          ? t(
                                                                              'summary.churnInvoluntary',
                                                                              {
                                                                                churned: num(
                                                                                  data.churned,
                                                                                ),
                                                                                share: num(
                                                                                  data.share,
                                                                                ),
                                                                                lost: cash(
                                                                                  data.lost,
                                                                                ),
                                                                                usual: cash(
                                                                                  data.usual,
                                                                                ),
                                                                              },
                                                                            )
                                                                          : kind === 'email_dkim'
                                                                            ? t(
                                                                                'summary.emailDkim',
                                                                                {
                                                                                  name:
                                                                                    typeof data.name ===
                                                                                    'string'
                                                                                      ? data.name
                                                                                      : '',
                                                                                  selector:
                                                                                    typeof data.selector ===
                                                                                    'string'
                                                                                      ? data.selector
                                                                                      : '',
                                                                                  status:
                                                                                    data.status ===
                                                                                    'weak'
                                                                                      ? 'weak'
                                                                                      : 'missing',
                                                                                },
                                                                              )
                                                                            : kind === 'nps_dropped'
                                                                              ? t(
                                                                                  'summary.npsDropped',
                                                                                  {
                                                                                    value: Number(
                                                                                      data.value ??
                                                                                        0,
                                                                                    ),
                                                                                    expected:
                                                                                      Number(
                                                                                        data.expected ??
                                                                                          0,
                                                                                      ),
                                                                                    count: Number(
                                                                                      data.count ??
                                                                                        0,
                                                                                    ),
                                                                                  },
                                                                                )
                                                                              : kind ===
                                                                                  'log_volume'
                                                                                ? t(
                                                                                    data.reason ===
                                                                                      'errors'
                                                                                      ? 'summary.logErrors'
                                                                                      : 'summary.logVolume',
                                                                                    {
                                                                                      count:
                                                                                        typeof data.count ===
                                                                                        'number'
                                                                                          ? data.count
                                                                                          : 0,
                                                                                      normal:
                                                                                        typeof data.normal ===
                                                                                        'number'
                                                                                          ? Math.round(
                                                                                              data.normal,
                                                                                            )
                                                                                          : 0,
                                                                                      errors:
                                                                                        typeof data.errors ===
                                                                                        'number'
                                                                                          ? data.errors
                                                                                          : 0,
                                                                                      share:
                                                                                        typeof data.share ===
                                                                                        'number'
                                                                                          ? data.share
                                                                                          : 0,
                                                                                      normalShare:
                                                                                        typeof data.normalShare ===
                                                                                        'number'
                                                                                          ? data.normalShare
                                                                                          : 0,
                                                                                      minutes:
                                                                                        typeof data.minutes ===
                                                                                        'number'
                                                                                          ? data.minutes
                                                                                          : 15,
                                                                                    },
                                                                                  )
                                                                                : kind.startsWith(
                                                                                      'security_',
                                                                                    )
                                                                                  ? t(
                                                                                      'summary.security',
                                                                                      {
                                                                                        count:
                                                                                          securityFindings.length,
                                                                                      },
                                                                                    )
                                                                                  : kind ===
                                                                                      'seo_blocked'
                                                                                    ? t(
                                                                                        'summary.seoBlocked',
                                                                                        {
                                                                                          count:
                                                                                            seoNamed(
                                                                                              data,
                                                                                            )
                                                                                              .length,
                                                                                          checks:
                                                                                            seoNamed(
                                                                                              data,
                                                                                            )
                                                                                              .map(
                                                                                                (
                                                                                                  f,
                                                                                                ) =>
                                                                                                  f.asset,
                                                                                              )
                                                                                              .join(
                                                                                                ', ',
                                                                                              ),
                                                                                        },
                                                                                      )
                                                                                    : kind ===
                                                                                        'organic_dropped'
                                                                                      ? t(
                                                                                          seoNamed(
                                                                                            data,
                                                                                          ).length >
                                                                                            0
                                                                                            ? 'summary.organicDroppedMaybe'
                                                                                            : 'summary.organicDropped',
                                                                                          {
                                                                                            count:
                                                                                              typeof data.count ===
                                                                                              'number'
                                                                                                ? data.count
                                                                                                : 0,
                                                                                            expected:
                                                                                              typeof data.expected ===
                                                                                              'number'
                                                                                                ? data.expected
                                                                                                : 0,
                                                                                            percent:
                                                                                              typeof data.percent ===
                                                                                              'number'
                                                                                                ? data.percent
                                                                                                : 0,
                                                                                            found:
                                                                                              seoNamed(
                                                                                                data,
                                                                                              )
                                                                                                .length,
                                                                                          },
                                                                                        )
                                                                                      : kind ===
                                                                                          'manual'
                                                                                        ? [
                                                                                            typeof data.description ===
                                                                                            'string'
                                                                                              ? data.description
                                                                                              : '',
                                                                                            t(
                                                                                              'summary.manual',
                                                                                              {
                                                                                                by:
                                                                                                  typeof data.by ===
                                                                                                  'string'
                                                                                                    ? data.by
                                                                                                    : '?',
                                                                                              },
                                                                                            ),
                                                                                          ]
                                                                                            .filter(
                                                                                              Boolean,
                                                                                            )
                                                                                            .join(
                                                                                              ' ',
                                                                                            )
                                                                                        : t(
                                                                                            'summary.other',
                                                                                          )

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link href={`/p/${slug}`} className="text-brand underline underline-offset-2">
          {incident.project_name}
        </Link>{' '}
        / {t('emergencies')}
      </nav>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex max-w-2xl flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={open ? 'destructive' : 'secondary'} className="gap-1">
                  {incident.level === 'emergency' ? (
                    <TriangleIcon className="size-3 fill-current" aria-hidden />
                  ) : (
                    <DiamondIcon className="size-3 fill-current" aria-hidden />
                  )}
                  {t(`level.${incident.level}`)} · {open ? t('ongoing') : t('over')}
                </Badge>
                <Badge variant="secondary">{t(`area.${AREA_OF[kind]}`)}</Badge>
                <span className="text-muted-foreground">
                  {t('started', { time: time.format(incident.started_at), duration: lasted })}
                </span>
              </div>
              <h1 className="font-display text-3xl font-semibold">{title}</h1>
              <p className="text-sm text-muted-foreground">
                {(open &&
                  moneySignalSummary(
                    kind,
                    data,
                    (key, values) => t(key as never, values as never),
                    locale,
                  )) ||
                  summary}
              </p>
            </div>
            {open && (
              <div className="flex flex-col items-end gap-2">
                <p
                  role="status"
                  className={cn(
                    'flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm',
                    incident.acknowledged_by
                      ? 'border-ok/40 bg-ok/10'
                      : 'border-border text-muted-foreground',
                  )}
                >
                  {incident.acknowledged_by && <CheckIcon className="size-4 text-ok" aria-hidden />}
                  {incident.acknowledged_by
                    ? mine
                      ? t('onItYou', { time: time.format(incident.acknowledged_at as Date) })
                      : t('onIt', {
                          name: incident.acknowledged_name ?? '?',
                          time: time.format(incident.acknowledged_at as Date),
                        })
                    : t('nobody')}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  {statusPages.length > 0 && (
                    <ActOnly>
                      <StatusIncidentDialog
                        pages={statusPages}
                        emergencyId={incident.id}
                        affects={incident.monitor_id ? [incident.monitor_id] : []}
                        trigger={tsp('emergencyButton')}
                      />
                    </ActOnly>
                  )}
                  {!mine && (
                    <TakeButton
                      incidentId={incident.id}
                      label={incident.acknowledged_by ? t('takeOver') : t('imOnIt')}
                    />
                  )}
                  <CloseDialog
                    incidentId={incident.id}
                    labels={{
                      trigger: t('close.trigger'),
                      title: t('close.title'),
                      body: t('close.body'),
                      why: t('close.why'),
                      cancel: common('cancel'),
                    }}
                  />
                </div>
              </div>
            )}
          </header>

          {runbookable && (runbook || (open && canManage(org.role))) && (
            <section
              aria-labelledby="runbook-title"
              className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="runbook-title" className="font-semibold">
                  {tr('title')}
                </h2>
                {runbook && (
                  <span className="text-xs text-muted-foreground">
                    {runbook.from === 'monitor' ? tr('fromMonitor') : tr('fromRule')}
                  </span>
                )}
              </div>
              {runbook ? (
                <RunbookText text={runbook.text} />
              ) : (
                <p className="text-sm text-muted-foreground">{tr('none')}</p>
              )}
              {canManage(org.role) && (
                <Link
                  href={runbookHref}
                  className="self-start text-sm text-brand underline underline-offset-4"
                >
                  {runbook ? tr('edit') : tr('write')}
                </Link>
              )}
            </section>
          )}

          <div className="flex flex-col gap-3">
            <div>
              <OpenIssueButton
                orgId={org.id}
                projectId={incident.project_id}
                subject="emergency"
                subjectId={incident.id}
                path={`/p/${slug}/emergencies/${incident.id}`}
                manager={canManage(org.role)}
                draft={emergencyDraft({
                  title,
                  summary,
                  product: incident.project_name,
                  startedAt: incident.started_at,
                  link: `${services().env.OCTADASH_URL.replace(/\/$/, '')}/p/${slug}/emergencies/${incident.id}`,
                  deploys: emergency.deploys.map((d) =>
                    [
                      d.name,
                      d.version || d.commit.slice(0, 7),
                      d.status === 'failed' ? '(failed)' : '',
                    ]
                      .filter(Boolean)
                      .join(' '),
                  ),
                })}
              />
            </div>
            <ExternalIssueLinks orgId={org.id} subject="emergency" subjectId={incident.id} />
          </div>

          {incident.monitor_id && (
            <EmergencyChart
              checks={emergency.checks.map((c) => ({
                at: c.at.toISOString(),
                up: c.up,
                status: c.statusCode,
                ms: c.durationMs,
                result: c.up
                  ? c.statusCode
                    ? String(c.statusCode)
                    : t('chart.call')
                  : readable(c.error || `HTTP ${c.statusCode}`),
              }))}
              from={emergency.window.from.toISOString()}
              to={emergency.window.to.toISOString()}
              failureAt={failureAt?.toISOString() ?? incident.started_at.toISOString()}
              timeZone={timeZone}
              locale={locale}
              labels={{
                title: t('chart.title'),
                response: t('chart.response'),
                codes: t('chart.codes'),
                showTable: t('chart.showTable'),
                hideTable: t('chart.hideTable'),
                time: t('chart.time'),
                result: t('chart.result'),
                ms: t('chart.ms'),
                code: t('chart.result'),
                count: t('chart.count'),
                failure: reason
                  ? t('chart.failure', {
                      reason: statusCodeOf(reason) ?? readable(reason),
                      time: time.format(failureAt ?? incident.started_at),
                    })
                  : null,
                noChecks: emergency.complete ? t('chart.noChecks') : t('chart.unavailable'),
              }}
            />
          )}

          {kind === 'error_spike' && spike.issues.length > 0 && (
            <section
              aria-labelledby="spike-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <h2 id="spike-title" className="font-semibold">
                {t('spike.title')}
              </h2>
              <ul className="flex flex-col gap-2">
                {spike.issues.map((issue) => (
                  <li key={issue.id} className="flex flex-col gap-0.5 text-sm">
                    <Link
                      href={`/p/${slug}/errors/${issue.id}`}
                      className="font-medium break-words text-brand underline underline-offset-4"
                    >
                      {issueTitle(issue)}
                    </Link>
                    <span className="text-muted-foreground">
                      {[
                        issue.culprit,
                        t('spike.events', { count: issue.count, minutes: spike.minutes }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
              <Link
                href={`/p/${slug}/errors`}
                className="text-sm text-brand underline underline-offset-4"
              >
                {t('spike.all', { product: incident.project_name })}
              </Link>
            </section>
          )}

          <MoneySignalDetails kind={kind} data={data} slug={slug} locale={locale} />
          {kind === 'log_volume' && logPatternsOf(data).length > 0 && (
            <section
              aria-labelledby="log-patterns-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <h2 id="log-patterns-title" className="font-semibold">
                {t('logPatterns.title')}
              </h2>
              <ul className="flex flex-col gap-2">
                {logPatternsOf(data).map((p) => (
                  <li key={p.id} className="flex flex-col gap-0.5 text-sm">
                    <Link
                      href={`/p/${slug}/logs?q=${encodeURIComponent(`pattern:${p.id}`)}`}
                      className="font-mono text-xs break-all text-brand underline underline-offset-4"
                    >
                      {p.example}
                    </Link>
                    <span className="text-muted-foreground">
                      {t('logPatterns.lines', { count: p.count })}
                    </span>
                  </li>
                ))}
              </ul>
              <Link
                href={`/p/${slug}/logs`}
                className="text-sm text-brand underline underline-offset-4"
              >
                {t('logPatterns.all', { product: incident.project_name })}
              </Link>
            </section>
          )}

          {(kind.startsWith('security_') || kind === 'deploy_security') &&
            securityFindings.length > 0 && (
              <section
                aria-labelledby="findings-title"
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <h2 id="findings-title" className="font-semibold">
                  {t('findings.title')}
                </h2>
                <ul className="flex flex-col gap-2">
                  {securityFindings.map((f) => (
                    <li key={`${f.check}:${f.asset}`} className="flex flex-col gap-0.5 text-sm">
                      <span className="font-medium">
                        {SECURITY_CHECKS.has(f.check)
                          ? ts(`checks.${f.check}.title` as never)
                          : f.check}
                      </span>
                      <span className="font-mono text-xs break-all text-muted-foreground">
                        {f.asset}
                      </span>
                    </li>
                  ))}
                </ul>
                <Link
                  href={`/p/${slug}/security`}
                  className="text-sm text-brand underline underline-offset-4"
                >
                  {t('findings.all', { product: incident.project_name })}
                </Link>
              </section>
            )}

          {kind === 'churn_after_errors' && spike.issues.length > 0 && (
            <section
              aria-labelledby="churn-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <h2 id="churn-title" className="font-semibold">
                {t('churn.title')}
              </h2>
              <ul className="flex flex-col gap-2">
                {spike.issues.map((issue) => (
                  <li key={issue.id} className="flex flex-col gap-0.5 text-sm">
                    <Link
                      href={`/p/${slug}/errors/${issue.id}`}
                      className="font-medium break-words text-brand underline underline-offset-4"
                    >
                      {issueTitle(issue)}
                    </Link>
                    <span className="text-muted-foreground">
                      {t('churn.customers', { count: issue.count })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {kind === 'deploy_errors' && spike.issues.length > 0 && (
            <section
              aria-labelledby="fresh-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <h2 id="fresh-title" className="font-semibold">
                {t('deploys.freshTitle')}
              </h2>
              <ul className="flex flex-col gap-2">
                {spike.issues.map((issue) => (
                  <li key={issue.id} className="flex flex-col gap-0.5 text-sm">
                    <Link
                      href={`/p/${slug}/errors/${issue.id}`}
                      className="font-medium break-words text-brand underline underline-offset-4"
                    >
                      {issueTitle(issue)}
                    </Link>
                    {issue.culprit && (
                      <span className="text-muted-foreground">{issue.culprit}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(actions.length > 0 || (open && canManage(org.role))) && (
            <section
              aria-labelledby="actions-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-col gap-1">
                <h2 id="actions-title" className="font-semibold">
                  {t('actions.title')}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {actions.length > 0 ? t('actions.body') : t('actions.empty')}{' '}
                  {canManage(org.role) && (
                    <Link
                      href={`/p/${slug}/settings#actions`}
                      className="text-brand underline underline-offset-4"
                    >
                      {t('actions.manage')}
                    </Link>
                  )}
                </p>
              </div>
              {actions.length > 0 && (
                <EmergencyActions
                  incidentId={incident.id}
                  canRun={canOperate(org.role)}
                  actions={actions.map((a) => ({
                    id: a.id,
                    name: a.name,
                    note: a.note,
                    method: a.method,
                    url: a.url,
                  }))}
                />
              )}
              {runs.length > 0 && (
                <div className="flex flex-col gap-1">
                  <h3 className="text-xs font-medium text-muted-foreground">{t('actions.runs')}</h3>
                  <ul className="flex flex-col gap-1 text-sm">
                    {runs.slice(0, 5).map((run) => (
                      <li key={run.id} className="flex flex-col">
                        <span>
                          {time.format(run.started_at)} · {run.action_name} ·{' '}
                          {run.ok === null
                            ? t('actions.waiting')
                            : run.status
                              ? `HTTP ${run.status}`
                              : t('actions.noAnswer')}
                        </span>
                        {run.detail && (
                          <span className="font-mono text-xs break-all text-muted-foreground">
                            {run.detail.slice(0, 200)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          <EmergencyExplain
            incidentId={incident.id}
            enabled={ai !== null}
            manager={canManage(org.role)}
            explanations={explanations}
            timeZone={timeZone}
          />

          <section
            aria-labelledby="happened-title"
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
          >
            <h2 id="happened-title" className="font-semibold">
              {t('happened')}
            </h2>
            <EmergencyTimeline timeline={emergency.timeline} timeZone={timeZone} />
            <NoteForm
              incidentId={incident.id}
              members={emergency.members.filter((m) => m.id !== user.id)}
              labels={{
                placeholder: t('notePlaceholder'),
                add: t('addNote'),
                mention: {
                  trigger: tm('trigger'),
                  picked: tm('picked'),
                  heading: tm('heading'),
                  hint: tm('hint'),
                },
              }}
            />
          </section>
        </div>

        <aside aria-label={t('side')} className="flex flex-col gap-4">
          <section
            aria-labelledby="postmortem-title"
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="postmortem-title" className="font-semibold">
                {tp('card.title')}
              </h2>
              <InfoTip label={tp('infoLabel', { part: tp('card.title') })} title={tp('card.title')}>
                {tp('card.info')}
              </InfoTip>
              {postmortem && (
                <Badge variant={postmortem.status === 'done' ? 'secondary' : 'outline'}>
                  {tp(`status.${postmortem.status}`)}
                </Badge>
              )}
            </div>
            {postmortem ? (
              postmortem.actions.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  {tp('card.actions', {
                    done: postmortem.actions.filter((a) => a.done).length,
                    count: postmortem.actions.length,
                  })}
                </p>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                {open ? tp('card.noneOpen') : tp('card.none')}
              </p>
            )}
            {(postmortem || canOperate(org.role)) && (
              <Link
                href={`/p/${slug}/emergencies/${incident.id}/postmortem`}
                className="self-start text-sm text-brand underline underline-offset-4"
              >
                {postmortem ? tp('card.open') : tp('card.write')}
              </Link>
            )}
          </section>
          {quietService && (
            <section
              aria-labelledby="watch-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-col gap-1">
                <h2 id="watch-title" className="font-semibold">
                  {t('watch.title', { service: quietService.name })}
                </h2>
                <p className="text-sm text-muted-foreground">{t('watch.body')}</p>
              </div>
              <ServiceWatchForm
                slug={slug}
                service={quietService.name}
                mode={quietService.mode}
                minutes={quietService.minutes}
                canEdit={canManage(org.role)}
                labels={quietService.labels}
              />
            </section>
          )}
          {checked && (
            <section
              aria-labelledby="checked-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex items-center gap-1">
                <h2 id="checked-title" className="font-semibold">
                  {t('checked.title')}
                </h2>
                <InfoTip label={t('checked.infoLabel')} title={t('checked.title')}>
                  {t('checked.info')}
                </InfoTip>
              </div>
              <ul className="flex flex-col gap-2 text-sm">
                <Check
                  words={words}
                  ok={checked.ip !== null}
                  label={t('checked.dns')}
                  value={
                    checked.ip
                      ? `${checked.host} → ${checked.ip}`
                      : t('checked.noDns', { host: checked.host })
                  }
                />
                {checked.tls && (
                  <Check
                    words={words}
                    ok={checked.tls.trusted && checked.tls.daysLeft > 0}
                    label={t('checked.tls')}
                    value={
                      checked.tls.trusted
                        ? t('checked.tlsValid', { days: checked.tls.daysLeft })
                        : t('checked.tlsUntrusted')
                    }
                  />
                )}
                <Check
                  words={words}
                  ok={false}
                  label={t('checked.response')}
                  value={checked.error ? readable(checked.error) : String(checked.status ?? '–')}
                />
                {checked.controls.map((control) => (
                  <Check
                    words={words}
                    key={control.target}
                    ok={control.ms !== null}
                    label={t('checked.control', { target: control.target })}
                    value={
                      control.ms === null
                        ? t('checked.noAnswer')
                        : t('checked.answers', { ms: control.ms })
                    }
                  />
                ))}
                {checked.sameServer !== null && (
                  <Check
                    words={words}
                    ok={!checked.sameServer}
                    label={t('checked.sameServer')}
                    value={checked.sameServer ? t('checked.sameYes') : t('checked.sameNo')}
                  />
                )}
              </ul>
              <p className="text-sm text-muted-foreground">
                {checked.controls.length > 0 && checked.controls.every((c) => c.ms !== null)
                  ? checked.ip
                    ? t('checked.verdictServer', { ip: checked.ip })
                    : t('checked.verdictDns')
                  : t('checked.verdictNetwork')}
              </p>
            </section>
          )}

          {providers.length > 0 && (
            <section
              aria-labelledby="providers-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-col gap-1">
                <h2 id="providers-title" className="font-semibold">
                  {t('providers.title')}
                </h2>
                <p className="text-sm text-muted-foreground">{t('providers.body')}</p>
              </div>
              <ul className="flex flex-col gap-2 text-sm">
                {providers.map((o) => (
                  <li
                    key={`${o.monitorId}:${o.startedAt.getTime()}`}
                    className="flex flex-col gap-0.5"
                  >
                    <span className="font-medium">{o.name}</span>
                    <span className="text-muted-foreground">
                      {o.endedAt
                        ? t('providers.between', {
                            from: time.format(o.startedAt),
                            to: time.format(o.endedAt),
                          })
                        : t('providers.since', { from: time.format(o.startedAt) })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {evidence && (evidence.ping || evidence.route) && (
            <EvidenceSection evidence={evidence} words={words} t={t} />
          )}

          {emergency.deploys.length > 0 && (
            <section
              aria-labelledby="deploys-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-col gap-1">
                <h2 id="deploys-title" className="font-semibold">
                  {t('deploys.title')}
                </h2>
                <p className="text-sm text-muted-foreground">{t('deploys.body')}</p>
              </div>
              <ul className="flex flex-col gap-2 text-sm">
                {emergency.deploys.map((d) => {
                  const at = d.finishedAt ?? d.startedAt
                  const minutes = Math.max(
                    0,
                    Math.round((incident.started_at.getTime() - at.getTime()) / 60_000),
                  )
                  const what = [d.name, d.version || d.commit.slice(0, 7)].filter(Boolean).join(' ')
                  return (
                    <li key={d.id} className="flex flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        {d.url ? (
                          <a
                            href={d.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium break-words text-brand underline underline-offset-4"
                          >
                            {what}
                          </a>
                        ) : (
                          <span className="font-medium break-words">{what}</span>
                        )}
                        {d.status === 'failed' && (
                          <Badge variant="secondary">{t('deploys.failed')}</Badge>
                        )}
                      </span>
                      <span className="text-muted-foreground">
                        {[
                          t('deploys.when', { minutes, time: time.format(at) }),
                          t(`deploys.source.${d.source}`),
                          d.message,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {open && emergency.sameTime.length > 0 && (
            <section
              aria-labelledby="same-title"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <h2 id="same-title" className="font-semibold">
                {t(kind === 'error_spike' ? 'sameTime.titleOther' : 'sameTime.title')}
              </h2>
              {emergency.sameTime.some((s) => s.sameIp) && (
                <p className="text-sm text-muted-foreground">
                  {t('sameTime.sameIp', { ip: String(data.ip) })}
                </p>
              )}
              <SameTimeForm
                items={emergency.sameTime.map((s) => ({
                  id: s.id,
                  name: `${s.product} · ${s.name}`,
                  who: s.takenBy ? t('sameTime.onIt', { name: s.takenBy }) : t('sameTime.nobody'),
                }))}
                labels={{
                  legend: t(kind === 'error_spike' ? 'sameTime.titleOther' : 'sameTime.title'),
                  submit: t('sameTime.submit'),
                }}
              />
            </section>
          )}

          <section
            aria-labelledby="last-title"
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
          >
            <h2 id="last-title" className="font-semibold">
              {t('last.title')}
            </h2>
            <p className="text-sm text-muted-foreground">
              {emergency.previous ? (
                <>
                  {t('last.body', {
                    date: day.format(emergency.previous.startedAt),
                    minutes: emergency.previous.minutes,
                  })}{' '}
                  <Link
                    href={`/p/${slug}/emergencies/${emergency.previous.id}`}
                    className="text-brand underline underline-offset-2"
                  >
                    {t('last.see')}
                  </Link>
                </>
              ) : (
                t('last.never')
              )}
            </p>
          </section>
        </aside>
      </div>
    </div>
  )
}

/**
 * The ping and the route from this server, gathered right after it went
 * down: whether the address still answers, and the last router that did.
 */
function EvidenceSection({
  evidence,
  words,
  t,
}: {
  evidence: Evidence
  words: { ok: string; fail: string }
  t: (key: string, values?: Record<string, string | number>) => string
}) {
  const { ping, route } = evidence
  const stop = route && !route.reached ? [...route.hops].reverse().find((hop) => hop.ip) : null
  const ms = (value: number | null) => (value === null ? '–' : t('evidence.ms', { ms: value }))
  return (
    <section
      aria-labelledby="evidence-title"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-1">
        <h2 id="evidence-title" className="font-semibold">
          {t('evidence.title')}
        </h2>
        <InfoTip label={t('evidence.infoLabel')} title={t('evidence.title')}>
          {t('evidence.info')}
        </InfoTip>
      </div>
      <ul className="flex flex-col gap-2 text-sm">
        {ping && (
          <Check
            words={words}
            ok={ping.received > 0}
            label={t('evidence.ping', { target: evidence.target })}
            value={
              ping.received > 0
                ? t('evidence.pingOk', {
                    received: ping.received,
                    sent: ping.sent,
                    ms: ping.avgMs ?? 0,
                  })
                : t('evidence.pingNone', { sent: ping.sent || 3 })
            }
          />
        )}
        {route && (
          <Check
            words={words}
            ok={route.reached}
            label={t('evidence.route')}
            value={
              route.reached
                ? t('evidence.reached', { hops: route.hops.length })
                : stop
                  ? t('evidence.stopped', { hop: stop.hop, ip: stop.ip ?? '' })
                  : t('evidence.silent')
            }
          />
        )}
      </ul>
      {route && route.hops.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {t('evidence.hops', { count: route.hops.length })}
          </summary>
          <table className="mt-2 w-full text-left tabular-nums">
            <caption className="sr-only">{t('evidence.route')}</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('evidence.hop')}
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  {t('evidence.address')}
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {t('evidence.time')}
                </th>
              </tr>
            </thead>
            <tbody>
              {route.hops.map((hop) => (
                <tr key={hop.hop} className="border-t border-border">
                  <td className="py-1 pr-3">{hop.hop}</td>
                  <td className="py-1 pr-3 font-mono text-xs">
                    {hop.ip ?? (
                      <span className="text-muted-foreground">{t('evidence.noAnswer')}</span>
                    )}
                  </td>
                  <td className="py-1 text-right">{ms(hop.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      <p className="text-sm text-muted-foreground">
        {ping && ping.received > 0
          ? t('evidence.verdictPings')
          : route?.reached
            ? t('evidence.verdictReached')
            : stop
              ? t('evidence.verdictStopped', { ip: stop.ip ?? '' })
              : t('evidence.verdictUnknown')}
      </p>
    </section>
  )
}

function Check({
  ok,
  label,
  value,
  words,
}: {
  ok: boolean
  label: string
  value: string
  words: { ok: string; fail: string }
}) {
  return (
    <li className="flex items-start gap-2">
      {ok ? (
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
      ) : (
        <XIcon className="mt-0.5 size-4 shrink-0 text-error" aria-hidden />
      )}
      <span className="sr-only">{ok ? words.ok : words.fail}</span>
      <span className="flex-1">{label}</span>
      <span className="text-right text-muted-foreground">{value}</span>
    </li>
  )
}

/** The patterns a Log volume signal saved: the ones behind it, the most lines first. */
function logPatternsOf(
  data: Record<string, unknown>,
): { id: string; count: number; example: string }[] {
  if (!Array.isArray(data.patterns)) return []
  return data.patterns.flatMap((p) => {
    const row = (typeof p === 'object' && p !== null ? p : {}) as Record<string, unknown>
    return typeof row.id === 'string' && /^[0-9a-f]{12}$/.test(row.id)
      ? [
          {
            id: row.id,
            count: typeof row.count === 'number' ? row.count : 0,
            example: typeof row.example === 'string' ? row.example : '',
          },
        ]
      : []
  })
}
