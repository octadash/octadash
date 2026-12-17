/**
 * The kinds an emergency's title is written for (`emergency.titles.<kind>`);
 * any other reads as "other", with its name.
 */
export const TITLE_KINDS = [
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
] as const
export type TitleKind = (typeof TITLE_KINDS)[number]

export function titleKind(kind: string): TitleKind | 'other' {
  return (TITLE_KINDS as readonly string[]).includes(kind) ? (kind as TitleKind) : 'other'
}

/** The values an emergency's title reads from what the check saved. */
export function titleValues(product: string, data: Record<string, unknown>, fallbackName = '') {
  const text = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : '')
  return {
    product,
    name: text('name') || fallbackName,
    days: typeof data.days === 'number' ? data.days : 0,
    event: text('event'),
    service: text('service'),
    search: text('search'),
    alert: text('alert'),
    group: text('group') || 'none',
    stage: data.stage === 'over' ? 'over' : 'near',
  }
}

/**
 * How a disk-filling emergency says when the disk is full: `hoursLeft` is null
 * when it is not growing (it is past the limit already).
 */
export function diskLeft(hoursLeft: unknown) {
  if (typeof hoursLeft !== 'number') return { left: 'none', leftHours: 0, leftDays: 0 }
  return hoursLeft < 48
    ? { left: 'hours', leftHours: Math.round(hoursLeft), leftDays: 0 }
    : { left: 'days', leftHours: 0, leftDays: Math.round(hoursLeft / 24) }
}
