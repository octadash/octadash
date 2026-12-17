import type { ClickHouseMigration } from '../migrate'
import { migration as m0001 } from './0001_events'
import { migration as m0002 } from './0002_uptime_checks'
import { migration as m0003 } from './0003_events_source'
import { migration as m0004 } from './0004_events_context'
import { migration as m0005 } from './0005_errors'
import { migration as m0006 } from './0006_logs'
import { migration as m0007 } from './0007_errors_trace'
import { migration as m0008 } from './0008_money'
import { migration as m0009 } from './0009_received'
import { migration as m0010 } from './0010_spans'
import { migration as m0011 } from './0011_metrics'
import { migration as m0012 } from './0012_errors_event'
import { migration as m0013 } from './0013_uptime_facts'
import { migration as m0014 } from './0014_errors_retention'
import { migration as m0015 } from './0015_events_retention'
import { migration as m0016 } from './0016_ai_calls'
import { migration as m0017 } from './0017_usage_costs'
import { migration as m0018 } from './0018_usage_costs_priced'
import { migration as m0019 } from './0019_money_events'
import { migration as m0020 } from './0020_store_rows'
import { migration as m0021 } from './0021_ai_calls_generation'
import { migration as m0022 } from './0022_subscription_versions'
import { migration as m0023 } from './0023_uptime_location'
import { migration as m0024 } from './0024_inserted_at'
import { migration as m0025 } from './0025_person_updates'
import { migration as m0026 } from './0026_heartbeat_runs'
import { migration as m0027 } from './0027_disputes_and_trials'
import { migration as m0028 } from './0028_ai_calls_detail'
import { migration as m0029 } from './0029_email_events'
import { migration as m0030 } from './0030_imported_traffic'
import { migration as m0031 } from './0031_payment_tax'
import { migration as m0032 } from './0032_ai_prompts_and_ratings'
import { migration as m0033 } from './0033_uptime_stages'
import { migration as m0034 } from './0034_money_breakdown'

/**
 * ClickHouse migrations, applied in this order. Imported statically so they
 * survive bundling. Add new ones at the end; never edit a released one. Each
 * statement must be safe to run twice (IF NOT EXISTS), because ClickHouse has
 * no transactions: a crash halfway reruns the whole migration.
 */
export const clickhouseMigrations: ClickHouseMigration[] = [
  m0001,
  m0002,
  m0003,
  m0004,
  m0005,
  m0006,
  m0007,
  m0008,
  m0009,
  m0010,
  m0011,
  m0012,
  m0013,
  m0014,
  m0015,
  m0016,
  m0017,
  m0018,
  m0019,
  m0020,
  m0021,
  m0022,
  m0023,
  m0024,
  m0025,
  m0026,
  m0027,
  m0028,
  m0029,
  m0030,
  m0031,
  m0032,
  m0033,
  m0034,
]
