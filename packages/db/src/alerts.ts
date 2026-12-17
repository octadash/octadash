import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import { addIncidentEvents } from './emergency'
import { underMaintenance } from './maintenance'
import type { AlertLevel } from './schema'

/**
 * The kinds of incident this version raises, with their seeded rule. New kinds
 * (error spike, checkout stopped, AI cost runaway...) are added here with
 * their areas; nothing else needs to know the list.
 */
export const RULE_DEFAULTS = {
  /** A site or health monitor is down. `minutes`: how long before telling anyone. */
  monitor_down: { level: 'emergency', params: { minutes: 2 } },
  /**
   * A signal: a site or /health monitor with a slow line answered slower than
   * it `checks` times in a row. Ends at the first answer under the line, or
   * quietly when it goes down (that is its own emergency).
   */
  monitor_slow: { level: 'signal', params: { checks: 5 } },
  /** A heartbeat stopped: a cron job, backup or worker did not run. */
  heartbeat_missed: { level: 'emergency', params: {} },
  /**
   * A signal: a provider the product depends on (OpenAI, Vercel, GitHub...)
   * reports a partial or full outage on its status page, read by a "provider
   * status" monitor. Not the product's fault, so not an emergency by default.
   * Ends when the provider says it is back.
   */
  provider_down: { level: 'signal', params: {} },
  /** A certificate expires in `days` or fewer. */
  cert_expiring: { level: 'emergency', params: { days: 7 } },
  /**
   * The registration of a domain a product's monitors use expires in `days` or
   * fewer (RDAP, read once a day by the security checks). Ends once it was
   * renewed. A domain on automatic renewal is renewed well before.
   */
  domain_expiring: { level: 'emergency', params: { days: 14 } },
  /**
   * New security findings of one severity on a product (the daily checks in
   * Security): one rule per severity, critical an emergency, high and medium
   * signals, low off. It opens when a finding of that severity appears or
   * comes back, lists every one that appeared while it is open, and ends when
   * all of them were fixed or accepted. Domain expiry has its own rule.
   */
  security_critical: { level: 'emergency', params: {} },
  security_high: { level: 'signal', params: {} },
  security_medium: { level: 'signal', params: {} },
  security_low: { level: 'off', params: {} },
  /**
   * A signal: the daily SEO checks found a product's site telling search
   * engines to stay out (robots.txt shuts every page, the home page says
   * noindex, robots.txt answers an error) on a site meant to be found (it has
   * a sitemap, or the rest of it is open). One per product; it names each
   * such finding while open and ends when all are fixed or set aside.
   */
  seo_blocked: { level: 'signal', params: {} },
  /**
   * A signal: a product's visits from search engines in the last 7 days fell
   * `organic` percent or more under the weekly average of the 4 weeks before,
   * with at least `visits` a week before. Names the SEO findings still open,
   * which may be related. Checked once a day; ends when the week is back within.
   */
  organic_dropped: { level: 'signal', params: { organic: 40, visits: 50 } },
  /**
   * A product's container (an app, service or database on Coolify) stopped,
   * or kept running with its health check failing, after it had been
   * running. Not while a deploy runs on it. `minutes`: how long before
   * telling anyone. Ends when it runs healthy again; closed by hand, it waits
   * for that.
   */
  container_down: { level: 'emergency', params: { minutes: 2 } },
  /**
   * A product's container restarted `restarts` times or more in 15 minutes,
   * or the platform gave up restarting it. Ends after 15 minutes without a
   * restart, with it running.
   */
  container_restarting: { level: 'emergency', params: { restarts: 3 } },
  /**
   * A server's disk fills up: at its pace over the last three days (the
   * host metrics a collector sends) it is full in `hours` or fewer, or it
   * already holds `full` percent. On the product whose key the collector
   * uses. Ends when it is under both again, with some room.
   */
  disk_filling: { level: 'emergency', params: { hours: 48, full: 90 } },
  /**
   * A signal: a deploy of a product's app failed, so the version before it
   * still runs. Ends when a later deploy of that app finishes.
   */
  deploy_failed: { level: 'signal', params: {} },
  /**
   * A signal: in the `watch` minutes after a production deploy of a product
   * went live, its errors reached `before` times those of the same minutes
   * before it, and at least `errors`. The deploy may have brought them; it is
   * never said to have caused them. Judged once per deploy. Ends when the
   * errors of the last `watch` minutes fall back under that, when a later
   * deploy goes live, or after a day.
   */
  deploy_errors: { level: 'signal', params: { before: 3, errors: 10, watch: 30 } },
  /**
   * A signal: in the `after` hours following a production deploy of a product went
   * live, its sign-ups fell `fall` percent or more under the same hours of the
   * 7 days before (their average), with at least `expect` sign-ups expected.
   * The deploy may have broken sign-up; it is never said to have. Judged once
   * per deploy. Ends when the sign-ups of the last `after` hours come back, when a
   * later deploy goes live, or after a day.
   */
  deploy_signups: { level: 'signal', params: { fall: 60, expect: 5, after: 2 } },
  /**
   * A signal: a new critical or high security finding appeared on a product
   * within a day after a production deploy went live, on a product whose
   * checks already ran before it. The deploy may have exposed it. Ends when
   * those findings are fixed or accepted.
   */
  deploy_security: { level: 'signal', params: {} },
  /**
   * A product's errors in the last 15 minutes reach `times` its normal for
   * this time of day and at least `events`. Ends when they fall back under.
   */
  error_spike: { level: 'emergency', params: { times: 5, events: 20 } },
  /**
   * A key event stopped: none arrived in the time `expected` of them normally
   * take at this time of day (the same hour of the last 7 days), and never in
   * less than `silence` minutes (not `minutes`, which delays the alert). Quiet
   * hours wait longer on their own; an hour it came on fewer than 6 of the 7
   * days is never judged. Ends with the next event.
   */
  key_event_stopped: { level: 'emergency', params: { expected: 5, silence: 30 } },
  /**
   * A service went quiet: one of a product's services (the `service.name` of
   * its logs, traces and metrics) sent nothing for `longest` times the longest
   * quiet it had around this time of day on the last 7 days, and never for
   * less than `silence` minutes. A service that sends only now and then at
   * this time, or that was not heard in the last day, never fires. Ends when
   * it sends again; closed by hand, it waits for that.
   */
  service_silent: { level: 'emergency', params: { longest: 2, silence: 10 } },
  /**
   * A signal, not an emergency: a product's sign-ups in the last 24 hours are
   * `drop` percent or more below what is expected, and at least `signups` were
   * expected. Expected = shape × level: the 7 days before (the level) times the
   * part of a week these 24 weekday hours usually hold (the shape, from the 4
   * weeks before). Needs 4 weeks of sign-ups. Ends when they come back within.
   */
  signups_dropped: { level: 'signal', params: { drop: 30, signups: 10 } },
  /**
   * A signal: no sign-up on a product in the last `span` hours while its page
   * views kept at least `traffic` percent of the same hours on the 7 days
   * before, and at least `expect` sign-ups were expected in them. People come
   * and none signs up: the form or the sign-up event may be broken. Checked
   * every hour; ends with the next sign-up, or when page views fall too.
   */
  traffic_no_signups: { level: 'signal', params: { span: 6, expect: 3, traffic: 70 } },
  /**
   * A signal, not an emergency: a product's page views in the last 24 hours
   * fell `drop` percent or more under its daily average of the 7 days before,
   * while its server (server spans, or log lines) kept its pace: people still
   * came, but the page script did not count them. An ad blocker, or a broken
   * script. Needs 7 days of page views, at least `views` a day, and a server
   * signal to compare with. Ends when they come back within.
   */
  pageviews_dropped: { level: 'signal', params: { drop: 30, views: 100 } },
  /**
   * A signal, not an emergency: more people of a product went inactive (the
   * product's inactive days without a product event) in the last 7 days than
   * usual: `rise` percent or more over the weekly average of the 4 weeks
   * before, and at least `people` of them. Only people the app identifies.
   * Checked once a day; ends when the week falls back within.
   */
  people_inactive: { level: 'signal', params: { rise: 50, people: 10 } },
  /**
   * A signal: a product's log lines left their normal in the last 15 minutes,
   * against the same time of day on the 7 days before (lines on 3 of them at
   * least). Volume: `times` the normal and at least `lines`. Errors: error and
   * fatal lines are `errorShare` percent of the lines or more, `times` their
   * usual share, and at least `errorLines`. Ends when both are back within.
   */
  log_volume: {
    level: 'signal',
    params: { times: 5, lines: 1000, errorShare: 10, errorLines: 50 },
  },
  /**
   * A signal, not an emergency: a product's NPS (its NPS surveys' answers) of
   * the last 30 days is `points` or more under the 30 days before, with at
   * least `answers` answers in each. Checked once a day; ends when it is back.
   */
  nps_dropped: { level: 'signal', params: { points: 10, answers: 20 } },
  /**
   * A signal: a product's e-mails in the last 24 hours (its senders on the
   * connected providers) bounced for good `bounce` percent of the time or
   * more, or people marked `complaints` of every 1,000 as spam or more,
   * with at least `emails` sent. Providers suspend accounts near these
   * marks. Checked every 15 minutes; ends when both fall to three quarters
   * of the mark.
   */
  email_problems: { level: 'signal', params: { bounce: 4, complaints: 1, emails: 25 } },
  /**
   * A signal: a domain that sent e-mail in the last 7 days has no DKIM key
   * at its selector, or one under 1024 bits, so mailbox providers may send
   * its e-mail to spam. Checked every hour; ends when the key is there.
   */
  email_dkim: { level: 'signal', params: {} },
  /**
   * A signal crossing E-mail and Product usage: people keep signing up
   * (at least `signedUp` in 24 hours) while the e-mails that let them in
   * (welcome, confirmation, password, invite) stopped being delivered or
   * hard-bounce at `accessBounce` percent. May be blocking activation.
   */
  email_onboarding: { level: 'signal', params: { signedUp: 5, accessBounce: 10 } },
  /**
   * A signal crossing sign-ups and activation: a product's sign-ups held (the
   * last 7 days at least 60% of a usual week, and at least `weekSignups`),
   * while the share of them that did the activation event within a day fell
   * `activationFall` percent or more under the 4 weeks before. Onboarding may
   * be broken. Only products with an activation event. Checked once a day.
   */
  activation_dropped: { level: 'signal', params: { weekSignups: 20, activationFall: 30 } },
  /**
   * A signal crossing churn and failed charges: in the last 7 days at least
   * `churned` subscriptions of a product ended, `involuntaryShare` percent or
   * more of the monthly revenue lost ended after refused charges, and more
   * than in a usual week of the 4 before. Involuntary churn, which retries or
   * a reminder can win back. Checked once a day.
   */
  churn_involuntary: { level: 'signal', params: { churned: 3, involuntaryShare: 50 } },
  /**
   * A signal, not an emergency: a spike of failed logins in a product (its
   * failed-login event, picked in Security): in the last hour, at least
   * `failures` of them and `times` its hourly normal of the week before.
   * Someone trying passwords, or a broken login. Checked every hour; ends when
   * an hour falls back under.
   */
  login_failures: { level: 'signal', params: { times: 5, failures: 20 } },
  /**
   * A signal, not an emergency: `products` or more products that send events
   * steadily (in at least `hours` of the 24 hours before) stopped at the same
   * time, each for `silence` minutes or three of its usual gaps, whichever is
   * longer. Several at once points to a cause they share (the ingest, the
   * network, a key, a shared SDK), not to each product. One per organization,
   * shown on the product that stopped first and naming all of them. Ends when
   * fewer than `products` are still quiet.
   */
  products_quiet: { level: 'signal', params: { products: 2, steady: 20, silence: 30 } },
  /**
   * A signal: a continuous export destination (Settings, Export data) could
   * not deliver, or its backfill of past data failed, for `minutes` (its runs
   * keep trying, from where they stopped, so nothing is lost). One per
   * destination, shown on its first chosen product (or the organization's
   * first one when it sends every product). Ends at the next delivery.
   */
  export_failing: { level: 'signal', params: { minutes: 30 } },
  /**
   * A saved Logs search with Alert on matched a line in a product. Ends after
   * `silence` minutes without a match. Each product gets its own emergency.
   */
  log_alert: { level: 'emergency', params: { silence: 15 } },
  /**
   * An event alert crossed its limit in a product: at least (or fewer than)
   * its number of a filtered event in its window. Each alert says whether it
   * is an emergency or a signal; this rule turns them all off and picks their
   * channels. Ends when the window falls back.
   */
  event_alert: { level: 'emergency', params: {} },
  /**
   * A metric alert crossed its limit in a product (or one of its groups, such
   * as a queue): its metric above or below a number over its window. Like
   * event alerts, each says emergency or signal; this rule can only lower
   * them and picks their channels. Ends when the value is back within.
   */
  metric_alert: { level: 'emergency', params: {} },
  /**
   * In the last 15 minutes at least `percent` of a product's charges failed,
   * with at least `charges` charges. Ends when the rate falls back under.
   */
  payments_failing: { level: 'emergency', params: { percent: 20, charges: 10 } },
  /**
   * A signal: no charge at all (paid, refunded or failed) on a product in the
   * last `quiet` hours while its page views kept at least `traffic` percent of
   * the same hours on the 7 days before, and at least `usual` charges were
   * expected in them. People come and nobody reaches the gateway: checkout or
   * the payment connection may be broken. Checked every hour; ends with the
   * next charge, or when page views fall too.
   */
  traffic_no_charges: { level: 'signal', params: { quiet: 12, usual: 5, traffic: 70 } },
  /**
   * A signal: at least `cancels` paid subscriptions of a product ended in the
   * last 7 days (the customer's choice or not known), at least `hit` percent
   * of them belonged to customers its errors hit in the 3 weeks before, and
   * that is at least twice the share of its paying customers the errors hit.
   * The errors may have made them leave. Checked daily; ends when it no
   * longer holds.
   */
  churn_after_errors: { level: 'signal', params: { cancels: 3, hit: 50 } },
  /**
   * A signal: a product's AI calls of the last 7 whole days cost `rise`
   * percent or more over the weekly average of the 4 weeks before, at least
   * `weekly` US dollars, while its revenue grew less than half as much (or
   * fell). Only products with revenue in those weeks. Checked daily; ends
   * when it no longer holds.
   */
  ai_outgrows_revenue: { level: 'signal', params: { rise: 50, weekly: 10 } },
  /**
   * A product spent in one hour `times` its normal hour (the last 7 days'
   * average) and at least `dollars` US dollars. Ends when an hour falls back under.
   */
  cost_runaway: { level: 'emergency', params: { times: 3, dollars: 5 } },
  /**
   * A free tier set in Costs (Prices and free tiers) reached its warn percent
   * this period, or ran out. A signal by default: one per stage and period, on
   * the product that used the most of it. Ends when the period renews.
   */
  free_tier: { level: 'signal', params: {} },
  /**
   * A product's monthly budget set in Costs: this month's forecast reached the
   * budget's warn percent, or passed the budget. A signal by default: one per
   * stage and month. The one past the budget ends when the forecast falls back
   * under or the month turns.
   */
  cost_budget: { level: 'signal', params: {} },
  /**
   * A signal crossing Money and Product usage: in the last 7 days (each charge
   * given a day) at least `unseenCustomers` new customers paid for the first
   * time and the product has not named them since (`$customer` on an event,
   * AI call or cost), `unseenShare` percent or more of the new customers, in a
   * product that names at least half again as many of them in the 4 weeks
   * before. They may have paid and not got in. Only products that send
   * `$customer` with the gateway's customer id. Checked every 6 hours.
   */
  paid_not_seen: { level: 'signal', params: { unseenCustomers: 2, unseenShare: 50 } },
  /**
   * A signal crossing Errors and Money: in the last 6 hours errors hit at
   * least `checkoutPeople` people on pages of the buying path (checkout, pay,
   * billing, plans, cart... in the address), while the product's paid charges
   * in those hours fell `salesDrop` percent or more under the same hours of
   * the 4 weeks before, with at least `usualSales` usual. May be stopping
   * purchases. Checked every 15 minutes.
   */
  checkout_errors: {
    level: 'signal',
    params: { checkoutPeople: 3, salesDrop: 50, usualSales: 3 },
  },
  /**
   * A signal crossing Costs and Money: paying customers whose costs in the
   * last 30 days (AI calls and usage costs sent with `$customer`) reached
   * `costShare` percent of what they pay a month (their subscriptions now,
   * else what they paid in 30 days), and at least `minCost` in the
   * organization's currency. Checked once a day.
   */
  customer_unprofitable: { level: 'signal', params: { costShare: 100, minCost: 5 } },
  /**
   * A notice, not an emergency: a message for each issue seen for the first
   * time, off by default. It never reaches the strip or the timeline; it
   * closes itself, silently, once its message went out. Several new issues in
   * the same minute go out as one message per channel.
   */
  new_issue: { level: 'off', params: {} },
  /**
   * A notice: a DNS monitor's answer changed (another address, mail server or
   * TXT record) and stayed changed for two checks in a row. On by default: a
   * change nobody made is how a hijacked domain or a wrong edit shows first.
   * Closes itself once its message went out, like "New issue".
   */
  dns_changed: { level: 'emergency', params: {} },
} as const satisfies Record<string, { level: AlertLevel | 'off'; params: Record<string, number> }>

export type IncidentKind = keyof typeof RULE_DEFAULTS
export const INCIDENT_KINDS = Object.keys(RULE_DEFAULTS) as IncidentKind[]

/**
 * Kinds that only send a message: kept as incidents so the message, its
 * channels and its record work as for emergencies, but left out of every
 * list of emergencies, and closed once sent.
 */
export const NOTICE_KINDS: IncidentKind[] = ['new_issue', 'dns_changed']

export interface Rule {
  kind: string
  level: AlertLevel | 'off'
  params: Record<string, number>
  channelIds: string[] | null
  /** True when this product has its own setting instead of the organization's. */
  overridden: boolean
  /** What to do when one opens: the product's, else the organization's; null when none. */
  runbook: string | null
}

/** A runbook is plain text people read in a hurry: at most this long. */
export const RUNBOOK_MAX = 4000

/** Trimmed text, or null for an empty one; undefined when too long. */
export function cleanRunbook(value: string | null | undefined): string | null | undefined {
  const text = value?.replaceAll('\r\n', '\n').trim() ?? ''
  if (!text) return null
  return text.length > RUNBOOK_MAX ? undefined : text
}

/** Seeds the organization's rules once. Safe to call any number of times. */
export async function ensureDefaultRules(db: Db, orgId: string) {
  await db
    .insertInto('alert_rule')
    .values(
      INCIDENT_KINDS.map((kind) => ({
        id: uuidv7(),
        org_id: orgId,
        project_id: null,
        kind,
        level: RULE_DEFAULTS[kind].level,
        params: JSON.stringify(RULE_DEFAULTS[kind].params),
        channel_ids: null,
      })),
    )
    .onConflict((oc) => oc.doNothing())
    .execute()
}

/** The rules that apply to a product (or the organization's defaults when projectId is null). */
export async function listRules(db: Db, orgId: string, projectId: string | null): Promise<Rule[]> {
  await ensureDefaultRules(db, orgId)
  const rows = await db
    .selectFrom('alert_rule')
    .selectAll()
    .where('org_id', '=', orgId)
    .where((eb) =>
      projectId
        ? eb.or([eb('project_id', 'is', null), eb('project_id', '=', projectId)])
        : eb('project_id', 'is', null),
    )
    .execute()
  return INCIDENT_KINDS.map((kind) => {
    const own = rows.find((row) => row.kind === kind && row.project_id !== null)
    const base = rows.find((row) => row.kind === kind && row.project_id === null)
    const row = own ?? base
    return {
      kind,
      level: row?.level ?? RULE_DEFAULTS[kind].level,
      params: currentParams(kind, row?.params as Record<string, number> | undefined),
      channelIds: row?.channel_ids ?? null,
      overridden: Boolean(own),
      runbook: own?.runbook ?? base?.runbook ?? null,
    }
  })
}

/**
 * A rule's numbers: its defaults, with what was saved for the numbers it still
 * has. A number a rule no longer takes (service_silent's old `missed`) is left
 * out, so the panel and the tools never show it.
 */
function currentParams(kind: IncidentKind, saved: Record<string, number> | undefined) {
  const params: Record<string, number> = { ...RULE_DEFAULTS[kind].params }
  for (const key of Object.keys(params)) {
    if (saved && typeof saved[key] === 'number') params[key] = saved[key]
  }
  return params
}

export async function ruleFor(db: Db, orgId: string, projectId: string, kind: IncidentKind) {
  const rules = await listRules(db, orgId, projectId)
  return rules.find((rule) => rule.kind === kind) as Rule
}

/** Saves a rule for the organization (projectId null) or for one product. */
export async function saveRule(
  db: Db,
  orgId: string,
  projectId: string | null,
  kind: IncidentKind,
  rule: {
    level: AlertLevel | 'off'
    params: Record<string, number>
    channelIds: string[] | null
    /** Undefined keeps the saved one. */
    runbook?: string | null
  },
) {
  if (projectId) {
    const owned = await db
      .selectFrom('project')
      .select('id')
      .where('org_id', '=', orgId)
      .where('id', '=', projectId)
      .executeTakeFirst()
    if (!owned) return false
  }
  await db
    .insertInto('alert_rule')
    .values({
      id: uuidv7(),
      org_id: orgId,
      project_id: projectId,
      kind,
      level: rule.level,
      params: JSON.stringify(rule.params),
      channel_ids: rule.channelIds,
      runbook: rule.runbook ?? null,
    })
    .onConflict((oc) =>
      oc.columns(['org_id', 'project_id', 'kind']).doUpdateSet({
        level: rule.level,
        params: JSON.stringify(rule.params),
        channel_ids: rule.channelIds,
        ...(rule.runbook === undefined ? {} : { runbook: rule.runbook }),
        updated_at: new Date(),
      }),
    )
    .execute()
  return true
}

/** Sets or clears (null) the organization's runbook for one kind of emergency. */
export async function setRuleRunbook(
  db: Db,
  orgId: string,
  kind: IncidentKind,
  runbook: string | null,
) {
  await ensureDefaultRules(db, orgId)
  await db
    .updateTable('alert_rule')
    .set({ runbook, updated_at: new Date() })
    .where('org_id', '=', orgId)
    .where('project_id', 'is', null)
    .where('kind', '=', kind)
    .execute()
}

/** Drops a product's own rule, so it follows the organization's again. */
export async function resetRule(db: Db, orgId: string, projectId: string, kind: IncidentKind) {
  await db
    .deleteFrom('alert_rule')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('kind', '=', kind)
    .execute()
}

export interface OpenIncidentInput {
  orgId: string
  projectId: string
  monitorId?: string | null
  kind: IncidentKind
  /** One open incident per key: "monitor:<id>:down", "monitor:<id>:cert". */
  dedupeKey: string
  data: Record<string, unknown>
  at: Date
  /** The level this one opens at (an event alert sets its own). The rule set to off or signal still wins. */
  level?: AlertLevel
}

/**
 * Opens an incident unless one with the same key is open or the rule is off.
 * An emergency does not open while a maintenance window covers its product
 * (or its monitor): checks that run every minute open it once the window
 * ends, and the worker opens the ones of monitors still down then. Signals and
 * notices still open. Returns the new incident, or null.
 */
export async function openIncident(db: Db, input: OpenIncidentInput) {
  const rule = await ruleFor(db, input.orgId, input.projectId, input.kind)
  if (rule.level === 'off') return null
  // The rule can only lower it: a rule set to signal keeps every one a signal.
  const level = rule.level === 'signal' ? 'signal' : (input.level ?? rule.level)
  if (
    level === 'emergency' &&
    (await underMaintenance(db, input.orgId, input.projectId, input.monitorId ?? null, input.at))
  )
    return null
  const delayMinutes = rule.params.minutes ?? 0
  // The message carries the runbook in force when it opened.
  const runbook = await runbookOf(db, input.monitorId ?? null, rule)
  const data = runbook ? { ...input.data, runbook } : input.data
  const row = await db
    .insertInto('incident')
    .values({
      id: uuidv7(input.at.getTime()),
      org_id: input.orgId,
      project_id: input.projectId,
      monitor_id: input.monitorId ?? null,
      parent_id: null,
      kind: input.kind,
      level,
      dedupe_key: input.dedupeKey,
      data: JSON.stringify(data),
      channel_ids: rule.channelIds,
      started_at: input.at,
      notify_after: new Date(input.at.getTime() + delayMinutes * 60_000),
      resolved_at: null,
      acknowledged_at: null,
      notified_open_at: null,
      notified_resolve_at: null,
    })
    .onConflict((oc) => oc.column('dedupe_key').where('resolved_at', 'is', null).doNothing())
    .returningAll()
    .executeTakeFirst()
  return row ?? null
}

/** A monitor's runbook says what to do when it goes down: only those kinds use it. */
const DOWN_KINDS: string[] = ['monitor_down', 'heartbeat_missed']

/** The monitor's runbook for a down emergency, else the rule's. */
async function runbookOf(db: Db, monitorId: string | null, rule: Rule) {
  if (monitorId && DOWN_KINDS.includes(rule.kind)) {
    const monitor = await db
      .selectFrom('monitor')
      .select('runbook')
      .where('id', '=', monitorId)
      .executeTakeFirst()
    if (monitor?.runbook) return monitor.runbook
  }
  return rule.runbook
}

/**
 * What to do about an emergency now: its monitor's runbook, else its rule's
 * (the product's, else the organization's), with where it comes from.
 */
export async function currentRunbook(
  db: Db,
  incident: { org_id: string; project_id: string; monitor_id: string | null; kind: string },
): Promise<{ text: string; from: 'monitor' | 'rule' } | null> {
  if (!(INCIDENT_KINDS as string[]).includes(incident.kind)) return null
  const rule = await ruleFor(
    db,
    incident.org_id,
    incident.project_id,
    incident.kind as IncidentKind,
  )
  if (incident.monitor_id && DOWN_KINDS.includes(incident.kind)) {
    const monitor = await db
      .selectFrom('monitor')
      .select('runbook')
      .where('id', '=', incident.monitor_id)
      .where('org_id', '=', incident.org_id)
      .executeTakeFirst()
    if (monitor?.runbook) return { text: monitor.runbook, from: 'monitor' }
  }
  return rule.runbook ? { text: rule.runbook, from: 'rule' } : null
}

/** Closes the open incident with this key, and the ones grouped under it. */
export async function resolveIncident(
  db: Db,
  dedupeKey: string,
  at: Date,
  /** Closed because what it watched is gone (a key event unmarked): no "resolved" message. */
  options: { silent?: boolean } = {},
) {
  const resolved = await db
    .updateTable('incident')
    .set(options.silent ? { resolved_at: at, notified_resolve_at: at } : { resolved_at: at })
    .where('dedupe_key', '=', dedupeKey)
    .where('resolved_at', 'is', null)
    .returning(['id'])
    .executeTakeFirst()
  if (!resolved) return null
  await db
    .updateTable('incident')
    .set({ resolved_at: at })
    .where('parent_id', '=', resolved.id)
    .where('resolved_at', 'is', null)
    .execute()
  return resolved.id
}

/** Open incidents of an organization, newest first, with the product name. */
export function listOpenIncidents(db: Db, orgId: string) {
  return db
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .select([
      'incident.id',
      'incident.kind',
      'incident.level',
      'incident.data',
      'incident.started_at',
      'incident.notify_after',
      'incident.acknowledged_at',
      'incident.acknowledged_by',
      'incident.parent_id',
      'incident.monitor_id',
      'project.id as project_id',
      'project.name as project_name',
      'project.slug as project_slug',
    ])
    .where('incident.org_id', '=', orgId)
    .where('incident.resolved_at', 'is', null)
    .where('incident.kind', 'not in', NOTICE_KINDS)
    .orderBy('incident.started_at', 'desc')
    .execute()
}

/**
 * Emergencies that ended since `since`, newest first: the strip turns green
 * for a moment ("Acme Shop is back"). `closedBy` is set when someone closed
 * it by hand instead of the check passing.
 */
export function listResolvedSince(db: Db, orgId: string, since: Date) {
  return db
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .select((eb) => [
      'incident.id',
      'incident.kind',
      'incident.data',
      'incident.started_at',
      'incident.resolved_at',
      'incident.notify_after',
      'incident.acknowledged_by',
      'project.id as project_id',
      'project.name as project_name',
      'project.slug as project_slug',
      eb
        .selectFrom('incident_event')
        .select('incident_event.user_id')
        .whereRef('incident_event.incident_id', '=', 'incident.id')
        .where('incident_event.kind', '=', 'closed')
        .orderBy('incident_event.at', 'desc')
        .limit(1)
        .as('closed_by'),
    ])
    .where('incident.org_id', '=', orgId)
    .where('incident.level', '=', 'emergency')
    .where('incident.kind', 'not in', NOTICE_KINDS)
    .where('incident.resolved_at', '>=', since)
    .orderBy('incident.resolved_at', 'desc')
    .limit(20)
    .execute()
}

/**
 * Incidents that were open at some point of a period, oldest first: the "What
 * happened" timeline. `projectIds` null means every product; an empty list
 * matches nothing. Child incidents (one product down because its server is)
 * come along with their `parent_id`.
 */
export async function listIncidentsBetween(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
  from: Date,
  to: Date,
) {
  if (projectIds?.length === 0) return []
  let query = db
    .selectFrom('incident')
    .select([
      'id',
      'project_id',
      'monitor_id',
      'parent_id',
      'kind',
      'level',
      'data',
      'started_at',
      'resolved_at',
      'acknowledged_by',
    ])
    .where('org_id', '=', orgId)
    .where('kind', 'not in', NOTICE_KINDS)
    .where('started_at', '<', to)
    .where((eb) => eb.or([eb('resolved_at', 'is', null), eb('resolved_at', '>=', from)]))
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  return query.orderBy('started_at').execute()
}

/**
 * Someone takes the emergencies: the strip says who and since when, for
 * everyone. The first person wins; taking an incident someone already took, or
 * one already over, changes nothing. Returns the incidents taken now.
 */
export async function acknowledgeIncidents(
  db: Db,
  orgId: string,
  ids: string[],
  userId: string,
  at: Date,
) {
  if (ids.length === 0) return []
  const taken = await db
    .updateTable('incident')
    .set({ acknowledged_at: at, acknowledged_by: userId })
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .where('acknowledged_at', 'is', null)
    .where('resolved_at', 'is', null)
    .returning('id')
    .execute()
    .then((rows) => rows.map((row) => row.id))
  await addIncidentEvents(db, orgId, taken, userId, 'took', null, at)
  return taken
}

/**
 * Incidents waiting for a message: opened and past their delay, or resolved
 * after their opening was told. Locked, so two workers never send the same one.
 * Incidents resolved before anyone was told are closed silently (a blip).
 */
export async function claimPendingIncidents(trx: Db, now: Date) {
  await trx
    .updateTable('incident')
    .set({ notified_open_at: sql`resolved_at`, notified_resolve_at: sql`resolved_at` })
    .where('notified_open_at', 'is', null)
    .where('resolved_at', 'is not', null)
    .execute()
  return trx
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .select([
      'incident.id',
      'incident.org_id',
      'incident.kind',
      'incident.level',
      'incident.data',
      'incident.channel_ids',
      'incident.started_at',
      'incident.resolved_at',
      'incident.notified_open_at',
      'incident.parent_id',
      'project.id as project_id',
      'project.name as project_name',
      'project.slug as project_slug',
    ])
    .where((eb) =>
      eb.or([
        eb.and([
          eb('incident.notified_open_at', 'is', null),
          eb('incident.resolved_at', 'is', null),
          eb('incident.notify_after', '<=', now),
        ]),
        eb.and([
          eb('incident.resolved_at', 'is not', null),
          eb('incident.notified_resolve_at', 'is', null),
        ]),
      ]),
    )
    .where('incident.level', '=', 'emergency')
    .orderBy('incident.started_at')
    .forUpdate('incident')
    .skipLocked()
    .execute()
}

export type PendingIncident = Awaited<ReturnType<typeof claimPendingIncidents>>[number]

/**
 * Emergencies and signals open now in an organization, in the shape a message
 * describes, oldest first. Notices (a new issue) are not open things.
 */
export function listOpenForSummary(db: Db, orgId: string): Promise<PendingIncident[]> {
  return db
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .select([
      'incident.id',
      'incident.org_id',
      'incident.kind',
      'incident.level',
      'incident.data',
      'incident.channel_ids',
      'incident.started_at',
      'incident.resolved_at',
      'incident.notified_open_at',
      'incident.parent_id',
      'project.id as project_id',
      'project.name as project_name',
      'project.slug as project_slug',
    ])
    .where('incident.org_id', '=', orgId)
    .where('incident.resolved_at', 'is', null)
    .where('incident.level', 'in', ['emergency', 'signal'])
    .where('incident.kind', 'not in', NOTICE_KINDS)
    .orderBy('incident.started_at')
    .execute()
}

export async function markNotified(trx: Db, ids: string[], event: 'open' | 'resolve', at: Date) {
  if (ids.length === 0) return
  await trx
    .updateTable('incident')
    .set(event === 'open' ? { notified_open_at: at } : { notified_resolve_at: at })
    .where('id', 'in', ids)
    .execute()
}

/**
 * Adds keys to an incident's data (what was seen after it opened, such as
 * the route to the server), keeping what it already had.
 */
export async function mergeIncidentData(
  db: Db,
  incidentId: string,
  patch: Record<string, unknown>,
) {
  await db
    .updateTable('incident')
    .set({ data: sql`coalesce(data, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
    .where('id', '=', incidentId)
    .execute()
}

/** Closes notices once their message went out, without a "resolved" message. */
export async function closeNotices(trx: Db, ids: string[], at: Date) {
  if (ids.length === 0) return
  await trx
    .updateTable('incident')
    .set({ resolved_at: at, notified_resolve_at: at })
    .where('id', 'in', ids)
    .where('kind', 'in', NOTICE_KINDS)
    .where('resolved_at', 'is', null)
    .execute()
}

/** What a message with buttons shows when it is sent: nobody has taken it. */
export const NOBODY_YET = 'took:'

export async function recordNotification(
  db: Db,
  input: {
    /** Set when the message was sent with it, so its buttons can name it. */
    id?: string
    orgId: string
    /** Null for a personal e-mail, sent through the organization's e-mail channel. */
    channelId: string | null
    incidentIds: string[]
    event: 'open' | 'resolve' | 'summary' | 'mention' | 'page'
    ok: boolean
    error?: string | null
    /** The person it was for, when it was personal. */
    userId?: string | null
    /** The chat's own id for a message with buttons, and the message, to edit it later. */
    chat?: { ref: string; message: unknown }
  },
) {
  await db
    .insertInto('notification')
    .values({
      id: input.id ?? uuidv7(),
      org_id: input.orgId,
      user_id: input.userId ?? null,
      channel_id: input.channelId,
      incident_ids: input.incidentIds,
      event: input.event,
      ok: input.ok,
      error: input.error ?? null,
      ...(input.chat
        ? {
            chat_ref: input.chat.ref,
            chat_message: JSON.stringify(input.chat.message),
            chat_state: NOBODY_YET,
          }
        : {}),
    })
    .execute()
}

/**
 * When each key of a kind was last closed by a person, from `since` on. A
 * check that finds the same thing still wrong uses it to respect that choice
 * (a service removed on purpose) instead of opening it again a minute later.
 * Closes by the check itself do not count: a service that came back and went
 * quiet again opens a new emergency.
 */
export async function lastClosedByHand(db: Db, kind: IncidentKind, since: Date) {
  const rows = await db
    .selectFrom('incident')
    .innerJoin('incident_event', 'incident_event.incident_id', 'incident.id')
    .select(['incident.dedupe_key', (eb) => eb.fn.max('incident_event.at').as('closed')])
    .where('incident.kind', '=', kind)
    .where('incident_event.kind', '=', 'closed')
    .where('incident_event.at', '>=', since)
    .groupBy('incident.dedupe_key')
    .execute()
  return new Map(
    rows.flatMap((r) => (r.closed ? [[r.dedupe_key, new Date(r.closed as Date)] as const] : [])),
  )
}

/**
 * Which of these products still exist, as `org|project`, for jobs across every
 * organization that hold product ids outside Postgres (a deleted product's
 * services stay in Valkey until they are forgotten).
 */
export async function existingProducts(db: Db, projectIds: string[]) {
  if (projectIds.length === 0) return new Set<string>()
  const rows = await db
    .selectFrom('project')
    .select(['id', 'org_id'])
    .where('id', 'in', [...new Set(projectIds)])
    .execute()
  return new Set(rows.map((r) => `${r.org_id}|${r.id}`))
}

/** The names of these products, by id; a product deleted since is left out. */
export async function productNames(db: Db, projectIds: string[]) {
  if (projectIds.length === 0) return new Map<string, string>()
  const rows = await db
    .selectFrom('project')
    .select(['id', 'name'])
    .where('id', 'in', [...new Set(projectIds)])
    .execute()
  return new Map(rows.map((r) => [r.id, r.name]))
}

/** Open incidents of a kind across every organization, for the jobs that resolve them. */
/** True when an incident with this key was ever opened, open or closed. */
export async function incidentKeyUsed(db: Db, dedupeKey: string) {
  const row = await db
    .selectFrom('incident')
    .select('id')
    .where('dedupe_key', '=', dedupeKey)
    .limit(1)
    .executeTakeFirst()
  return row !== undefined
}

/** Open incidents of a kind with what they hold, for checks that end them by their data. */
export function listOpenIncidentData(db: Db, kind: IncidentKind) {
  return db
    .selectFrom('incident')
    .select(['dedupe_key', 'org_id', 'project_id', 'started_at', 'data'])
    .where('kind', '=', kind)
    .where('resolved_at', 'is', null)
    .execute()
}

export function listOpenIncidentKeys(db: Db, kind: IncidentKind) {
  return db
    .selectFrom('incident')
    .select(['dedupe_key', 'monitor_id', 'org_id', 'project_id', 'started_at'])
    .where('kind', '=', kind)
    .where('resolved_at', 'is', null)
    .execute()
}

/**
 * Closes, without a message, monitor incidents left open after their monitor
 * was paused, edited or found up by another path. Saying "back up" for a
 * monitor someone paused would be false. Returns the organization of each
 * incident closed.
 */
export async function closeStaleMonitorIncidents(db: Db, at: Date) {
  const rows = await db
    .updateTable('incident')
    .set({ resolved_at: at, notified_resolve_at: at })
    .from('monitor')
    .whereRef('monitor.id', '=', 'incident.monitor_id')
    .where('incident.kind', 'in', ['monitor_down', 'heartbeat_missed', 'provider_down'])
    .where('incident.resolved_at', 'is', null)
    .where((eb) => eb.or([eb('monitor.paused', '=', true), eb('monitor.status', '<>', 'down')]))
    .returning('incident.org_id')
    .execute()
  // "Slow" ends quietly too when its monitor is paused or lost its slow line.
  const slow = await db
    .updateTable('incident')
    .set({ resolved_at: at, notified_resolve_at: at })
    .from('monitor')
    .whereRef('monitor.id', '=', 'incident.monitor_id')
    .where('incident.kind', '=', 'monitor_slow')
    .where('incident.resolved_at', 'is', null)
    .where((eb) => eb.or([eb('monitor.paused', '=', true), eb('monitor.slow_ms', 'is', null)]))
    .returning('incident.org_id')
    .execute()
  return [...rows, ...slow].map((row) => row.org_id)
}

/** The products that changed a rule of the organization, with their own setting, by name. */
export async function listRuleOverrides(db: Db, orgId: string) {
  const rows = await db
    .selectFrom('alert_rule')
    .innerJoin('project', 'project.id', 'alert_rule.project_id')
    .select([
      'alert_rule.kind',
      'alert_rule.level',
      'alert_rule.params',
      'project.name',
      'project.slug',
    ])
    .where('alert_rule.org_id', '=', orgId)
    .where('alert_rule.project_id', 'is not', null)
    .orderBy('project.name')
    .execute()
  return rows.map((row) => ({
    kind: row.kind,
    level: row.level,
    params: (row.params as Record<string, number>) ?? {},
    product: { name: row.name, slug: row.slug },
  }))
}

export interface Happening {
  at: Date
  /** `down`: an emergency began; `signal`: a signal began; `back`: it ended; `took`: someone is on it. */
  kind: 'down' | 'signal' | 'back' | 'took'
  incident: string
  projectId: string
  product: string
  /** The monitor's name, when the incident has one. */
  name: string | null
  /** Who took it, for `took`; who closed it by hand, for `back`. */
  person: string | null
}

/**
 * What happened since a moment, newest first, for the TV's "What happened"
 * line: emergencies and signals that began (once their wait was over), ended
 * and were taken.
 */
export async function listHappenings(
  db: Db,
  orgId: string,
  since: Date,
  limit = 12,
  now = new Date(),
): Promise<Happening[]> {
  const base = db
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .where('incident.org_id', '=', orgId)
    .where('incident.parent_id', 'is', null)
    .where('incident.kind', 'not in', NOTICE_KINDS)
    .where('incident.notify_after', '<=', now)
  const [started, ended, took] = await Promise.all([
    base
      .select([
        'incident.started_at as at',
        'incident.kind',
        'incident.level',
        'incident.data',
        'project.id as project_id',
        'project.name as product',
      ])
      .where('incident.started_at', '>=', since)
      .orderBy('incident.started_at', 'desc')
      .limit(limit)
      .execute(),
    base
      .select([
        'incident.resolved_at as at',
        'incident.kind',
        'incident.data',
        'project.id as project_id',
        'project.name as product',
        (eb) =>
          eb
            .selectFrom('incident_event')
            .innerJoin('auth_user', 'auth_user.id', 'incident_event.user_id')
            .select('auth_user.name')
            .whereRef('incident_event.incident_id', '=', 'incident.id')
            .where('incident_event.kind', '=', 'closed')
            .limit(1)
            .as('closer'),
      ])
      .where('incident.resolved_at', '>=', since)
      .orderBy('incident.resolved_at', 'desc')
      .limit(limit)
      .execute(),
    db
      .selectFrom('incident_event')
      .innerJoin('incident', 'incident.id', 'incident_event.incident_id')
      .innerJoin('project', 'project.id', 'incident.project_id')
      .leftJoin('auth_user', 'auth_user.id', 'incident_event.user_id')
      .select([
        'incident_event.at',
        'incident.kind',
        'incident.data',
        'project.id as project_id',
        'project.name as product',
        'auth_user.name as person',
      ])
      .where('incident_event.org_id', '=', orgId)
      .where('incident_event.kind', '=', 'took')
      .where('incident_event.at', '>=', since)
      .orderBy('incident_event.at', 'desc')
      .limit(limit)
      .execute(),
  ])
  const nameOf = (data: unknown) => {
    const name = (data as { name?: unknown } | null)?.name
    return typeof name === 'string' ? name : null
  }
  const all: Happening[] = [
    ...started.map((r) => ({
      at: r.at,
      kind: r.level === 'emergency' ? ('down' as const) : ('signal' as const),
      incident: r.kind,
      projectId: r.project_id,
      product: r.product,
      name: nameOf(r.data),
      person: null,
    })),
    ...ended.map((r) => ({
      at: r.at as Date,
      kind: 'back' as const,
      incident: r.kind,
      projectId: r.project_id,
      product: r.product,
      name: nameOf(r.data),
      person: r.closer ?? null,
    })),
    ...took.map((r) => ({
      at: r.at,
      kind: 'took' as const,
      incident: r.kind,
      projectId: r.project_id,
      product: r.product,
      name: nameOf(r.data),
      person: r.person ?? null,
    })),
  ]
  return all.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit)
}
