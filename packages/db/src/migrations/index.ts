import type { Migration } from 'kysely/migration'
import * as m0001 from './0001_instance'
import * as m0002 from './0002_projects'
import * as m0003 from './0003_diagnosis'
import * as m0004 from './0004_drop_diagnosis'
import * as m0005 from './0005_project_area'
import * as m0006 from './0006_monitors'
import * as m0007 from './0007_alerts'
import * as m0008 from './0008_groups'
import * as m0009 from './0009_watcher'
import * as m0010 from './0010_sources'
import * as m0011 from './0011_source_visitors'
import * as m0012 from './0012_organization_settings'
import * as m0013 from './0013_get_started'
import * as m0014 from './0014_members'
import * as m0015 from './0015_monitor_schedule'
import * as m0016 from './0016_incident_events'
import * as m0017 from './0017_product_settings'
import * as m0018 from './0018_tv_links'
import * as m0019 from './0019_error_issues'
import * as m0020 from './0020_error_issue_last_seen'
import * as m0021 from './0021_product_usage'
import * as m0022 from './0022_logs'
import * as m0023 from './0023_money'
import * as m0024 from './0024_costs'
import * as m0025 from './0025_cost_split_history'
import * as m0026 from './0026_monitor_source'
import * as m0027 from './0027_source_script_areas'
import * as m0028 from './0028_api_token'
import * as m0029 from './0029_api_token_scopes'
import * as m0030 from './0030_daily_summary'
import * as m0031 from './0031_oauth'
import * as m0032 from './0032_project_browser_address'
import * as m0033 from './0033_openrouter_reimport'
import * as m0034 from './0034_project_signup_event'
import * as m0035 from './0035_openai_keys_reimport'
import * as m0036 from './0036_event_alert'
import * as m0037 from './0037_metric_alert'
import * as m0038 from './0038_source_maps'
import * as m0039 from './0039_monitor_ports'
import * as m0040 from './0040_usage_prices'
import * as m0041 from './0041_infra'
import * as m0042 from './0042_expenses'
import * as m0043 from './0043_expense_covers'
import * as m0044 from './0044_store_apps'
import * as m0045 from './0045_service_watch'
import * as m0046 from './0046_store_days'
import * as m0047 from './0047_security_findings'
import * as m0048 from './0048_person_deletions'
import * as m0049 from './0049_overview_cards'
import * as m0050 from './0050_uptime_locations'
import * as m0051 from './0051_ingest_limits'
import * as m0052 from './0052_subdomains'
import * as m0053 from './0053_status_pages'
import * as m0054 from './0054_domain_proofs'
import * as m0055 from './0055_member_access'
import * as m0056 from './0056_audit_events'
import * as m0057 from './0057_oncall'
import * as m0058 from './0058_deploys'
import * as m0059 from './0059_require_two_factor'
import * as m0060 from './0060_person_notifications'
import * as m0061 from './0061_comments'
import * as m0062 from './0062_export_destinations'
import * as m0063 from './0063_chat_links'
import * as m0064 from './0064_person_profiles'
import * as m0065 from './0065_activation'
import * as m0066 from './0066_segments'
import * as m0067 from './0067_status_subscribers'
import * as m0068 from './0068_monitor_outages'
import * as m0069 from './0069_external_issues'
import * as m0070 from './0070_ai_explain'
import * as m0071 from './0071_provider_status'
import * as m0072 from './0072_postmortems'
import * as m0073 from './0073_backup_runs'
import * as m0074 from './0074_saved_charts'
import * as m0075 from './0075_usage_extras'
import * as m0076 from './0076_login_failures'
import * as m0077 from './0077_code_repos'
import * as m0078 from './0078_seo'
import * as m0079 from './0079_monitor_status_parts'
import * as m0080 from './0080_traffic_goals'
import * as m0081 from './0081_traffic_imports'
import * as m0082 from './0082_provider_users'
import * as m0083 from './0083_emergency_actions'
import * as m0084 from './0084_email'
import * as m0085 from './0085_code_host_kinds'
import * as m0086 from './0086_click_capture'
import * as m0087 from './0087_surveys'
import * as m0088 from './0088_expense_receipts'
import * as m0089 from './0089_payment_cards'
import * as m0090 from './0090_export_backfill'
import * as m0091 from './0091_chat_message_state'
import * as m0092 from './0092_backup_schedule'
import * as m0093 from './0093_survey_targeting'
import * as m0094 from './0094_backup_target'
import * as m0095 from './0095_runbooks'
import * as m0096 from './0096_monitor_slow'
import * as m0097 from './0097_monitor_dns_ping'
import * as m0098 from './0098_cash_balances'
import * as m0099 from './0099_traffic_import_tools'
import * as m0100 from './0100_oncall_layers'
import * as m0101 from './0101_store_sales'

/**
 * Migrations are imported statically (not read from disk) so they survive
 * bundling into a single file. Add new ones at the end; never edit a released one.
 */
export const migrations: Record<string, Migration> = {
  '0001_instance': m0001,
  '0002_projects': m0002,
  '0003_diagnosis': m0003,
  '0004_drop_diagnosis': m0004,
  '0005_project_area': m0005,
  '0006_monitors': m0006,
  '0007_alerts': m0007,
  '0008_groups': m0008,
  '0009_watcher': m0009,
  '0010_sources': m0010,
  '0011_source_visitors': m0011,
  '0012_organization_settings': m0012,
  '0013_get_started': m0013,
  '0014_members': m0014,
  '0015_monitor_schedule': m0015,
  '0016_incident_events': m0016,
  '0017_product_settings': m0017,
  '0018_tv_links': m0018,
  '0019_error_issues': m0019,
  '0020_error_issue_last_seen': m0020,
  '0021_product_usage': m0021,
  '0022_logs': m0022,
  '0023_money': m0023,
  '0024_costs': m0024,
  '0025_cost_split_history': m0025,
  '0026_monitor_source': m0026,
  '0027_source_script_areas': m0027,
  '0028_api_token': m0028,
  '0029_api_token_scopes': m0029,
  '0030_daily_summary': m0030,
  '0031_oauth': m0031,
  '0032_project_browser_address': m0032,
  '0033_openrouter_reimport': m0033,
  '0034_project_signup_event': m0034,
  '0035_openai_keys_reimport': m0035,
  '0036_event_alert': m0036,
  '0037_metric_alert': m0037,
  '0038_source_maps': m0038,
  '0039_monitor_ports': m0039,
  '0040_usage_prices': m0040,
  '0041_infra': m0041,
  '0042_expenses': m0042,
  '0043_expense_covers': m0043,
  '0044_store_apps': m0044,
  '0045_service_watch': m0045,
  '0046_store_days': m0046,
  '0047_security_findings': m0047,
  '0048_person_deletions': m0048,
  '0049_overview_cards': m0049,
  '0050_uptime_locations': m0050,
  '0051_ingest_limits': m0051,
  '0052_subdomains': m0052,
  '0053_status_pages': m0053,
  '0054_domain_proofs': m0054,
  '0055_member_access': m0055,
  '0056_audit_events': m0056,
  '0057_oncall': m0057,
  '0058_deploys': m0058,
  '0059_require_two_factor': m0059,
  '0060_person_notifications': m0060,
  '0061_comments': m0061,
  '0062_export_destinations': m0062,
  '0063_chat_links': m0063,
  '0064_person_profiles': m0064,
  '0065_activation': m0065,
  '0066_segments': m0066,
  '0067_status_subscribers': m0067,
  '0068_monitor_outages': m0068,
  '0069_external_issues': m0069,
  '0070_ai_explain': m0070,
  '0071_provider_status': m0071,
  '0072_postmortems': m0072,
  '0073_backup_runs': m0073,
  '0074_saved_charts': m0074,
  '0075_usage_extras': m0075,
  '0076_login_failures': m0076,
  '0077_code_repos': m0077,
  '0078_seo': m0078,
  '0079_monitor_status_parts': m0079,
  '0080_traffic_goals': m0080,
  '0081_traffic_imports': m0081,
  '0082_provider_users': m0082,
  '0083_emergency_actions': m0083,
  '0084_email': m0084,
  '0085_code_host_kinds': m0085,
  '0086_click_capture': m0086,
  '0087_surveys': m0087,
  '0088_expense_receipts': m0088,
  '0089_payment_cards': m0089,
  '0090_export_backfill': m0090,
  '0091_chat_message_state': m0091,
  '0092_backup_schedule': m0092,
  '0093_survey_targeting': m0093,
  '0094_backup_target': m0094,
  '0095_runbooks': m0095,
  '0096_monitor_slow': m0096,
  '0097_monitor_dns_ping': m0097,
  '0098_cash_balances': m0098,
  '0099_traffic_import_tools': m0099,
  '0100_oncall_layers': m0100,
  '0101_store_sales': m0101,
}
