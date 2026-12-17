import {
  INCIDENT_KINDS,
  type IncidentKind,
  listChannels,
  listRuleOverrides,
  listRules,
  NOTICE_KINDS,
  RULE_DEFAULTS,
} from '@octadash/db'
import {
  ActivityIcon,
  BugIcon,
  GlobeIcon,
  type LucideIcon,
  MailIcon,
  ReceiptIcon,
  SearchCheckIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UserIcon,
  WalletIcon,
} from 'lucide-react'
import { getLocale, getTranslations } from 'next-intl/server'
import { Fragment } from 'react'
import { services } from '@/server/context'
import { LEVEL_ICON, type Level } from './level-icon'
import { RuleForm, type RuleFormLabels } from './rule-form'
import { ServiceWatches } from './service-watches'
import { Card } from './ui/card'

/** Which area each rule belongs to, so the list reads area by area. */
const RULE_AREA: Record<
  IncidentKind,
  | 'uptime'
  | 'security'
  | 'traffic'
  | 'seo'
  | 'errors'
  | 'usage'
  | 'email'
  | 'logs'
  | 'money'
  | 'costs'
> = {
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
  new_issue: 'errors',
  dns_changed: 'uptime',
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
  products_quiet: 'usage',
  paid_not_seen: 'money',
  checkout_errors: 'money',
  customer_unprofitable: 'costs',
  export_failing: 'uptime',
  security_critical: 'security',
  security_high: 'security',
  security_medium: 'security',
  security_low: 'security',
  seo_blocked: 'seo',
  organic_dropped: 'seo',
}

/**
 * Rules of areas not built yet, shown dimmed so people see what is coming and
 * that it arrives already set: the kinds of emergency closed in the
 * Emergencies canvas, plus the signals each area brings. Each area replaces
 * its preview when it ships.
 */
const FUTURE: {
  area: 'uptime' | 'errors' | 'usage' | 'traffic' | 'money' | 'costs' | 'logs'
  icon: LucideIcon
  rules: { rule: string; level: Level }[]
}[] = [
  { area: 'traffic', icon: GlobeIcon, rules: [{ rule: 'trafficStopped', level: 'emergency' }] },
]

const LEVELS: Level[] = ['emergency', 'signal', 'off']

/**
 * Every alert rule with its form, grouped by area. Without `project` it edits
 * the organization's rules and says which products changed each one; with
 * one, that product's own settings.
 */
export async function RulesList({
  orgId,
  project,
  canEdit,
  heading = 'h2',
}: {
  orgId: string
  project?: { id: string; slug: string }
  canEdit: boolean
  /** The level of the area titles: h3 when the list sits under its own h2. */
  heading?: 'h2' | 'h3'
}) {
  const { db } = services()
  const [rules, channels, overrides, t, locale] = await Promise.all([
    listRules(db, orgId, project?.id ?? null),
    listChannels(db, orgId),
    project ? Promise.resolve([]) : listRuleOverrides(db, orgId),
    getTranslations('alerts'),
    getLocale(),
  ])
  const levels = {
    emergency: t('levels.emergency'),
    signal: t('levels.signal'),
    off: t('levels.off'),
  }
  const unit = (value: number, u: 'minute' | 'day') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'short' }).format(value)

  /** "0 min", "Signal", "Off": what a product changed, against the organization's rule. */
  const summary = (
    kind: IncidentKind,
    override: { level: string; params: Record<string, number> },
  ) => {
    const base = rules.find((r) => r.kind === kind)
    const parts: string[] = []
    if (override.level !== base?.level) parts.push(levels[override.level as Level] ?? '')
    if (override.level !== 'off') {
      for (const [key, value] of Object.entries(override.params)) {
        if (base && base.params[key] === value) continue
        parts.push(
          key === 'days' || key === 'minutes' || key === 'silence' || key === 'watch'
            ? unit(value, key === 'days' ? 'day' : 'minute')
            : key === 'hours' || key === 'after' || key === 'span' || key === 'quiet'
              ? new Intl.NumberFormat(locale, {
                  style: 'unit',
                  unit: 'hour',
                  unitDisplay: 'short',
                }).format(value)
              : key === 'times' || key === 'longest' || key === 'before'
                ? `${value}×`
                : key === 'percent' ||
                    key === 'drop' ||
                    key === 'rise' ||
                    key === 'fall' ||
                    key === 'errorShare' ||
                    key === 'traffic' ||
                    key === 'hit' ||
                    key === 'organic' ||
                    key === 'bounce' ||
                    key === 'accessBounce' ||
                    key === 'activationFall' ||
                    key === 'involuntaryShare'
                  ? `${value}%`
                  : key === 'dollars' || key === 'weekly'
                    ? `US$ ${value}`
                    : String(value),
        )
      }
    }
    return parts.join(', ')
  }

  const base = {
    level: t('level'),
    levels,
    params: {
      minutes: { label: t('params.minutes'), unit: t('params.minutesUnit') },
      days: { label: t('params.days'), unit: t('params.daysUnit') },
      times: { label: t('params.times'), unit: t('params.timesUnit') },
      events: { label: t('params.events'), unit: t('params.eventsUnit') },
      expected: { label: t('params.expected'), unit: t('params.expectedUnit') },
      silence: { label: t('params.silence'), unit: t('params.silenceUnit') },
      longest: { label: t('params.longest'), unit: t('params.longestUnit') },
      percent: { label: t('params.percent'), unit: t('params.percentUnit') },
      charges: { label: t('params.charges'), unit: t('params.chargesUnit') },
      dollars: { label: t('params.dollars'), unit: t('params.dollarsUnit') },
      drop: { label: t('params.drop'), unit: t('params.dropUnit') },
      bounce: { label: t('params.bounce'), unit: t('params.bounceUnit') },
      complaints: { label: t('params.complaints'), unit: t('params.complaintsUnit') },
      emails: { label: t('params.emails'), unit: t('params.emailsUnit') },
      signedUp: { label: t('params.signedUp'), unit: t('params.signedUpUnit') },
      accessBounce: { label: t('params.accessBounce'), unit: t('params.accessBounceUnit') },
      weekSignups: { label: t('params.weekSignups'), unit: t('params.weekSignupsUnit') },
      activationFall: { label: t('params.activationFall'), unit: t('params.activationFallUnit') },
      churned: { label: t('params.churned'), unit: t('params.churnedUnit') },
      involuntaryShare: {
        label: t('params.involuntaryShare'),
        unit: t('params.involuntaryShareUnit'),
      },
      signups: { label: t('params.signups'), unit: t('params.signupsUnit') },
      views: { label: t('params.views'), unit: t('params.viewsUnit') },
      before: { label: t('params.before'), unit: t('params.beforeUnit') },
      errors: { label: t('params.errors'), unit: t('params.errorsUnit') },
      watch: { label: t('params.watch'), unit: t('params.watchUnit') },
      checks: { label: t('params.checks'), unit: t('params.checksUnit') },
      rise: { label: t('params.rise'), unit: t('params.riseUnit') },
      people: { label: t('params.people'), unit: t('params.peopleUnit') },
      points: { label: t('params.points'), unit: t('params.pointsUnit') },
      answers: { label: t('params.answers'), unit: t('params.answersUnit') },
      failures: { label: t('params.failures'), unit: t('params.failuresUnit') },
      products: { label: t('params.products'), unit: t('params.productsUnit') },
      unseenCustomers: {
        label: t('params.unseenCustomers'),
        unit: t('params.unseenCustomersUnit'),
      },
      unseenShare: { label: t('params.unseenShare'), unit: t('params.unseenShareUnit') },
      checkoutPeople: { label: t('params.checkoutPeople'), unit: t('params.checkoutPeopleUnit') },
      salesDrop: { label: t('params.salesDrop'), unit: t('params.salesDropUnit') },
      usualSales: { label: t('params.usualSales'), unit: t('params.usualSalesUnit') },
      costShare: { label: t('params.costShare'), unit: t('params.costShareUnit') },
      minCost: { label: t('params.minCost'), unit: t('params.minCostUnit') },
      restarts: { label: t('params.restarts'), unit: t('params.restartsUnit') },
      hours: { label: t('params.hours'), unit: t('params.hoursUnit') },
      full: { label: t('params.full'), unit: t('params.fullUnit') },
      lines: { label: t('params.lines'), unit: t('params.linesUnit') },
      errorShare: { label: t('params.errorShare'), unit: t('params.errorShareUnit') },
      errorLines: { label: t('params.errorLines'), unit: t('params.errorLinesUnit') },
      fall: { label: t('params.fall'), unit: t('params.fallUnit') },
      expect: { label: t('params.expect'), unit: t('params.expectUnit') },
      after: { label: t('params.after'), unit: t('params.afterUnit') },
      span: { label: t('params.span'), unit: t('params.spanUnit') },
      traffic: { label: t('params.traffic'), unit: t('params.trafficUnit') },
      quiet: { label: t('params.quiet'), unit: t('params.quietUnit') },
      usual: { label: t('params.usual'), unit: t('params.usualUnit') },
      cancels: { label: t('params.cancels'), unit: t('params.cancelsUnit') },
      hit: { label: t('params.hit'), unit: t('params.hitUnit') },
      weekly: { label: t('params.weekly'), unit: t('params.weeklyUnit') },
      steady: { label: t('params.steady'), unit: t('params.steadyUnit') },
      organic: { label: t('params.organic'), unit: t('params.organicUnit') },
      visits: { label: t('params.visits'), unit: t('params.visitsUnit') },
    },
    sendTo: t('sendTo'),
    allChannels: t('allChannels'),
    channelsCount: t('channelsCount'),
    noChannels: t('noChannels'),
    saved: t('saved'),
    reset: t('reset'),
    custom: t('custom'),
  }
  const enabled = channels
    .filter((channel) => channel.enabled)
    .map((channel) => ({ id: channel.id, name: channel.name }))
  const uptime = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'uptime')
  const security = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'security')
  const traffic = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'traffic')
  const seo = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'seo')
  const errors = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'errors')
  const usage = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'usage')
  const email = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'email')
  const logs = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'logs')
  const money = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'money')
  const costs = INCIDENT_KINDS.filter((kind) => RULE_AREA[kind] === 'costs')

  /** One rule of a built area, with its form. */
  const form = (kind: IncidentKind) => {
    const rule = rules.find((r) => r.kind === kind)
    if (!rule) return null
    const changed = overrides
      .filter((o) => o.kind === kind)
      .map((o) => ({
        name: o.product.name,
        slug: o.product.slug,
        summary: summary(kind, o),
      }))
    const labels: RuleFormLabels = {
      ...base,
      title: t(`kinds.${kind}.title`),
      body: t(`kinds.${kind}.body`),
      info: {
        label: t('about', { name: t(`kinds.${kind}.title`) }),
        title: t(`kinds.${kind}.title`),
        body: t(`kinds.${kind}.info`),
      },
      note:
        Object.keys(RULE_DEFAULTS[kind].params).length === 0 ? t(`kinds.${kind}.note`) : undefined,
      changedOn: changed.length > 0 ? t('changedOn', { count: changed.length }) : '',
    }
    // A notice only sends a message or not: no signal, and its words say so.
    const notice = NOTICE_KINDS.includes(kind)
    if (notice) labels.levels = { ...levels, emergency: t('levels.message'), off: t('levels.off') }
    return (
      <RuleForm
        key={kind}
        kind={kind}
        notice={notice}
        slug={project?.slug}
        rule={rule}
        channels={enabled}
        overrides={changed}
        canEdit={canEdit}
        labels={labels}
      />
    )
  }

  /** A rule of an area not built yet, dimmed, with what it waits for. */
  const future = (area: string, { rule, level }: { rule: string; level: Level }) => (
    <div
      key={`${area}-${rule}`}
      className="flex flex-wrap items-start justify-between gap-3 px-4 py-4"
    >
      <div className="flex max-w-md flex-col gap-1">
        <p className="font-medium text-muted-foreground">{t(`future.${area}.${rule}.title`)}</p>
        <p className="text-sm text-muted-foreground">{t(`future.${area}.${rule}.body`)}</p>
        <p className="text-xs text-muted-foreground">{t(`future.${area}.${rule}.wait`)}</p>
        <p className="text-sm text-muted-foreground">{t(`future.${area}.${rule}.params`)}</p>
      </div>
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <span className="sr-only">{t('level')}:</span>
        {LEVEL_ICON[level]}
        {levels[level]}
      </p>
    </div>
  )

  return (
    <div className="flex flex-col gap-4">
      <ul aria-label={t('legend')} className="grid gap-3 sm:grid-cols-3">
        {LEVELS.map((level) => (
          <li key={level} className="flex flex-col gap-1 rounded-lg border border-border p-3">
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              {LEVEL_ICON[level]}
              {levels[level]}
            </span>
            <span className="text-xs text-muted-foreground">{t(`levelHint.${level}`)}</span>
          </li>
        ))}
      </ul>

      <Card className="gap-0 overflow-hidden py-0">
        <section aria-labelledby="rules-uptime">
          <AreaHeader
            id="rules-uptime"
            as={heading}
            icon={ActivityIcon}
            title={t('areas.uptime')}
            note={t('rulesCount', { count: uptime.length })}
          />
          <div className="divide-y">
            {uptime.map(form)}
            {FUTURE.filter((f) => f.area === 'uptime').flatMap(({ rules: coming }) =>
              coming.map((r) => future('uptime', r)),
            )}
          </div>
        </section>

        <section aria-labelledby="rules-security" className="border-t">
          <AreaHeader
            id="rules-security"
            as={heading}
            icon={ShieldCheckIcon}
            title={t('areas.security')}
            note={t('rulesCount', { count: security.length })}
          />
          <div className="divide-y">{security.map(form)}</div>
        </section>

        <section aria-labelledby="rules-traffic" className="border-t">
          <AreaHeader
            id="rules-traffic"
            as={heading}
            icon={GlobeIcon}
            title={t('areas.traffic')}
            note={t('rulesCount', { count: traffic.length })}
          />
          <div className="divide-y">
            {traffic.map(form)}
            {FUTURE.filter((f) => f.area === 'traffic').flatMap(({ rules: coming }) =>
              coming.map((r) => future('traffic', r)),
            )}
          </div>
        </section>

        <section aria-labelledby="rules-seo" className="border-t">
          <AreaHeader
            id="rules-seo"
            as={heading}
            icon={SearchCheckIcon}
            title={t('areas.seo')}
            note={t('rulesCount', { count: seo.length })}
          />
          <div className="divide-y">{seo.map(form)}</div>
        </section>

        <section aria-labelledby="rules-errors" className="border-t">
          <AreaHeader
            id="rules-errors"
            as={heading}
            icon={BugIcon}
            title={t('areas.errors')}
            note={t('rulesCount', { count: errors.length })}
          />
          <div className="divide-y">{errors.map(form)}</div>
        </section>

        <section aria-labelledby="rules-usage" className="border-t">
          <AreaHeader
            id="rules-usage"
            as={heading}
            icon={UserIcon}
            title={t('areas.usage')}
            note={t('rulesCount', { count: usage.length })}
          />
          <div className="divide-y">
            {usage.map(form)}
            {FUTURE.filter((f) => f.area === 'usage').flatMap(({ rules: coming }) =>
              coming.map((r) => future('usage', r)),
            )}
          </div>
        </section>

        <section aria-labelledby="rules-email" className="border-t">
          <AreaHeader
            id="rules-email"
            as={heading}
            icon={MailIcon}
            title={t('areas.email')}
            note={t('rulesCount', { count: email.length })}
          />
          <div className="divide-y">{email.map(form)}</div>
        </section>

        <section aria-labelledby="rules-logs" className="border-t">
          <AreaHeader
            id="rules-logs"
            as={heading}
            icon={TerminalIcon}
            title={t('areas.logs')}
            note={t('rulesCount', { count: logs.length })}
          />
          <div className="divide-y">
            {logs.map((kind) =>
              kind === 'service_silent' && project ? (
                <Fragment key={kind}>
                  {form(kind)}
                  <ServiceWatches orgId={orgId} project={project} canEdit={canEdit} />
                </Fragment>
              ) : (
                form(kind)
              ),
            )}
          </div>
        </section>

        <section aria-labelledby="rules-money" className="border-t">
          <AreaHeader
            id="rules-money"
            as={heading}
            icon={WalletIcon}
            title={t('areas.money')}
            note={t('rulesCount', { count: money.length })}
          />
          <div className="divide-y">{money.map(form)}</div>
        </section>

        <section aria-labelledby="rules-costs" className="border-t">
          <AreaHeader
            id="rules-costs"
            as={heading}
            icon={ReceiptIcon}
            title={t('areas.costs')}
            note={t('rulesCount', { count: costs.length })}
          />
          <div className="divide-y">{costs.map(form)}</div>
        </section>

        {FUTURE.filter((f) => !['uptime', 'traffic', 'usage'].includes(f.area)).map(
          ({ area, icon, rules: coming }) => (
            <section key={area} aria-labelledby={`rules-future-${area}`} className="border-t">
              <AreaHeader
                id={`rules-future-${area}`}
                as={heading}
                icon={icon}
                title={t(`areas.${area}`)}
                note={t(`future.${area}.starts`)}
              />
              <div className="divide-y">{coming.map((r) => future(area, r))}</div>
            </section>
          ),
        )}
      </Card>
      <p className="text-sm text-muted-foreground">{t('moreAreas')}</p>
    </div>
  )
}

function AreaHeader({
  id,
  as: Heading,
  icon: Icon,
  title,
  note,
}: {
  id: string
  as: 'h2' | 'h3'
  icon: LucideIcon
  title: string
  note: string
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 px-4 py-2.5">
      <Heading id={id} className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        {title}
      </Heading>
      <span className="text-xs text-muted-foreground">{note}</span>
    </div>
  )
}
