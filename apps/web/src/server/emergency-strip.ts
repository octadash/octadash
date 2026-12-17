import { formatMoney } from '@octadash/core/money'
import { getWatcher, listMembers, listOpenIncidents, listResolvedSince } from '@octadash/db'
import { getLocale, getTranslations } from 'next-intl/server'
import type { StripData, StripItem, StripKind } from '@/lib/emergency-strip'
import { RESOLVED_SHOW_MS } from '@/lib/emergency-strip'
import { diskLeft } from '@/lib/incident-title'
import { describeFailure } from '@/lib/monitors'
import { storageState } from '@/lib/storage'
import { statusCodeOf } from '@/lib/uptime-board'
import { loadBackups } from './backups'
import { services } from './context'
import { readStorageStatus } from './live'

const KINDS: StripKind[] = [
  'monitor_down',
  'monitor_slow',
  'heartbeat_missed',
  'provider_down',
  'cert_expiring',
  'domain_expiring',
  'container_down',
  'container_restarting',
  'disk_filling',
  'deploy_failed',
  'deploy_errors',
  'deploy_signups',
  'deploy_security',
  'traffic_no_signups',
  'traffic_no_charges',
  'churn_after_errors',
  'ai_outgrows_revenue',
  'error_spike',
  'key_event_stopped',
  'service_silent',
  'log_alert',
  'event_alert',
  'metric_alert',
  'payments_failing',
  'cost_runaway',
  'free_tier',
  'cost_budget',
  'signups_dropped',
  'pageviews_dropped',
  'people_inactive',
  'log_volume',
  'nps_dropped',
  'email_problems',
  'email_dkim',
  'email_onboarding',
  'activation_dropped',
  'churn_involuntary',
  'login_failures',
  'products_quiet',
  'paid_not_seen',
  'checkout_errors',
  'customer_unprofitable',
  'export_failing',
  'security_critical',
  'security_high',
  'security_medium',
  'security_low',
  'seo_blocked',
  'organic_dropped',
  'manual',
]

/**
 * Every open emergency of the organization, whatever the product picker
 * shows, plus the ones that just ended. Signals never reach the strip. A
 * person limited to some products (`access`) sees only theirs.
 */
export async function loadStrip(
  orgId: string,
  userId: string,
  canManage: boolean,
  now = new Date(),
  /** TV mode shows signals too, on their products' tiles. */
  withSignals = false,
  access: string[] | null = null,
  /** Owners also hear about install-wide problems only they can fix (backups). */
  owner = false,
): Promise<StripData> {
  const { db } = services()
  const [open, ended, members, watcher, storage, backups, t, tu, te, locale] = await Promise.all([
    listOpenIncidents(db, orgId),
    listResolvedSince(db, orgId, new Date(now.getTime() - RESOLVED_SHOW_MS)),
    listMembers(db, orgId),
    canManage ? getWatcher(db) : Promise.resolve(undefined),
    canManage ? readStorageStatus() : Promise.resolve(null),
    owner ? loadBackups(10, now) : Promise.resolve(null),
    getTranslations('strip'),
    getTranslations('uptime'),
    getTranslations('emergency'),
    getLocale(),
  ])
  const nameOf = (id: string | null) =>
    id ? (members.find((m) => m.userId === id)?.name ?? '?') : null
  const readable = (reason: string) => {
    const code = statusCodeOf(reason)
    return code
      ? te('httpStatus', { code })
      : describeFailure(reason, (key, values) => tu(`failure.${key}`, values))
  }

  const mine = (projectId: string) => access === null || access.includes(projectId)
  const items: StripItem[] = open
    .filter((i) => mine(i.project_id))
    .filter((i) => i.level === 'emergency' || (withSignals && i.level === 'signal'))
    .map((incident) => {
      const data = (incident.data ?? {}) as Record<string, unknown>
      const kind = (KINDS as string[]).includes(incident.kind)
        ? (incident.kind as StripKind)
        : 'other'
      const name = typeof data.name === 'string' ? data.name : ''
      const reason = typeof data.reason === 'string' && data.reason ? readable(data.reason) : ''
      const days = typeof data.days === 'number' ? data.days : 0
      const values = {
        product: incident.project_name,
        name,
        days,
        reason,
        count: typeof data.count === 'number' ? data.count : 0,
        minutes: typeof data.minutes === 'number' ? data.minutes : 15,
        normal: roundNormal(typeof data.normal === 'number' ? data.normal : 0, kind),
        event: typeof data.event === 'string' ? data.event : '',
        service: typeof data.service === 'string' ? data.service : '',
        search: typeof data.search === 'string' ? data.search : '',
        alert: typeof data.alert === 'string' ? data.alert : '',
        error: typeof data.error === 'string' ? data.error : '',
        value: typeof data.value === 'number' ? data.value : 0,
        threshold: typeof data.threshold === 'number' ? data.threshold : 0,
        comparison: typeof data.comparison === 'string' ? data.comparison : 'at_least',
        metric: typeof data.metric === 'string' ? data.metric : '',
        group: typeof data.group === 'string' && data.group ? data.group : 'none',
        percent: typeof data.percent === 'number' ? data.percent : 0,
        ...diskLeft(data.hoursLeft),
        failed: typeof data.failed === 'number' ? data.failed : 0,
        total: typeof data.total === 'number' ? data.total : 0,
        times: typeof data.times === 'number' ? data.times : 0,
        expected: typeof data.expected === 'number' ? data.expected : 0,
        spent: `US$ ${((typeof data.spent === 'number' ? data.spent : 0) / 100).toFixed(2)}`,
        stage: data.stage === 'over' ? 'over' : 'near',
        by: typeof data.by === 'string' ? data.by : '',
        ms: typeof data.ms === 'number' ? data.ms : 0,
        bounce: typeof data.bouncePercent === 'number' ? data.bouncePercent : 0,
        complaint: typeof data.complaintPercent === 'number' ? data.complaintPercent : 0,
        emails: typeof data.emails === 'number' ? data.emails : 0,
        signups: typeof data.signups === 'number' ? data.signups : 0,
        delivered: typeof data.delivered === 'number' ? data.delivered : 0,
        access: data.reason === 'bouncing' ? 'bouncing' : 'missing',
        usual: typeof data.usual === 'number' ? data.usual : 0,
        activated: typeof data.activated === 'number' ? data.activated : 0,
        churned: typeof data.churned === 'number' ? data.churned : 0,
        share: typeof data.share === 'number' ? data.share : 0,
        lost: formatMoney(
          typeof data.lost === 'number' ? data.lost : 0,
          typeof data.currency === 'string' && data.currency ? data.currency : 'USD',
          locale,
        ),
        hours: typeof data.hours === 'number' ? data.hours : 0,
        hit: typeof data.hit === 'number' ? data.hit : 0,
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
      }
      const checked = data.checked as { controls?: { target: string; ms: number | null }[] }
      return {
        id: incident.id,
        href: `/p/${incident.project_slug}/emergencies/${incident.id}`,
        projectId: incident.project_id,
        product: incident.project_name,
        signal: incident.level !== 'emergency',
        kind,
        title: t(`title.${kind}`, values),
        short: t(`short.${kind}`, values),
        detail: t(reason ? `detail.${kind}` : `detailNoReason.${kind}`, values),
        startedAt: incident.started_at.getTime(),
        showAt: incident.notify_after.getTime(),
        taker: incident.acknowledged_by
          ? {
              id: incident.acknowledged_by,
              name: nameOf(incident.acknowledged_by) ?? '?',
              at: (incident.acknowledged_at ?? incident.started_at).getTime(),
            }
          : null,
        ip: typeof data.ip === 'string' ? data.ip : null,
        controls: (checked?.controls ?? []).map((c) => ({ target: c.target, ok: c.ms !== null })),
      }
    })

  // A blip that ended before its wait never showed: nothing to turn green.
  const resolved = ended
    .filter((incident) => mine(incident.project_id))
    .filter((incident) => (incident.resolved_at as Date) >= incident.notify_after)
    .map((incident) => {
      const data = (incident.data ?? {}) as Record<string, unknown>
      const closer = nameOf(incident.closed_by)
      const resolvedAt = (incident.resolved_at as Date).getTime()
      return {
        id: incident.id,
        href: `/p/${incident.project_slug}/emergencies/${incident.id}`,
        title: closer
          ? t('closedBy', { product: incident.project_name, name: closer })
          : t(backKey(incident.kind), {
              product: incident.project_name,
              name: typeof data.name === 'string' ? data.name : '',
              event: typeof data.event === 'string' ? data.event : '',
              service: typeof data.service === 'string' ? data.service : '',
              search: typeof data.search === 'string' ? data.search : '',
              alert: typeof data.alert === 'string' ? data.alert : '',
            }),
        lastedMs: resolvedAt - incident.started_at.getTime(),
        taker: nameOf(incident.acknowledged_by),
        resolvedAt,
      }
    })

  return {
    me: userId,
    serverNow: now.getTime(),
    items,
    resolved,
    watcherFailing: watcher?.watcher_status === 'failing' && !!watcher.watcher_url,
    storageFailing: storageState(storage, now.getTime()) === 'failing',
    backupFailing:
      backups?.health.state === 'failed' || backups?.health.state === 'late'
        ? backups.health.state
        : null,
  }
}

/** Errors per window read as whole numbers; a key event's normal per hour can be 0.4. */
function roundNormal(normal: number, kind: StripKind) {
  return kind === 'key_event_stopped' && normal < 10
    ? Math.round(normal * 10) / 10
    : Math.round(normal)
}

/** The words of an incident that ended, by kind. */
const BACK_KEYS: Record<string, string> = {
  cert_expiring: 'renewed',
  monitor_slow: 'fastAgain',
  domain_expiring: 'domainRenewed',
  container_down: 'containerBack',
  container_restarting: 'containerBack',
  disk_filling: 'diskBack',
  deploy_failed: 'deployBack',
  deploy_errors: 'deployErrorsBack',
  deploy_signups: 'deploySignupsBack',
  deploy_security: 'deploySecurityBack',
  traffic_no_signups: 'signupsBack',
  traffic_no_charges: 'chargesBack',
  churn_after_errors: 'churnErrorsBack',
  ai_outgrows_revenue: 'aiRevenueBack',
  error_spike: 'spikeOver',
  key_event_stopped: 'keyBack',
  service_silent: 'serviceBack',
  log_alert: 'logQuiet',
  event_alert: 'eventAlertBack',
  metric_alert: 'eventAlertBack',
  payments_failing: 'paymentsBack',
  cost_runaway: 'runawayOver',
  free_tier: 'freeTierRenewed',
  cost_budget: 'budgetBack',
  signups_dropped: 'signupsBack',
  pageviews_dropped: 'pageviewsBack',
  people_inactive: 'inactiveBack',
  log_volume: 'logVolumeBack',
  nps_dropped: 'npsBack',
  email_problems: 'emailBack',
  email_dkim: 'dkimBack',
  email_onboarding: 'accessBack',
  activation_dropped: 'activationBack',
  churn_involuntary: 'churnBack',
  login_failures: 'loginsBack',
  products_quiet: 'quietBack',
  export_failing: 'exportBack',
  seo_blocked: 'seoBack',
  organic_dropped: 'organicBack',
}

function backKey(kind: string) {
  return BACK_KEYS[kind] ?? (kind.startsWith('security_') ? 'securityHandled' : 'back')
}
