import type { ColumnType, Generated } from 'kysely'
import type { IngestRules } from './ingest-rules'

/**
 * Database schema, table by table. Every table that holds customer data carries
 * `org_id` (and `project_id` where it belongs to a product) so the same schema
 * serves a single self-hosted install and a multi-tenant cloud
 * (see docs/architecture.md).
 *
 * `auth_*` tables belong to Better Auth (camelCase columns); only the columns
 * Octadash reads directly are typed here.
 */
export interface Database {
  octadash_instance: OctadashInstanceTable
  organization_settings: OrganizationSettingsTable
  project: ProjectTable
  project_slug_alias: ProjectSlugAliasTable
  tv_link: TvLinkTable
  api_token: ApiTokenTable
  oauth_client: OauthClientTable
  oauth_code: OauthCodeTable
  error_issue: ErrorIssueTable
  key_event: KeyEventTable
  traffic_goal: TrafficGoalTable
  traffic_import: TrafficImportTable
  funnel: FunnelTable
  log_search: LogSearchTable
  event_alert: EventAlertTable
  segment: SegmentTable
  survey: SurveyTable
  chart_note: ChartNoteTable
  metric_alert: MetricAlertTable
  artifact_bundle: ArtifactBundleTable
  artifact_file: ArtifactFileTable
  connection: ConnectionTable
  connection_project: ConnectionProjectTable
  infra_resource: InfraResourceTable
  infra_event: InfraEventTable
  deploy: DeployTable
  deploy_target: DeployTargetTable
  email_sender: EmailSenderTable
  external_issue: ExternalIssueTable
  store_app: StoreAppTable
  store_import: StoreImportTable
  store_day: StoreDayTable
  store_sales: StoreSalesTable
  service_watch: ServiceWatchTable
  security_finding: SecurityFindingTable
  code_host: CodeHostTable
  code_repo: CodeRepoTable
  security_run: SecurityRunTable
  seo_finding: SecurityFindingTable
  seo_run: SecurityRunTable
  subdomain: SubdomainTable
  subdomain_scan: SubdomainScanTable
  project_domain: ProjectDomainTable
  domain_proof: DomainProofTable
  person_deletion: PersonDeletionTable
  audit_event: AuditEventTable
  person_notification: PersonNotificationTable
  export_destination: ExportDestinationTable
  uptime_location: UptimeLocationTable
  fx_rate: FxRateTable
  cost_share: CostShareTable
  cost_split_history: CostSplitHistoryTable
  fixed_cost: FixedCostTable
  cost_day: CostDayTable
  cost_hour: CostHourTable
  cost_budget: CostBudgetTable
  usage_price: UsagePriceTable
  usage_price_version: UsagePriceVersionTable
  expense: ExpenseTable
  payment_card: PaymentCardTable
  expense_share: ExpenseShareTable
  tax_rate: TaxRateTable
  cash_balance: CashBalanceTable
  source: SourceTable
  source_key: SourceKeyTable
  project_area: ProjectAreaTable
  monitor: MonitorTable
  monitor_outage: MonitorOutageTable
  channel: ChannelTable
  alert_rule: AlertRuleTable
  incident: IncidentTable
  incident_event: IncidentEventTable
  issue_comment: IssueCommentTable
  notification: NotificationTable
  chat_link: ChatLinkTable
  daily_summary: DailySummaryTable
  product_group: ProductGroupTable
  oncall_schedule: OncallScheduleTable
  oncall_override: OncallOverrideTable
  escalation_policy: EscalationPolicyTable
  calendar_feed: CalendarFeedTable
  ai_setting: AiSettingTable
  incident_explanation: IncidentExplanationTable
  postmortem: PostmortemTable
  backup_run: BackupRunTable
  monitor_user: MonitorUserTable
  emergency_action: EmergencyActionTable
  action_run: ActionRunTable
  product_group_member: ProductGroupMemberTable
  auth_user: AuthUserTable
  auth_organization: AuthOrganizationTable
  auth_member: AuthMemberTable
  auth_invitation: AuthInvitationTable
  member_seen: MemberSeenTable
  overview_cards: OverviewCardsTable
  saved_chart: SavedChartTable
  invitation_email: InvitationEmailTable
  member_access: MemberAccessTable
  invitation_access: InvitationAccessTable
  status_page: StatusPageTable
  status_page_component: StatusPageComponentTable
  status_incident: StatusIncidentTable
  status_incident_monitor: StatusIncidentMonitorTable
  status_incident_update: StatusIncidentUpdateTable
  maintenance_window: MaintenanceWindowTable
  status_subscriber: StatusSubscriberTable
  status_notification: StatusNotificationTable
  status_delivery: StatusDeliveryTable
  maintenance_target: MaintenanceTargetTable
}

type CreatedAt = ColumnType<Date, Date | undefined, never>

export type WatcherStatus = 'unknown' | 'ok' | 'failing'

export interface OctadashInstanceTable {
  id: Generated<string>
  created_at: CreatedAt
  /** Encrypted ping URL of the outside watcher (Healthchecks.io or similar). */
  watcher_url: ColumnType<string | null, string | null | undefined, string | null>
  watcher_status: ColumnType<WatcherStatus, WatcherStatus | undefined, WatcherStatus>
  watcher_checked_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  watcher_error: ColumnType<string | null, string | null | undefined, string | null>
  /** The backups the worker makes on its own (see backup-schedule.ts); null when off. */
  backup_schedule: ColumnType<
    Record<string, unknown> | null,
    string | null | undefined,
    string | null
  >
  /** The scheduled moment the last scheduled backup was for. */
  backup_slot: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Where backups go, chosen in the panel (see backup-target.ts); null: the server's settings. */
  backup_target: ColumnType<
    Record<string, unknown> | null,
    string | null | undefined,
    string | null
  >
}

export type IssueStatus = 'unresolved' | 'resolved' | 'ignored'

/** When an ignored issue comes back: after `count` more events, `people` more people, or at `until` (ms). */
export interface IgnoreUntil {
  count?: number
  people?: number
  until?: number
}

/** The same error in the same place; each occurrence is a row in ClickHouse. */
export interface ErrorIssueTable {
  id: string
  org_id: string
  project_id: string
  fingerprint: string
  type: string
  value: string
  culprit: string
  platform: string
  level: string
  handled: boolean
  first_seen: Date
  last_seen: Date
  first_release: string
  last_release: string
  times_seen: ColumnType<string, number | string | undefined, number | string>
  status: ColumnType<IssueStatus, IssueStatus | undefined, IssueStatus>
  status_at: Date | null
  status_by: string | null
  resolved_release: string | null
  ignore_until: Json | null
  ignored_times_seen: ColumnType<
    string | null,
    number | string | null | undefined,
    number | string | null
  >
  regressed_at: Date | null
  acknowledged_by: string | null
  acknowledged_at: Date | null
}

/** An event a product cannot live without; see migration 0021. */
export interface KeyEventTable {
  project_id: string
  org_id: string
  event: string
  created_by: string | null
  created_at: CreatedAt
}

/** A page or an event a site wants visitors to reach. */
/** Traffic history imported from another tool; its numbers live in ClickHouse. */
export interface TrafficImportTable {
  id: string
  org_id: string
  project_id: string
  tool: 'plausible' | 'umami' | 'google-analytics'
  file_name: string
  first_day: string
  last_day: string
  pageviews: ColumnType<string, number | string, never>
  visitors: ColumnType<string, number | string, never>
  created_by: string
  created_at: CreatedAt
}

export interface TrafficGoalTable {
  id: string
  org_id: string
  project_id: string
  name: string
  kind: 'page' | 'event'
  match: string
  created_by: Generated<string>
  created_at: CreatedAt
}

/** Steps in order, counted per person within `window_days`. */
export interface FunnelTable {
  id: string
  org_id: string
  project_id: string
  name: string
  steps: Json
  window_days: ColumnType<number, number | undefined, number>
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A saved Logs search; with `alert` on it is a "Log alert" rule. */
export interface LogSearchTable {
  id: string
  org_id: string
  name: string
  query: string
  alert: ColumnType<boolean, boolean | undefined, boolean>
  /** When the alert was turned on: lines before it never fire. */
  alert_since: Date | null
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A fixed limit on a filtered event; see migration 0036. */
/** An upload of built files and their source maps (see migration 0038). */
export interface ArtifactBundleTable {
  id: string
  org_id: string
  /** SHA-1 of the zip, as sentry-cli names it. */
  checksum: string
  /** The products it serves; empty: every product of the organization. */
  project_ids: ColumnType<string[], string[] | undefined, string[]>
  release: string | null
  dist: string | null
  files: ColumnType<number, number | undefined, number>
  bytes: ColumnType<string, number | undefined, number>
  created_at: ColumnType<Date, Date | undefined, never>
  last_used_at: Date | null
  /** Removed in the panel; the worker removes its files and then the row. */
  deleted_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

/** One file of an artifact bundle, unpacked into file storage at `storage_key`. */
export interface ArtifactFileTable {
  bundle_id: string
  org_id: string
  /** Its path inside the zip. */
  path: string
  /** source, minified_source, source_map or indexed_ram_bundle. */
  type: string
  /** Its address with "~" for any host: "~/static/js/app.js". */
  url: string
  debug_id: string | null
  /** The `sourcemap` header of a built file: where its map is. */
  sourcemap: string
  storage_key: string
  bytes: number
}

/** A note on the charts at a moment ("launched here"); no product: every product. */
export interface ChartNoteTable {
  id: string
  org_id: string
  project_id: string | null
  at: Date
  text: string
  created_by: string | null
  created_at: CreatedAt
}

/** A named group of people of one product, kept as its rule (see segments.ts). */
export interface SegmentTable {
  id: string
  org_id: string
  project_id: string
  name: string
  /** JSON: the SegmentRule. */
  rule: ColumnType<unknown, string, string>
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** An in-app survey of a product (see surveys.ts). */
export interface SurveyTable {
  id: string
  org_id: string
  project_id: string
  kind: 'nps' | 'csat' | 'feedback' | 'choice'
  question: string
  after_days: ColumnType<number, number | undefined, number>
  active: ColumnType<boolean, boolean | undefined, boolean>
  options: ColumnType<string[], string[] | undefined, string[]>
  page: string | null
  segment_id: string | null
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface EventAlertTable {
  id: string
  org_id: string
  /** Null: every product of the organization, each on its own. */
  project_id: string | null
  name: string
  event: string
  /** JSON: [{ property, op, value }]. */
  filters: ColumnType<unknown, string | undefined, string>
  measure: ColumnType<'count' | 'sum', 'count' | 'sum' | undefined, 'count' | 'sum'>
  measure_property: string | null
  /** Only the people of this segment (null: everyone). */
  segment_id: ColumnType<string | null, string | null | undefined, string | null>
  comparison: ColumnType<
    'at_least' | 'fewer_than',
    'at_least' | 'fewer_than' | undefined,
    'at_least' | 'fewer_than'
  >
  threshold: number
  window_minutes: number
  level: ColumnType<AlertLevel, AlertLevel | undefined, AlertLevel>
  enabled: ColumnType<boolean, boolean | undefined, boolean>
  /** When it was last turned on or changed: "fewer than" waits one window from here. */
  enabled_since: ColumnType<Date, Date | undefined, Date>
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A metric above or below a limit; see migration 0037. */
export interface MetricAlertTable {
  id: string
  org_id: string
  project_id: string | null
  name: string
  metric: string
  filters: ColumnType<unknown, string | undefined, string>
  agg: string
  group_by: string | null
  comparison: ColumnType<'above' | 'below', 'above' | 'below' | undefined, 'above' | 'below'>
  threshold: number
  window_minutes: number
  level: ColumnType<AlertLevel, AlertLevel | undefined, AlertLevel>
  enabled: ColumnType<boolean, boolean | undefined, boolean>
  enabled_since: ColumnType<Date, Date | undefined, Date>
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A gateway account Money (and later Costs) reads from. */
export interface ConnectionTable {
  id: string
  org_id: string
  /** stripe, asaas, abacatepay, paddle, revenuecat. */
  integration: string
  name: string
  /** JSON of { key, webhookSecret? }, each value encrypted with OCTADASH_SECRET. */
  secrets: string
  /** The key's last characters, to tell keys apart without showing them. */
  key_hint: Generated<string>
  /** The random part of /hooks/<integration>/<token>. */
  webhook_token: string
  /** importing, ok or failing. */
  status: Generated<string>
  last_error: string | null
  imported_at: Date | null
  synced_at: Date | null
  subscriptions_synced_at: Date | null
  /** Last webhook that arrived with a good signature. */
  webhook_at: Date | null
  /** Costs: how the part no product claims is divided (equal, traffic, percent). */
  split: Generated<string>
  /** A warning that does not stop the reads (Google Play: no vitals); null for none. */
  notice: ColumnType<string | null, string | null | undefined, string | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** What a hosting platform (Coolify) runs, as last read. */
export interface InfraResourceTable {
  connection_id: string
  /** The platform's id. */
  id: string
  org_id: string
  /** The product it belongs to; null until someone says. */
  project_id: ColumnType<string | null, string | null | undefined, string | null>
  /** app, service or database. */
  kind: string
  name: string
  /** The platform's project and environment. */
  grp: Generated<string>
  /** The platform's own words ("running:healthy"). */
  status: Generated<string>
  /** running, starting, restarting, degraded, stopped or unknown. */
  state: Generated<string>
  /** healthy, unhealthy or unknown. */
  health: Generated<string>
  state_since: Generated<Date>
  restarts: Generated<number>
  last_restart_at: Date | null
  last_restart_reason: string | null
  gave_up: Generated<boolean>
  url: string | null
  link: string | null
  /** The deploy running on it now. */
  deploying: ColumnType<string | null, string | null | undefined, string | null>
  seen_at: Generated<Date>
  gone_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  created_at: CreatedAt
}

/** An app of an app store account (App Store Connect or Google Play), and the product it belongs to. */
export interface StoreAppTable {
  connection_id: string
  /** The store's id: the Apple ID, or the package name on Google Play. */
  id: string
  org_id: string
  /** The product it belongs to; null until someone says. */
  project_id: ColumnType<string | null, string | null | undefined, string | null>
  name: string
  bundle_id: Generated<string>
  sku: Generated<string>
  /** The store's id for the daily reports Octadash asked for. */
  ongoing_request: ColumnType<string | null, string | null | undefined, string | null>
  /** The store's id for the past, asked once. */
  snapshot_request: ColumnType<string | null, string | null | undefined, string | null>
  requested_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Why asking for the reports failed (a key without Admin), or why Google Play vitals could not be read; null when nothing failed. */
  request_error: ColumnType<string | null, string | null | undefined, string | null>
  /** The last day with rows ("2026-11-29"); null while the store makes the first files. */
  data_through: ColumnType<string | null, string | null | undefined, string | null>
  imported_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Who counts its in-app purchases: 'apple', 'revenuecat', or 'unknown' until checked. */
  iap_by: Generated<string>
  seen_at: Generated<Date>
  gone_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  created_at: CreatedAt
}

/** How "Service went quiet" watches one service, when not automatic. */
export interface ServiceWatchTable {
  org_id: string
  project_id: string
  /** The `service.name` of its logs, traces and metrics. */
  service: string
  /** off: never opens; fixed: opens after `minutes` without data. */
  mode: 'off' | 'fixed'
  minutes: ColumnType<number | null, number | null | undefined, number | null>
  updated_at: Generated<Date>
}

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low'
export type FindingState = 'open' | 'resolved' | 'reopened' | 'accepted'

/** A security problem found on a product (migration 0047); `seo_finding` (0074) has the same shape. */
export interface SecurityFindingTable {
  id: string
  org_id: string
  project_id: string
  monitor_id: string | null
  /** What found it: "hsts", "spf", "domain_expiry"... */
  check: string
  /** The domain or address it is about. */
  asset: string
  severity: FindingSeverity
  state: ColumnType<FindingState, FindingState | undefined, FindingState>
  /** What the check saw, for the text: a header's value, days left. */
  detail: Json
  accepted_reason: string | null
  accepted_by: string | null
  first_seen_at: Date
  last_seen_at: Date
  resolved_at: Date | null
  updated_at: Generated<Date>
}

/** A code host's read-only token (GitHub, GitLab, Bitbucket), for vulnerable dependencies. */
export interface CodeHostTable {
  id: string
  org_id: string
  kind: 'github' | 'gitlab' | 'bitbucket'
  name: string
  /** A self-managed GitLab's address; null for the host's public one. */
  base_url: ColumnType<string | null, string | null | undefined, string | null>
  /** The token, encrypted with OCTADASH_SECRET. */
  secret: string
  key_hint: Generated<string>
  status: ColumnType<'ok' | 'failing', 'ok' | 'failing' | undefined, 'ok' | 'failing'>
  last_error: string | null
  synced_at: Date | null
  created_by: Generated<string>
  created_at: CreatedAt
}

/** A repository a code host's token reaches, and the product a person gave it. */
export interface CodeRepoTable {
  id: string
  org_id: string
  host_id: string
  /** owner/name. */
  full_name: string
  default_branch: Generated<string>
  private: Generated<boolean>
  project_id: string | null
  ignored: Generated<boolean>
  /** Paths of the lockfiles the last read found. */
  lockfiles: ColumnType<string[], string[] | undefined, string[]>
  packages: Generated<number>
  scanned_at: Date | null
  scan_error: string | null
  created_at: CreatedAt
}

/** When a product's security checks last ran. */
export interface SecurityRunTable {
  project_id: string
  checked_at: Date
}

/** A name under an organization's domain, from certificate transparency (migration 0052). */
export interface SubdomainTable {
  id: string
  org_id: string
  /** The registered domain it is under: "example.com.br". */
  domain: string
  host: string
  /** The product it belongs to; null while found, not assigned. */
  project_id: string | null
  /** Set aside: not a product (a mail server, a provider's name). */
  ignored: ColumnType<boolean, boolean | undefined, boolean>
  /** Found on its domain's first read: not "new". */
  baseline: ColumnType<boolean, boolean | undefined, boolean>
  first_seen_at: Date
  last_seen_at: Date
}

/** When each domain's subdomains were last read. */
export interface SubdomainScanTable {
  org_id: string
  domain: string
  scanned_at: Date
}

/** A registered domain a product's monitors use, as of its last security run. */
export interface ProjectDomainTable {
  project_id: string
  org_id: string
  domain: string
}

/** A domain an organization proved is its own (migration 0054). */
export interface DomainProofTable {
  id: string
  org_id: string
  domain: string
  /** The value of the TXT record at `_octadash.<domain>`. */
  token: string
  /** How it was proved; null while pending. */
  method: 'dns' | 'owner' | null
  verified_at: Date | null
  confirmed_by: string | null
  checked_at: Date | null
  created_at: Generated<Date>
}

export interface PersonDeletionTable {
  id: string
  org_id: string
  project_id: string
  person_hash: string
  requested_by: string
  requested_at: Generated<Date>
  rows: Json
}

/** One change someone made; see migration 0052. */
export interface AuditEventTable {
  id: string
  org_id: string
  at: ColumnType<Date, Date | undefined, never>
  actor_id: string | null
  actor_name: string
  via: string
  token_id: string | null
  item: string
  action: string
  target_id: string | null
  target_name: string | null
  project_id: string | null
  detail: Json
}

/** A file delivery of a store report already read. */
export interface StoreImportTable {
  connection_id: string
  app_id: string
  instance_id: string
  report: string
  processing_date: string
  rows: number
  at: Generated<Date>
}

/** The hash of one day's rows of a store report, as last kept (Google Play rewrites each month daily). */
export interface StoreDayTable {
  connection_id: string
  app_id: string
  report: string
  day: string
  hash: string
  at: Generated<Date>
}

/** A vendor number of an App Store Connect account, and how reading its sales reports goes. */
export interface StoreSalesTable {
  connection_id: string
  vendor_number: string
  created_at: CreatedAt
  /** The last time Apple was asked. */
  read_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Why the last read failed; null when it did not. */
  error: ColumnType<string | null, string | null | undefined, string | null>
}

/** One change read from a hosting platform: state, restart, deploy, added, removed. */
export interface InfraEventTable {
  id: string
  org_id: string
  connection_id: string
  resource_id: string
  project_id: string | null
  kind: string
  /** The deploy id, for a deploy; '' otherwise. */
  key: Generated<string>
  at: Date
  data: Json
}

/** A deploy from GitHub, Vercel, the API or sentry-cli (Coolify's are in infra_event). */
export interface DeployTable {
  id: string
  org_id: string
  /** Null while its target has no product. */
  project_id: string | null
  connection_id: string | null
  /** github, vercel, api or sentry. */
  source: string
  /** The repository or project deployed; '' when the sender named the product. */
  target: Generated<string>
  /** The sender's id, unique per organization and source. */
  key: string
  environment: Generated<string>
  /** queued, running, finished, failed or cancelled. */
  status: string
  version: Generated<string>
  commit: Generated<string>
  message: Generated<string>
  ref: Generated<string>
  author: Generated<string>
  url: string | null
  started_at: Date
  finished_at: Date | null
  data: Json
  created_at: CreatedAt
  updated_at: Generated<Date>
}

/** An issue opened in GitHub, Linear or Jira from an error issue or an emergency. */
export interface ExternalIssueTable {
  id: string
  org_id: string
  project_id: string | null
  connection_id: string | null
  /** issue (an error issue) or emergency (an incident). */
  subject: string
  subject_id: string
  /** github_issues, linear or jira. */
  tracker: string
  external_id: string
  /** "#42", "ENG-7", "SHOP-3". */
  key: string
  url: string
  title: string
  /** Who opened it: the person, or "name (AI app)". */
  created_by: Generated<string>
  created_at: CreatedAt
}

/** A repository or project a deploy connection has sent, and its product. */
/** How Octadash knows a sender's DKIM selector. */
export type DkimSelectorBy = 'none' | 'provider' | 'seen' | 'person'

/** `ok`: a key is published; `missing`: no record at the selector; `weak`: a key under 1024 bits. */
export type DkimStatus = 'ok' | 'missing' | 'weak'

/** Who sends e-mail through a connected provider: a domain, a Postmark server and stream. */
export interface EmailSenderTable {
  connection_id: string
  sender: string
  org_id: string
  project_id: string | null
  name: string
  dkim_selector: string | null
  dkim_selector_by: Generated<DkimSelectorBy>
  dkim_status: DkimStatus | null
  dkim_detail: Generated<string>
  dkim_checked_at: Date | null
  seen_at: Generated<Date>
  created_at: CreatedAt
}

export interface DeployTargetTable {
  connection_id: string
  target: string
  org_id: string
  project_id: string | null
  name: string
  link: string | null
  seen_at: Generated<Date>
  created_at: CreatedAt
}

export interface ConnectionProjectTable {
  connection_id: string
  project_id: string
  org_id: string
  /** all, products or metadata. */
  mode: Generated<string>
  values: ColumnType<string[], string[] | undefined, string[]>
  created_at: CreatedAt
}

/** A product's part of a cost connection: the provider's tags it claims, and a share of the rest. */
export interface CostShareTable {
  connection_id: string
  project_id: string
  org_id: string
  tags: ColumnType<string[], string[] | undefined, string[]>
  rest: Generated<boolean>
  percent: number | null
  created_at: CreatedAt
}

/** A connection's whole division from a day on, kept at every change. */
export interface CostSplitHistoryTable {
  connection_id: string
  org_id: string
  /** "2026-11-28", in the organization's time zone. */
  valid_from: ColumnType<string, string, string>
  split: string
  shares: ColumnType<unknown, string, string>
}

/** A fixed bill: amount in minor units every month or year. */
export interface FixedCostTable {
  connection_id: string
  org_id: string
  amount: ColumnType<number, number, number>
  currency: string
  /** month or year. */
  every: Generated<string>
  starts_on: ColumnType<string, string, string>
}

/** A provider's charge for a day, tag and line item, in minor units with fractions. */
export interface CostDayTable {
  connection_id: string
  org_id: string
  day: ColumnType<string, string, string>
  tag: Generated<string>
  line_item: Generated<string>
  amount: number
  currency: string
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** Spend in an hour and tag, for "Cost runaway". */
export interface CostHourTable {
  connection_id: string
  org_id: string
  hour: Date
  tag: Generated<string>
  amount: number
  currency: string
}

/** A product's monthly budget, in the organization's currency (minor units). */
export interface CostBudgetTable {
  project_id: string
  org_id: string
  amount: ColumnType<number, number, number>
  warn: Generated<number>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** Spend typed in: a purchase, installments or a subscription (migration 0042). */
export interface ExpenseTable {
  id: string
  org_id: string
  description: string
  vendor: Generated<string>
  category: Generated<string>
  tag: Generated<string>
  amount: ColumnType<number, number, number>
  currency: string
  kind: string
  bought_on: ColumnType<Date, string, string>
  first_payment_on: ColumnType<Date, string, string>
  installments: Generated<number>
  every: Generated<string>
  ends_on: ColumnType<Date | null, string | null | undefined, string | null>
  /** Months a purchase pays for, from the day bought (migration 0043); null: the month bought. */
  covers_months: ColumnType<number | null, number | null | undefined, number | null>
  owner: string
  split: Generated<string>
  created_by: string | null
  updated_by: string | null
  created_at: Generated<Date>
  updated_at: ColumnType<Date, Date | undefined, Date>
  /** The attached receipt in the file storage (migration 0091); null: none. */
  receipt_key: ColumnType<string | null, string | null | undefined, string | null>
  receipt_name: ColumnType<string | null, string | null | undefined, string | null>
  receipt_type: ColumnType<string | null, string | null | undefined, string | null>
  receipt_bytes: ColumnType<number | null, number | null | undefined, number | null>
}

/** A credit card: when its bill closes and when it is due (migration 0092). */
export interface PaymentCardTable {
  id: string
  org_id: string
  name: string
  closing_day: number
  due_day: number
  created_at: Generated<Date>
}

export interface ExpenseShareTable {
  expense_id: string
  project_id: string
  org_id: string
  percent: number | null
}

/** The tax rate a person gave: the organization's (`project_key` empty) or a product's. */
export interface TaxRateTable {
  org_id: string
  project_key: Generated<string>
  percent: number
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** Cash the organization had on a day, as typed in, for runway (migration 0075). */
export interface CashBalanceTable {
  id: string
  org_id: string
  /** Minor units of `currency`; bigint comes back as a string. */
  amount: ColumnType<string, number, number>
  currency: string
  /** "2026-12-16"; the date type comes back as a Date unless parsed. */
  on_day: ColumnType<Date, string, string>
  created_by: ColumnType<string, string | undefined, string>
  created_at: CreatedAt
}

/** One provider account's terms for one item of the costs apps report. */
export interface UsagePriceTable {
  id: string
  org_id: string
  provider: string
  item: Generated<string>
  account: Generated<string>
  products: ColumnType<string[], string[] | undefined, string[]>
  created_by: string | null
  created_at: Generated<Date>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A usage price's terms from `valid_from` on. Numbers are `numeric`, read as text. */
export interface UsagePriceVersionTable {
  price_id: string
  org_id: string
  valid_from: ColumnType<string, string, string>
  unit_price: ColumnType<string | null, number | null, number | null>
  currency: string
  free_quantity: ColumnType<string | null, number | null, number | null>
  free_amount: ColumnType<string | null, number | null, number | null>
  reset_day: ColumnType<number, number | undefined, number>
  warn: ColumnType<number, number | undefined, number>
  created_at: Generated<Date>
}

export interface FxRateTable {
  day: ColumnType<string, string, string>
  currency: string
  per_usd: number
}

/** A private TV link; only the token's hash is stored. */
/** A read-only token of an organization (MCP server, API). Only its hash is kept. */
export interface ApiTokenTable {
  id: string
  org_id: string
  name: string
  token_hash: string
  /** The first characters, to tell tokens apart: "oct_a1b2". */
  prefix: string
  created_by: string | null
  created_at: CreatedAt
  last_used_at: Date | null
  revoked_at: Date | null
  /** What it may touch, resource by resource (see token-scopes.ts). */
  scopes: Json
  /** Set for an AI app connected with OAuth: the app (oauth_client.id). */
  client_id: ColumnType<string | null, string | null | undefined, string | null>
  /** When the access token stops working; null for a manual token. */
  expires_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  refresh_hash: ColumnType<string | null, string | null | undefined, string | null>
  refresh_expires_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

export interface OauthClientTable {
  /** Random for a registered app; the metadata URL for one read from its address. */
  id: string
  name: string
  redirect_uris: string[]
  auth_method: 'none' | 'client_secret_basic' | 'client_secret_post'
  secret_hash: string | null
  from_metadata: ColumnType<boolean, boolean | undefined, boolean>
  created_at: CreatedAt
  fetched_at: Date | null
}

export interface OauthCodeTable {
  code_hash: string
  client_id: string
  org_id: string
  user_id: string
  redirect_uri: string
  /** PKCE, S256 only. */
  code_challenge: string
  scopes: Json
  expires_at: Date
  used_at: Date | null
}

export interface TvLinkTable {
  id: string
  org_id: string
  token_hash: string
  settings: Json
  created_by: string | null
  created_at: CreatedAt
  last_opened_at: Date | null
  stopped_at: Date | null
}

/** An old address of a product, kept after a rename so links keep working. */
export interface ProjectSlugAliasTable {
  org_id: string
  slug: string
  project_id: string
  created_at: CreatedAt
}

export interface ProjectTable {
  id: string
  org_id: string
  ingest_id: ColumnType<string, never, never>
  name: string
  slug: string
  /** Legacy address from the diagnosis era. Read once by the uptime step, then dropped. */
  url: ColumnType<string | null, never, never>
  /**
   * The product's own address for the browser script (`https://e.pagebird.com`
   * or `https://pagebird.com/m`), checked before saving. Null: the ingest's.
   */
  browser_address: ColumnType<string | null, string | null | undefined, string | null>
  /** The event that counts as a sign-up in this product. Null: the known names (SIGNUP_EVENTS). */
  signup_event: ColumnType<string | null, string | null | undefined, string | null>
  /** Keeps person profiles: what the app sets about each person, and their timeline. Off by default. */
  person_profiles: ColumnType<boolean, boolean | undefined, boolean>
  /** The browser script captures clicks: most clicked, rage and dead clicks. Off by default. */
  click_capture: ColumnType<boolean, boolean | undefined, boolean>
  /** The event that means someone got value from the product. Null: none chosen. */
  activation_event: ColumnType<string | null, string | null | undefined, string | null>
  /** The event sent when a login fails; null until someone picks it. */
  login_failed_event: ColumnType<string | null, string | null | undefined, string | null>
  /** Days without any event after which a person counts as inactive (1 to 90). */
  inactive_days: ColumnType<number, number | undefined, number>
  /** The product's North Star: one event, counted per week (null: none chosen). */
  north_star_event: ColumnType<string | null, string | null | undefined, string | null>
  /** People who did it, or how many times. */
  north_star_measure: ColumnType<
    'people' | 'count',
    'people' | 'count' | undefined,
    'people' | 'count'
  >
  /** Availability promised for the whole product, in percent (99.9); null: none. */
  slo_target: ColumnType<number | null, number | null | undefined, number | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface OrganizationSettingsTable {
  org_id: string
  /** ISO 4217, upper case: "BRL", "USD". */
  currency: ColumnType<string, string | undefined, string>
  /** IANA: "America/Sao_Paulo". */
  time_zone: ColumnType<string, string | undefined, string>
  /** When someone hid the "Get started" list. */
  get_started_hidden_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** The daily summary: on or off, the local hour it goes out, and where (null: every enabled channel). */
  summary_enabled: ColumnType<boolean, boolean | undefined, boolean>
  summary_hour: ColumnType<number, number | undefined, number>
  summary_channel_ids: ColumnType<string[] | null, string[] | null | undefined, string[] | null>
  /** Items a month the ingest takes for the organization; null: no quota. */
  monthly_item_quota: ColumnType<string | null, number | null | undefined, number | null>
  /** Everyone must sign in with two steps (an authenticator code or a passkey). */
  require_two_factor: ColumnType<boolean, boolean | undefined, boolean>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface SourceTable {
  id: string
  org_id: string
  project_id: string
  /** "Site", "API", "Worker". */
  name: string
  /** "nextjs", "dotnet", "node"... picks the install instructions. */
  platform: string
  /** The areas this source feeds; shown on each area's setup. */
  areas: ColumnType<string[], string[] | undefined, string[]>
  visitor_mode: ColumnType<VisitorMode, VisitorMode | undefined, VisitorMode>
  /** Items a second, on average; null: the install's default; 0: no limit. */
  rate_limit: ColumnType<number | null, number | null | undefined, number | null>
  /** Sampling and drop rules (IngestRules); `{}` keeps everything. */
  ingest_rules: ColumnType<IngestRules, string | undefined, string>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/**
 * How Traffic tells visitors apart. `daily`: a hash of the day, with nothing
 * in the browser. `persistent`: a random id the browser script keeps, so
 * returning visitors count once.
 */
export type VisitorMode = 'daily' | 'persistent'

export interface SourceKeyTable {
  id: string
  org_id: string
  project_id: string
  /** Null for a product key from before sources. */
  source_id: ColumnType<string | null, string | null | undefined, string | null>
  public_key: string
  label: Generated<string>
  created_at: CreatedAt
  revoked_at: Date | null
}

export type ProjectAreaState = 'set_up' | 'dismissed'

export interface ProjectAreaTable {
  org_id: string
  project_id: string
  area: string
  state: ProjectAreaState
  updated_at: ColumnType<Date, Date | undefined, Date>
  /** Events not stored because the area is dismissed. */
  discarded_events: ColumnType<string, never, string | number>
  discarded_at: ColumnType<Date | null, never, Date | null>
  /** Days the area keeps its data in this product; null is the area's default. */
  retention_days: ColumnType<number | null, number | null | undefined, number | null>
}

/** status: a provider's public status page (Statuspage JSON), down while it reports an outage. */
export type MonitorKind =
  'site' | 'health' | 'heartbeat' | 'tcp' | 'udp' | 'status' | 'dns' | 'ping'
export type MonitorStatus = 'unknown' | 'up' | 'down'

export interface MonitorTable {
  id: string
  org_id: string
  project_id: string
  name: string
  kind: MonitorKind
  url: string | null
  interval_seconds: Generated<number>
  grace_seconds: Generated<number>
  heartbeat_token: string | null
  /** Heartbeats: five-field cron in the organization's time zone; null means every interval. */
  schedule: ColumnType<string | null, string | null | undefined, string | null>
  timeout_seconds: Generated<number>
  /** TCP: sent once connected; UDP: the datagram sent. Null sends nothing (an empty datagram). */
  payload: ColumnType<string | null, string | null | undefined, string | null>
  /** Text the answer must contain, or with `keyword_absent` must not. */
  keyword: ColumnType<string | null, string | null | undefined, string | null>
  keyword_absent: Generated<boolean>
  /** Status monitors: the parts of the page the product uses ("Group › Name"); empty for all. */
  status_parts: ColumnType<string[], string[] | undefined, string[]>
  paused: Generated<boolean>
  status: Generated<MonitorStatus>
  status_since: Date | null
  /** The source of the product this monitor checks ("Docs"); null when not linked. */
  source_id: ColumnType<string | null, string | null | undefined, string | null>
  /** When someone closed the "same server as Octadash" notice for this monitor. */
  same_server_dismissed_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Availability promised, in percent (99.9); null: none, the product's counts. */
  slo_target: ColumnType<number | null, number | null | undefined, number | null>
  /** What to do when it goes down, shown on its emergency; null: the rule's. */
  runbook: ColumnType<string | null, string | null | undefined, string | null>
  /** Sites and /health: an answer slower than this counts as slow; null: no line. */
  slow_ms: ColumnType<number | null, number | null | undefined, number | null>
  /** DNS monitors: the last answer seen twice in a row, sorted. */
  dns_answer: ColumnType<string[] | null, string[] | null | undefined, string[] | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** A stretch a monitor was down; `ended_at` null while it still is. */
export interface MonitorOutageTable {
  id: Generated<string>
  org_id: string
  project_id: string
  monitor_id: string
  started_at: Date
  ended_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

export type AlertLevel = 'emergency' | 'signal'
type Json = ColumnType<
  Record<string, unknown>,
  Record<string, unknown> | string | undefined,
  Record<string, unknown> | string
>

export interface ChannelTable {
  id: string
  org_id: string
  integration: string
  name: string
  locale: Generated<string>
  /** Settings without secrets. */
  config: Json
  /** Each secret key encrypted with OCTADASH_SECRET. */
  secrets: Json
  enabled: Generated<boolean>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
  /** Someone's own channel; null for the team's. See migration 0053. */
  user_id: Generated<string | null>
}

/** What one person hears about, and where; see migration 0053. */
export interface PersonNotificationTable {
  org_id: string
  user_id: string
  project_ids: string[] | null
  routes: Json
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface AlertRuleTable {
  id: string
  org_id: string
  project_id: string | null
  kind: string
  level: AlertLevel | 'off'
  params: Json
  /** Null sends to every enabled channel of the organization. */
  channel_ids: string[] | null
  /** What to do when an emergency of this kind opens; null: none (or the organization's). */
  runbook: ColumnType<string | null, string | null | undefined, string | null>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface IncidentTable {
  id: string
  org_id: string
  project_id: string
  monitor_id: string | null
  parent_id: string | null
  kind: string
  level: AlertLevel
  dedupe_key: string
  data: Json
  channel_ids: string[] | null
  started_at: Date
  notify_after: Date
  resolved_at: Date | null
  acknowledged_at: Date | null
  /** The user who took the incident. */
  acknowledged_by: string | null
  notified_open_at: Date | null
  notified_resolve_at: Date | null
  /** The escalation policy running on it, set when its opening is told. */
  escalation_policy_id: ColumnType<string | null, string | null | undefined, string | null>
  /** The step due next (0 is the first). */
  escalation_step: ColumnType<number | null, number | null | undefined, number | null>
  /** How many times the whole policy ran again. */
  escalation_round: ColumnType<number, number | undefined, number>
  /** When the next step runs; null once someone took it or the policy ran out. */
  escalate_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

/**
 * `opened`: a person opened it by hand. `paged`: an escalation step told
 * people and channels (body: JSON of who). `escalated`: the policy ran out
 * with nobody on it.
 */
export type IncidentEventKind =
  'took' | 'note' | 'closed' | 'opened' | 'paged' | 'escalated' | 'action'

export interface IncidentEventTable {
  id: string
  org_id: string
  incident_id: string
  user_id: string | null
  kind: IncidentEventKind
  body: string | null
  /** Members a note mentions. */
  mentions: ColumnType<string[] | null, string[] | null | undefined, string[] | null>
  at: ColumnType<Date, Date | undefined, never>
}

export interface IssueCommentTable {
  id: string
  org_id: string
  project_id: string
  issue_id: string
  author_id: string | null
  body: string
  mentions: ColumnType<string[], string[] | undefined, string[]>
  created_at: ColumnType<Date, Date | undefined, never>
  deleted_at: Date | null
}

export interface NotificationTable {
  id: string
  org_id: string
  channel_id: string | null
  /** Empty for a daily summary. */
  incident_ids: string[]
  event: 'open' | 'resolve' | 'summary' | 'mention' | 'page'
  /** Who it was for, when it reached one person. */
  user_id: Generated<string | null>
  ok: boolean
  error: string | null
  sent_at: CreatedAt
  /** The chat's own id for a message with buttons, to edit it later. */
  chat_ref: Generated<string | null>
  /** The message as it was sent, to draw it again with a new line. */
  chat_message: ColumnType<unknown, string | null | undefined, string | null>
  /** What the message shows now (see chatStateOf). */
  chat_state: Generated<string | null>
  chat_over: Generated<boolean>
}

/** A chat person linked to a member, for the buttons in chat messages. */
export interface ChatLinkTable {
  id: string
  org_id: string
  integration: string
  external_id: string
  external_name: string
  user_id: string
  created_at: CreatedAt
}

export interface DailySummaryTable {
  org_id: string
  /** The organization's local day the summary was for ("2026-11-28"). */
  day: ColumnType<Date, string, never>
  sent_at: CreatedAt
}

export interface AuthUserTable {
  id: string
  name: string
  email: string
}

export interface AuthOrganizationTable {
  id: string
  name: string
  slug: string
}

export interface AuthMemberTable {
  id: string
  organizationId: string
  userId: string
  role: string
}

export interface AuthInvitationTable {
  id: string
  organizationId: string
  email: string
  role: string | null
  status: string
  expiresAt: Date
  inviterId: string
  createdAt: Date
}

/** The Overview cards one person chose, in order. */
export interface SavedChartTable {
  id: string
  org_id: string
  project_id: string
  name: string
  source: 'event' | 'metric'
  subject: string
  measure: string
  property: string | null
  filters: ColumnType<unknown, string | undefined, string>
  by: string | null
  display: 'line' | 'bar' | 'number'
  period: string
  on_overview: ColumnType<boolean, boolean | undefined, boolean>
  on_tv: ColumnType<boolean, boolean | undefined, boolean>
  position: ColumnType<number, number | undefined, number>
  created_by: ColumnType<string, string | undefined, string>
  created_at: ColumnType<Date, Date | undefined, never>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface OverviewCardsTable {
  org_id: string
  user_id: string
  cards: string[]
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface MemberSeenTable {
  org_id: string
  user_id: string
  seen_at: Date
}

export interface InvitationEmailTable {
  invitation_id: string
  org_id: string
  /** The email channel it went through. */
  channel_id: string | null
  sent_at: Date | null
  /** Why it did not go out, as the provider said. */
  error: string | null
}

export interface OncallScheduleTable {
  id: string
  org_id: string
  name: string
  time_zone: string
  /** User ids, in the order they take turns. */
  members: ColumnType<string[], string[] | undefined, string[]>
  shift_days: ColumnType<number, number | undefined, number>
  /** The first turn's local day ("2026-12-16"). */
  starts_on: ColumnType<string, string, string>
  /** Local time of each handover ("09:00"). */
  handoff_time: ColumnType<string, string | undefined, string>
  /** The schedule's own rotation covers only these hours; null: always. */
  hours: ColumnType<unknown, string | null | undefined, string | null>
  /** More rotations over this one, in order: a later one wins where it covers. */
  layers: ColumnType<unknown, string | undefined, string>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface OncallOverrideTable {
  id: string
  org_id: string
  schedule_id: string
  user_id: string
  starts_at: Date
  ends_at: Date
  note: string | null
  created_by: string | null
  created_at: CreatedAt
}

export interface EscalationPolicyTable {
  id: string
  org_id: string
  name: string
  project_ids: ColumnType<string[], string[] | undefined, string[]>
  group_ids: ColumnType<string[], string[] | undefined, string[]>
  steps: Json
  repeat: ColumnType<number, number | undefined, number>
  enabled: ColumnType<boolean, boolean | undefined, boolean>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface CalendarFeedTable {
  id: string
  org_id: string
  user_id: string
  token_hash: string
  created_at: CreatedAt
  last_used_at: Date | null
}

/** The organization's own AI provider, for explaining emergencies. */
export interface AiSettingTable {
  org_id: string
  provider: 'openai' | 'anthropic' | 'openrouter'
  model: string
  /** Encrypted with OCTADASH_SECRET; never shown again. */
  api_key: string
  enabled: ColumnType<boolean, boolean | undefined, boolean>
  updated_by: string | null
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** One "Explain" asked on an emergency. */
export interface IncidentExplanationTable {
  id: string
  org_id: string
  incident_id: string
  status: ColumnType<'running' | 'done' | 'failed', 'running' | undefined, 'done' | 'failed'>
  provider: string
  model: string
  answer: Json | null
  error: string | null
  input_tokens: ColumnType<number, number | undefined, number>
  output_tokens: ColumnType<number, number | undefined, number>
  /** Millionths of a US dollar. Postgres bigint arrives as a string. */
  cost_micros: ColumnType<string, number | undefined, number>
  requested_by: string | null
  created_at: CreatedAt
  finished_at: Date | null
  /** `postmortem`: a draft the AI wrote for the incident's post-mortem. */
  purpose: ColumnType<'explain' | 'postmortem', 'explain' | 'postmortem' | undefined, never>
}

export type PostmortemStatus = 'draft' | 'review' | 'done'

/** The review people write after an incident; its timeline is the incident's own. */
export interface PostmortemTable {
  incident_id: string
  org_id: string
  status: ColumnType<PostmortemStatus, PostmortemStatus | undefined, PostmortemStatus>
  summary: ColumnType<string, string | undefined, string>
  impact: ColumnType<string, string | undefined, string>
  cause: ColumnType<string, string | undefined, string>
  resolution: ColumnType<string, string | undefined, string>
  /** `[{ text, done }]`: what to do so it does not happen again. */
  actions: ColumnType<unknown, string | undefined, string>
  created_by: string | null
  updated_by: string | null
  reviewed_by: ColumnType<string | null, string | null | undefined, string | null>
  reviewed_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export type BackupRunKind = 'backup' | 'verify'

/** One `octadash backup` or `octadash verify`: ok is null while it runs. */
export interface BackupRunTable {
  id: string
  kind: BackupRunKind
  backup_id: string | null
  started_at: Date
  finished_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  ok: ColumnType<boolean | null, boolean | null | undefined, boolean | null>
  /** Sizes and counts of a backup; what a check read back. */
  detail: ColumnType<unknown, string | undefined, string>
  error: ColumnType<string | null, string | null | undefined, string | null>
  version: ColumnType<string, string | undefined, string>
}

export interface ProductGroupTable {
  id: string
  org_id: string
  name: string
  slug: string
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface ProductGroupMemberTable {
  group_id: string
  project_id: string
}

/** Another place that checks every monitor of the install (a probe). */
/** Continuous export: where rows go as they arrive (migration 0062). */
export interface ExportDestinationTable {
  id: string
  org_id: string
  name: string
  type: 'webhook' | 's3'
  /** EXPORT_KINDS names. */
  kinds: string[]
  /** Null: every product, those added later too. */
  project_ids: string[] | null
  format: Generated<'ndjson' | 'csv'>
  every_minutes: number
  /** What is not secret: the webhook address, or the bucket's endpoint, name, region, folder and key id. */
  config: Json
  /** Each secret encrypted with OCTADASH_SECRET. */
  secrets: Json
  enabled: Generated<boolean>
  /** Per kind, the `inserted_at` of the last row sent, as ClickHouse writes it. */
  positions: Json
  last_run_at: Date | null
  last_sent_at: Date | null
  last_error: string | null
  failing_since: Date | null
  rows_sent: ColumnType<string, string | number | undefined, string | number>
  /** Per kind, the `inserted_at` from which it is sent (migration 0090). */
  kind_starts: Json
  /** Sending the past from a date, while it lasts; null when none (migration 0090). */
  backfill: Json | null
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface UptimeLocationTable {
  id: string
  name: string
  token_hash: string
  /** The first characters of the token, to tell probes apart: "opb_a1b2". */
  prefix: string
  created_by: string | null
  created_at: CreatedAt
}

/** The products and groups a member or viewer is limited to. No row: every product. */
export interface MemberAccessTable {
  org_id: string
  user_id: string
  project_ids: ColumnType<string[], string[] | undefined, string[]>
  group_ids: ColumnType<string[], string[] | undefined, string[]>
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** The same limit, chosen on an invitation, until the person joins. */
export interface InvitationAccessTable {
  invitation_id: string
  org_id: string
  project_ids: ColumnType<string[], string[] | undefined, string[]>
  group_ids: ColumnType<string[], string[] | undefined, string[]>
}

/** A public status page of one product or one group (see migration 0052). */
export interface StatusPageTable {
  id: string
  org_id: string
  project_id: string | null
  group_id: string | null
  /** The public path: `/status/<slug>`. Unique in the install. */
  slug: string
  title: string
  intro: ColumnType<string | null, string | null | undefined, string | null>
  locale: ColumnType<StatusPageLocale, StatusPageLocale | undefined, StatusPageLocale>
  /** The owner's own domain (`status.example.com`); null: only the path. */
  domain: ColumnType<string | null, string | null | undefined, string | null>
  published: ColumnType<boolean, boolean | undefined, boolean>
  /** The email channel that writes to subscribers; null: no subscriptions. */
  email_channel_id: ColumnType<string | null, string | null | undefined, string | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

/** One address subscribed to a status page. */
export interface StatusSubscriberTable {
  id: string
  page_id: string
  email: string
  /** The systems (monitors) it follows; null: every system of the page. */
  monitor_ids: ColumnType<string[] | null, string[] | null | undefined, string[] | null>
  /** The address's own link to confirm or leave. */
  token: string
  confirmed_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  created_at: CreatedAt
}

/** Something subscribers hear about: an incident update or a new maintenance window. */
export interface StatusNotificationTable {
  id: string
  org_id: string
  incident_update_id: ColumnType<string | null, string | null | undefined, string | null>
  maintenance_window_id: ColumnType<string | null, string | null | undefined, string | null>
  created_at: CreatedAt
  /** When its deliveries were made. */
  expanded_at: ColumnType<Date | null, Date | null | undefined, Date | null>
}

export interface StatusDeliveryTable {
  notification_id: string
  subscriber_id: string
  page_id: string
  sent_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  attempts: ColumnType<number, number | undefined, number>
  error: ColumnType<string | null, string | null | undefined, string | null>
}

export type StatusPageLocale = 'en' | 'pt-BR'

/** A monitor a status page shows, under the name and section the owner chose. */
export interface StatusPageComponentTable {
  page_id: string
  monitor_id: string
  name: string
  section: ColumnType<string, string | undefined, string>
  position: ColumnType<number, number | undefined, number>
}

export type StatusImpact = 'minor' | 'major' | 'critical'
export type StatusState = 'investigating' | 'identified' | 'monitoring' | 'resolved'

/** A problem a person wrote about on a status page. */
export interface StatusIncidentTable {
  id: string
  org_id: string
  page_id: string
  title: string
  impact: StatusImpact
  /** The state of the latest update. */
  state: StatusState
  /** The emergency it was written from, if any. */
  emergency_id: string | null
  created_by: string | null
  started_at: Date
  resolved_at: Date | null
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export interface StatusIncidentMonitorTable {
  status_incident_id: string
  monitor_id: string
}

export interface StatusIncidentUpdateTable {
  id: string
  status_incident_id: string
  state: StatusState
  body: string
  user_id: string | null
  at: ColumnType<Date, Date | undefined, never>
}

/** A planned time when no emergency opens for what it covers. */
export interface MaintenanceWindowTable {
  id: string
  org_id: string
  title: string
  /** Shown on the status pages that show a covered monitor. */
  body: ColumnType<string | null, string | null | undefined, string | null>
  starts_at: Date
  ends_at: Date
  created_by: string | null
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
  /** When the worker opened the emergencies of monitors still down at the end. */
  ended_checked_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  /** Repeats every day or week from this occurrence, in `time_zone`; null: once. */
  repeat: ColumnType<
    MaintenanceRepeat | null,
    MaintenanceRepeat | null | undefined,
    MaintenanceRepeat | null
  >
  /** No occurrence starts after this. */
  repeat_until: ColumnType<Date | null, Date | null | undefined, Date | null>
  time_zone: ColumnType<string | null, string | null | undefined, string | null>
  /** A past occurrence of a repeating window points to it. */
  series_id: ColumnType<string | null, string | null | undefined, string | null>
}

export type MaintenanceRepeat = 'daily' | 'weekly'

/** What a window covers: one monitor, or a whole product when `monitor_id` is null. */
export interface MaintenanceTargetTable {
  window_id: string
  project_id: string
  monitor_id: string | null
}

/** A product that uses the provider a `status` monitor of another product watches. */
export interface MonitorUserTable {
  monitor_id: string
  project_id: string
  org_id: string
}

export type ActionMethod = 'POST' | 'PUT' | 'GET'

/** A request the owner set up, run on an emergency only when a person asks. */
export interface EmergencyActionTable {
  id: string
  org_id: string
  project_id: string
  name: string
  /** When to use it, shown beside the button. */
  note: Generated<string>
  method: Generated<ActionMethod>
  url: string
  header_name: ColumnType<string | null, string | null | undefined, string | null>
  /** Encrypted with OCTADASH_SECRET; never sent back to a screen. */
  header_value: ColumnType<string | null, string | null | undefined, string | null>
  body: ColumnType<string | null, string | null | undefined, string | null>
  created_by: ColumnType<string | null, string | null | undefined, string | null>
  created_at: CreatedAt
  updated_at: ColumnType<Date, Date | undefined, Date>
}

export type ActionRunVia = 'panel' | 'mcp' | 'api'

/** One run of an action on an emergency; `ok` is null while it runs. */
export interface ActionRunTable {
  id: string
  org_id: string
  action_id: ColumnType<string | null, string | null | undefined, string | null>
  action_name: string
  incident_id: string
  user_id: ColumnType<string | null, string | null | undefined, string | null>
  via: Generated<ActionRunVia>
  started_at: ColumnType<Date, Date | undefined, never>
  finished_at: ColumnType<Date | null, Date | null | undefined, Date | null>
  status: ColumnType<number | null, number | null | undefined, number | null>
  ok: ColumnType<boolean | null, boolean | null | undefined, boolean | null>
  detail: ColumnType<string | null, string | null | undefined, string | null>
}
