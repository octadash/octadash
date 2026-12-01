import type { ClickHouseMigration } from '../migrate'

/**
 * The generation id of a model call (OpenRouter's `gen-...`, or what the app
 * sent as `$ai_generation_id`, `$ai_response_id` or `gen_ai.response.id`),
 * empty when it sent none. One call can arrive twice, from OpenRouter
 * Broadcast and from the app: queries count each id once. Rows from before
 * this migration have none and count as before.
 */
export const migration: ClickHouseMigration = {
  name: '0021_ai_calls_generation',
  statements: [`ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS generation_id String DEFAULT ''`],
}
