import type { ClickHouseMigration } from '../migrate'

/**
 * Prompt versions and human ratings of AI answers.
 *
 * `ai_calls.prompt` and `prompt_version`: the prompt the app used and its
 * version, as the app names them (`octadash.prompt_version`,
 * `$ai_prompt_version`...), so cost, latency, errors and ratings compare
 * version against version. Empty when the app did not say.
 *
 * `ai_ratings`: a verdict on an answer, tied to it by its generation id or
 * its trace. From PostHog's `$ai_metric` and `$ai_feedback`, Octadash's
 * `$ai_rating` event and OpenTelemetry's `gen_ai.evaluation.result`.
 * `verdict` is 1 good, 0 bad, -1 none (a comment, a middle score); the text
 * of a comment stays in the event, never here. Kept as long as AI calls.
 */
export const migration: ClickHouseMigration = {
  name: '0032_ai_prompts_and_ratings',
  statements: [
    `ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS prompt LowCardinality(String) DEFAULT ''`,
    `ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS prompt_version LowCardinality(String) DEFAULT ''`,
    `CREATE TABLE IF NOT EXISTS ai_ratings (
      org_id UUID,
      project_id UUID,
      source_id UUID,
      timestamp DateTime64(3, 'UTC'),
      origin LowCardinality(String),
      trace_id String,
      generation_id String,
      name LowCardinality(String),
      value Nullable(Float64),
      label LowCardinality(String),
      verdict Int8,
      person String,
      retention_days UInt16 DEFAULT 395,
      inserted_at DateTime64(3, 'UTC') DEFAULT toDateTime64(0, 3, 'UTC'),
      INDEX inserted_at_minmax inserted_at TYPE minmax GRANULARITY 1
    )
    ENGINE = MergeTree
    PARTITION BY toYYYYMM(timestamp)
    ORDER BY (org_id, project_id, timestamp)
    TTL toDateTime(timestamp) + toIntervalDay(retention_days)
    SETTINGS ttl_only_drop_parts = 0, non_replicated_deduplication_window = 1000`,
  ],
}
