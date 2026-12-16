/**
 * The kinds an emergency's title is written for (`emergency.titles.<kind>`);
 * any other reads as "other", with its name.
 */
export const TITLE_KINDS = [
  'monitor_down',
  'heartbeat_missed',
  'cert_expiring',
  'domain_expiring',
  'container_down',
  'container_restarting',
  'deploy_failed',
  'deploy_errors',
  'deploy_signups',
  'deploy_security',
  'traffic_no_signups',
  'error_spike',
  'key_event_stopped',
  'service_silent',
  'log_alert',
  'event_alert',
  'metric_alert',
  'payments_failing',
  'cost_runaway',
  'free_tier',
  'signups_dropped',
  'pageviews_dropped',
  'people_inactive',
  'security_critical',
  'security_high',
  'security_medium',
  'security_low',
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
