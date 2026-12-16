/**
 * The audit log: who changed what in an organization, from the panel, the MCP
 * server or the REST API. Every change has an action name; each action belongs
 * to one item (what was changed) and says what was done to it, so the panel
 * filters by item and shows both in the person's language. A new change adds
 * its line here; nothing in the database changes.
 */
export const AUDIT_ITEMS = [
  'product',
  'group',
  'source',
  'key',
  'monitor',
  'channel',
  'rule',
  'emergency',
  'issue',
  'comment',
  'member',
  'organization',
  'money',
  'costs',
  'data',
  'security',
  'seo',
  'status',
  'chart',
  'goal',
  'deploy',
  'tracker',
  'account',
  'oncall',
] as const
export type AuditItem = (typeof AUDIT_ITEMS)[number]

export const AUDIT_VERBS = [
  'create',
  'change',
  'rename',
  'delete',
  'test',
  'take',
  'note',
  'close',
  'rotate',
  'stop',
  'connect',
  'remove',
  'invite',
  'join',
  'cancel',
  'export',
  'accept',
  'pause',
  'resume',
  'enable',
  'disable',
  'revoke',
  'approve',
  'explain',
  'draft',
] as const
export type AuditVerb = (typeof AUDIT_VERBS)[number]

/**
 * Every change the log knows, by action name: the MCP tools that change
 * something keep their own name, so the panel and an AI app doing the same
 * thing read the same line.
 */
export const AUDIT_ACTIONS = {
  // Products and their setup
  create_product: ['product', 'create'],
  rename_product: ['product', 'rename'],
  delete_product: ['product', 'delete'],
  set_area: ['product', 'change'],
  set_browser_address: ['product', 'change'],
  set_visitor_mode: ['product', 'change'],
  set_signup_event: ['product', 'change'],
  set_person_profiles: ['product', 'change'],
  set_activation: ['product', 'change'],
  set_login_event: ['security', 'change'],
  add_code_host: ['security', 'change'],
  remove_code_host: ['security', 'delete'],
  set_repositories: ['security', 'change'],
  set_north_star: ['product', 'change'],
  set_data_kept: ['product', 'change'],
  set_overview_cards: ['account', 'change'],
  // Groups
  create_group: ['group', 'create'],
  update_group: ['group', 'change'],
  delete_group: ['group', 'delete'],
  // Sources and ingest limits
  create_source: ['source', 'create'],
  update_source: ['source', 'change'],
  delete_source: ['source', 'delete'],
  use_source_for_area: ['source', 'change'],
  set_source_rate_limit: ['source', 'change'],
  set_source_rules: ['source', 'change'],
  // Keys, tokens and links
  rotate_key: ['key', 'rotate'],
  stop_old_key: ['key', 'stop'],
  create_source_map_token: ['key', 'create'],
  delete_source_map: ['key', 'delete'],
  create_api_token: ['key', 'create'],
  revoke_api_token: ['key', 'revoke'],
  approve_app: ['key', 'approve'],
  create_tv_link: ['key', 'create'],
  stop_tv_link: ['key', 'stop'],
  create_uptime_location: ['key', 'create'],
  delete_uptime_location: ['key', 'delete'],
  // Monitors
  create_monitor: ['monitor', 'create'],
  update_monitor: ['monitor', 'change'],
  pause_monitor: ['monitor', 'pause'],
  resume_monitor: ['monitor', 'resume'],
  delete_monitor: ['monitor', 'delete'],
  set_slo: ['monitor', 'change'],
  // Channels
  create_channel: ['channel', 'create'],
  update_channel: ['channel', 'change'],
  delete_channel: ['channel', 'delete'],
  test_channel: ['channel', 'test'],
  // Rules: what alerts and when
  set_alert_rule: ['rule', 'change'],
  set_service_watch: ['rule', 'change'],
  set_daily_summary: ['rule', 'change'],
  save_event_alert: ['rule', 'change'],
  delete_event_alert: ['rule', 'delete'],
  save_metric_alert: ['rule', 'change'],
  delete_metric_alert: ['rule', 'delete'],
  save_log_search: ['rule', 'change'],
  delete_log_search: ['rule', 'delete'],
  set_key_event: ['rule', 'change'],
  save_funnel: ['rule', 'change'],
  delete_funnel: ['rule', 'delete'],
  save_segment: ['rule', 'change'],
  delete_segment: ['rule', 'delete'],
  add_chart_note: ['product', 'change'],
  delete_chart_note: ['product', 'delete'],
  // Emergencies and errors
  take_emergencies: ['emergency', 'take'],
  add_emergency_note: ['emergency', 'note'],
  close_emergency: ['emergency', 'close'],
  open_incident: ['emergency', 'create'],
  explain_emergency: ['emergency', 'explain'],
  // Post-incident reviews
  save_postmortem: ['emergency', 'change'],
  draft_postmortem: ['emergency', 'draft'],
  // The organization's own AI key, for explaining emergencies
  save_ai_settings: ['key', 'change'],
  delete_ai_settings: ['key', 'delete'],
  test_ai_settings: ['key', 'test'],
  set_ai_settings: ['key', 'change'],
  // On call
  save_schedule: ['oncall', 'change'],
  delete_schedule: ['oncall', 'delete'],
  add_override: ['oncall', 'create'],
  delete_override: ['oncall', 'delete'],
  save_escalation_policy: ['oncall', 'change'],
  delete_escalation_policy: ['oncall', 'delete'],
  make_calendar_link: ['account', 'rotate'],
  stop_calendar_link: ['account', 'stop'],
  update_issue: ['issue', 'change'],
  add_comment: ['comment', 'create'],
  delete_comment: ['comment', 'delete'],
  // People
  change_role: ['member', 'change'],
  set_member_access: ['member', 'change'],
  remove_member: ['member', 'remove'],
  invite_member: ['member', 'invite'],
  cancel_invitation: ['member', 'cancel'],
  join_organization: ['member', 'join'],
  reset_two_factor: ['member', 'disable'],
  // The organization
  rename_organization: ['organization', 'rename'],
  set_region: ['organization', 'change'],
  require_two_factor: ['organization', 'change'],
  set_item_quota: ['organization', 'change'],
  set_watcher: ['organization', 'change'],
  remove_watcher: ['organization', 'remove'],
  set_sso: ['organization', 'change'],
  verify_sso_domains: ['organization', 'change'],
  delete_sso: ['organization', 'remove'],
  // Money
  connect_money: ['money', 'connect'],
  rename_money_connection: ['money', 'rename'],
  update_money_keys: ['money', 'change'],
  stop_money_connection: ['money', 'stop'],
  remove_money_connection: ['money', 'remove'],
  use_money_connection: ['money', 'change'],
  set_account_parts: ['money', 'change'],
  add_money_webhook: ['money', 'create'],
  // Costs, expenses and stores
  connect_cost: ['costs', 'connect'],
  rename_cost_connection: ['costs', 'rename'],
  update_cost_key: ['costs', 'change'],
  stop_cost_connection: ['costs', 'stop'],
  remove_cost_connection: ['costs', 'remove'],
  share_cost: ['costs', 'change'],
  set_cost_budget: ['costs', 'change'],
  add_fixed_cost: ['costs', 'create'],
  update_fixed_cost: ['costs', 'change'],
  add_expense: ['costs', 'create'],
  update_expense: ['costs', 'change'],
  delete_expense: ['costs', 'delete'],
  set_tax_rate: ['costs', 'change'],
  set_usage_price: ['costs', 'change'],
  delete_usage_price: ['costs', 'delete'],
  connect_infra: ['costs', 'connect'],
  update_infra_key: ['costs', 'change'],
  set_container_product: ['costs', 'change'],
  remove_infra: ['costs', 'remove'],
  connect_store: ['costs', 'connect'],
  update_store_key: ['costs', 'change'],
  set_store_app_product: ['costs', 'change'],
  set_play_app_product: ['costs', 'change'],
  set_search_site_product: ['costs', 'change'],
  remove_store: ['costs', 'remove'],
  // Status pages and maintenance windows
  save_status_page: ['status', 'change'],
  delete_status_page: ['status', 'delete'],
  post_status_update: ['status', 'note'],
  delete_status_incident: ['status', 'delete'],
  delete_status_subscriber: ['status', 'delete'],
  save_maintenance: ['status', 'change'],
  end_maintenance: ['status', 'stop'],
  delete_maintenance: ['status', 'delete'],
  save_goal: ['goal', 'change'],
  delete_goal: ['goal', 'delete'],
  // Deploys
  record_deploy: ['deploy', 'create'],
  connect_deploys: ['deploy', 'connect'],
  update_deploy_secret: ['deploy', 'change'],
  set_deploy_target_product: ['deploy', 'change'],
  remove_deploy_connection: ['deploy', 'remove'],
  // Issue trackers
  connect_issue_tracker: ['tracker', 'connect'],
  remove_issue_tracker: ['tracker', 'remove'],
  open_tracker_issue: ['tracker', 'create'],
  // Saved charts
  save_chart: ['chart', 'change'],
  move_chart: ['chart', 'change'],
  delete_chart: ['chart', 'delete'],
  // Data
  delete_person: ['data', 'delete'],
  import_traffic: ['data', 'create'],
  delete_traffic_import: ['data', 'delete'],
  export_data: ['data', 'export'],
  export_audit: ['data', 'export'],
  create_export: ['data', 'create'],
  update_export: ['data', 'change'],
  test_export: ['data', 'test'],
  delete_export: ['data', 'delete'],
  // Security
  accept_finding: ['security', 'accept'],
  set_subdomains: ['security', 'change'],
  prove_domain: ['security', 'change'],
  // SEO
  set_seo_finding_aside: ['seo', 'change'],
  // The person's own account
  enable_two_factor: ['account', 'enable'],
  disable_two_factor: ['account', 'disable'],
  new_backup_codes: ['account', 'create'],
  delete_passkey: ['account', 'delete'],
  change_password: ['account', 'change'],
  link_chat: ['account', 'connect'],
  unlink_chat: ['account', 'remove'],
  set_my_notifications: ['account', 'change'],
} as const satisfies Record<string, readonly [AuditItem, AuditVerb]>

export type AuditAction = keyof typeof AUDIT_ACTIONS

export function isAuditAction(value: string): value is AuditAction {
  return Object.hasOwn(AUDIT_ACTIONS, value)
}

export function isAuditItem(value: string): value is AuditItem {
  return (AUDIT_ITEMS as readonly string[]).includes(value)
}
