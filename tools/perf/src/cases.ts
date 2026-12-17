/**
 * What the bench times: the screens people open most and the MCP tools AI apps
 * call most, each with the largest scope it takes (every product) and one
 * product. `{big}` is the busiest product of the seed, `{issue}`, `{trace}` and
 * `{incident}` one of its records, `{from90}` and `{today}` the last 90 days,
 * `{from365}` the last year (imported history before the seed's own days).
 */
export interface Case {
  /** Stable name: the key in budgets.json. */
  name: string
  kind: 'page' | 'mcp'
  /** Page path, or MCP tool. */
  target: string
  /** MCP arguments. */
  args?: Record<string, unknown>
}

const page = (name: string, target: string): Case => ({ name, kind: 'page', target })
const tool = (name: string, target: string, args: Record<string, unknown> = {}): Case => ({
  name,
  kind: 'mcp',
  target,
  args,
})

export const CASES: Case[] = [
  page('overview all', '/all'),
  page('overview product', '/p/{big}'),
  page('traffic all', '/all/traffic'),
  page('traffic all 30 days', '/all/traffic?period=30d'),
  page('traffic all 90 days', '/all/traffic?from={from90}&to={today}'),
  page('traffic product', '/p/{big}/traffic'),
  page('usage all', '/all/usage'),
  page('usage all 30 days', '/all/usage?period=30d'),
  page('usage product', '/p/{big}/usage'),
  page('errors all', '/all/errors'),
  page('errors product', '/p/{big}/errors'),
  page('error issue', '/p/{big}/errors/{issue}'),
  page('logs all', '/all/logs'),
  page('logs product', '/p/{big}/logs'),
  page('traces product', '/p/{big}/logs/traces'),
  page('trace', '/p/{big}/logs/traces/{trace}'),
  page('metrics product', '/p/{big}/logs/metrics'),
  page('uptime all', '/all/uptime'),
  page('uptime product', '/p/{big}/uptime'),
  page('incidents all', '/all/incidents'),
  page('emergency', '/p/{big}/emergencies/{incident}'),
  page('costs all', '/all/costs'),
  page('costs product', '/p/{big}/costs'),
  page('audit log', '/settings/audit'),
  page('traffic product 1 year', '/p/{big}/traffic?from={from365}&to={today}'),
  page('clicks product', '/p/{big}/usage/clicks?days=30'),
  page('surveys product', '/p/{big}/usage/surveys'),
  page('deploys all', '/all/uptime/deploys'),
  page('deploys product', '/p/{big}/uptime/deploys'),
  page('money all', '/all/money'),
  page('money product', '/p/{big}/money'),
  page('result all', '/all/result'),
  page('seo all', '/all/seo'),
  page('email all', '/all/email'),
  tool('mcp overview', 'overview'),
  tool('mcp traffic', 'traffic', { days: 30 }),
  tool('mcp usage', 'usage', { days: 30 }),
  tool('mcp list_issues', 'list_issues', { hours: 720 }),
  tool('mcp issue_details', 'issue_details', { issue: '{issue}' }),
  tool('mcp search_logs', 'search_logs', { product: '{big}', query: 'payment', minutes: 1440 }),
  tool('mcp traces', 'traces', { product: '{big}', hours: 24 }),
  tool('mcp metrics', 'metrics', { product: '{big}', metric: 'queue.depth', hours: 24 }),
  tool('mcp uptime_status', 'uptime_status'),
  tool('mcp incidents', 'incidents'),
  tool('mcp ai_usage', 'ai_usage', { days: 30 }),
  tool('mcp costs', 'costs'),
  tool('mcp clicks', 'clicks', { product: '{big}', days: 30 }),
  tool('mcp surveys', 'surveys', { product: '{big}', days: 90 }),
  tool('mcp deploy_health', 'deploy_health'),
  tool('mcp money', 'money'),
  tool('mcp money_breakdown', 'money_breakdown'),
  tool('mcp goals', 'goals', { days: 30 }),
  tool('mcp seo_findings', 'seo_findings'),
  tool('mcp email', 'email'),
  tool('mcp servers', 'servers'),
]

/** Fills `{name}` placeholders in a path or in MCP arguments. */
export function fill<T>(value: T, vars: Record<string, string>): T {
  const text = JSON.stringify(value).replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all)
  return JSON.parse(text) as T
}
