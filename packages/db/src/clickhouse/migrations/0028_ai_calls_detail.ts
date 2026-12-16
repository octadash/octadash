import type { ClickHouseMigration } from '../migrate'

/**
 * What a model call was for and how it went, beyond tokens and cost: the
 * person (the same hash as `events.distinct_id`), the feature of the app that
 * made it, the session or conversation, the agent; reasoning tokens; the time
 * to the first token; the kind of output (text, embedding, image, audio);
 * whether the provider refused it for a rate limit, and whether a model other
 * than the one asked for answered (a fallback). Empty or 0 when the app did
 * not say; rows from before this migration read that way.
 */
const columns = [
  "person String DEFAULT ''",
  "feature LowCardinality(String) DEFAULT ''",
  "session String DEFAULT ''",
  "agent LowCardinality(String) DEFAULT ''",
  'reasoning_tokens UInt64 DEFAULT 0',
  'first_token_ms UInt32 DEFAULT 0',
  "modality LowCardinality(String) DEFAULT ''",
  'rate_limited UInt8 DEFAULT 0',
  'fallback UInt8 DEFAULT 0',
]

export const migration: ClickHouseMigration = {
  name: '0028_ai_calls_detail',
  statements: columns.map((column) => `ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS ${column}`),
}
