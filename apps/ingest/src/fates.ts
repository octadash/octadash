/**
 * Where everything the ingest receives goes. The rule: data that arrives is
 * kept. What an area reads goes to that area's stream (events, errors,
 * logs); what no area reads yet goes to `received`, as it came and masked, so
 * the area that comes later has its history. A kind nobody has seen before
 * (a new Sentry item type, a new PostHog event) is kept in `received` too.
 *
 * Leaving data out is the exception. Each case is in DISCARDS with its reason,
 * and the ones taken with a 200 answer leave a `dropped:` row that counts
 * them. fates.test.ts fails when a route is added without an entry in ROUTES,
 * or when a kind of data stops reaching a stream.
 */

/** What each route does with what it receives. Keys are "METHOD path" as Hono registers them. */
export const ROUTES: Record<string, string> = {
  'GET /health': 'no data: answers the health check',
  'GET /o/v1/script.js': 'no data: serves the browser script',
  'GET /:prefix{[a-z][a-z0-9]{5}}/l.js': 'no data: serves the browser script at a neutral path',
  'GET /o/v1/survey.js': 'no data: serves the survey script',
  'GET /:prefix{[a-z][a-z0-9]{5}}/q.js': 'no data: serves the survey script at a neutral path',
  'GET /hb/:token':
    'heartbeat ping (Valkey), then a row in uptime_checks; a POST body is its output',
  'POST /hb/:token': 'heartbeat ping (Valkey), then a row in uptime_checks',
  'GET /hb/:token/fail': 'heartbeat failure (Valkey), then a row in uptime_checks',
  'POST /hb/:token/fail': 'heartbeat failure (Valkey), then a row in uptime_checks',
  'GET /o/v1/hb/:token': 'heartbeat ping (Valkey), then a row in uptime_checks',
  'POST /o/v1/hb/:token': 'heartbeat ping (Valkey), then a row in uptime_checks',
  'GET /o/v1/hb/:token/fail': 'heartbeat failure (Valkey), then a row in uptime_checks',
  'POST /o/v1/hb/:token/fail': 'heartbeat failure (Valkey), then a row in uptime_checks',
  'GET /hb/:token/start': 'heartbeat run start (Valkey), read for the run time of the next ping',
  'POST /hb/:token/start': 'heartbeat run start (Valkey), read for the run time of the next ping',
  'GET /o/v1/hb/:token/start':
    'heartbeat run start (Valkey), read for the run time of the next ping',
  'POST /o/v1/hb/:token/start':
    'heartbeat run start (Valkey), read for the run time of the next ping',
  'GET /hb/:token/:code{[0-9]+}':
    'heartbeat exit code: 0 a ping, else a failure (Valkey), then a row in uptime_checks',
  'POST /hb/:token/:code{[0-9]+}':
    'heartbeat exit code: 0 a ping, else a failure (Valkey), then a row in uptime_checks',
  'GET /o/v1/hb/:token/:code{[0-9]+}':
    'heartbeat exit code: 0 a ping, else a failure (Valkey), then a row in uptime_checks',
  'POST /o/v1/hb/:token/:code{[0-9]+}':
    'heartbeat exit code: 0 a ping, else a failure (Valkey), then a row in uptime_checks',
  'GET /o/v1/probe/monitors': 'no data: gives a probe the monitors to check',
  'POST /o/v1/probe/results':
    "a probe's checks (Valkey), then rows in uptime_checks with the probe's location",
  'POST /o/v1/events':
    'events ($ai_generation also to ai_calls, $cost to usage_costs; clicks to received where the product does not capture them); console lines of the browser script to logs',
  'POST /:prefix{[a-z][a-z0-9]{5}}/v':
    'events and console lines (logs) of the browser script at a neutral path (clicks to received where the product does not capture them)',
  'POST /e':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /e/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /i/v0/e':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /i/v0/e/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /batch':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /batch/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /i/v0/ai/batch':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /i/v0/ai/batch/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /capture':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /capture/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /track':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /track/':
    'events ($ai_generation also to ai_calls, $cost to usage_costs); $exception to errors; other PostHog events to received',
  'POST /engage': 'received (person updates, masked)',
  'POST /engage/': 'received (person updates, masked)',
  'GET /flags': 'no data: answers the flags request',
  'POST /flags': 'no data: answers the flags request',
  'GET /flags/': 'no data: answers the flags request',
  'POST /flags/': 'no data: answers the flags request',
  'GET /decide': 'no data: answers the flags request',
  'POST /decide': 'no data: answers the flags request',
  'GET /decide/': 'no data: answers the flags request',
  'POST /decide/': 'no data: answers the flags request',
  'GET /array/:token/config': 'no data: answers the remote config request',
  'GET /array/:token/config.js': 'no data: answers the remote config request',
  'GET /static/:file': 'no data: redirects to the posthog-js files',
  'POST /api/:id/envelope/':
    'errors; transactions and spans to spans; logs to logs; every other item type to received',
  'POST /api/:id/envelope':
    'errors; transactions and spans to spans; logs to logs; every other item type to received',
  'POST /api/:id/store/': 'errors',
  'POST /api/:id/store': 'errors',
  'POST /o/v1/errors': 'errors',
  'POST /:prefix{[a-z][a-z0-9]{5}}/x': 'errors (the browser script at a neutral path)',
  'POST /v1/logs': 'logs',
  'POST /otlp/v1/logs': 'logs',
  'POST /v1/traces': 'spans; gen_ai model calls also to ai_calls',
  'POST /otlp/v1/traces': 'spans; gen_ai model calls also to ai_calls',
  'POST /v1/metrics': 'metrics',
  'POST /otlp/v1/metrics': 'metrics',
  'GET /api/0/organizations/:org/chunk-upload/': "no data: answers sentry-cli's upload options",
  'POST /api/0/organizations/:org/chunk-upload/':
    'source map chunks to file storage (sourcemaps/chunks/), until their bundle is assembled',
  'POST /api/0/organizations/:org/artifactbundle/assemble/':
    'uploads (the worker unpacks the bundle into file storage and artifact_bundle)',
  'POST /api/0/organizations/:org/releases/': 'uploads, then received (sentry.release)',
  'POST /api/0/projects/:org/:project/releases/': 'uploads, then received (sentry.release)',
  'PUT /api/0/organizations/:org/releases/:version/':
    'uploads, then received (sentry.release: commits, finalize)',
  'POST /api/0/organizations/:org/releases/:version/deploys/':
    'uploads, then received (sentry.deploy)',
  'GET /api/0/organizations/:org/releases/:version/': 'no data: answers sentry-cli',
  'GET /api/0/organizations/:org/releases/': 'no data: answers sentry-cli',
  'GET /api/0/organizations/:org/releases/:version/deploys/': 'no data: answers sentry-cli',
  'GET /api/0/organizations/:org/releases/:version/commits/': 'no data: answers sentry-cli',
  'GET /api/0/organizations/:org/releases/:version/previous-with-commits/':
    'no data: answers sentry-cli',
  'GET /api/0/organizations/:org/repos/': 'no data: answers sentry-cli',
}

/**
 * Every case where data that arrived is not kept whole, and why. A reason used
 * in a `dropped:` row must be a key here (the type checks it).
 */
export const DISCARDS = {
  personal_data:
    'E-mails, CPF, CNPJ, phone numbers, passwords, cards and IP addresses are masked or left out, for privacy. The count of masked values is kept on the row.',
  dismissed_area:
    'The product marked the area "I won\'t use this". Its data is counted on the area card, not stored.',
  too_large:
    'An item bigger than 1 MB is counted, not stored, only when no file storage is set (STORAGE_*). The compose always sets the bundled one.',
  storage_unavailable:
    'File storage did not answer while an item bigger than 1 MB arrived. Smaller items stay in the row; this one is counted, and the error is logged.',
  storage_limit:
    'File storage reached OCTADASH_STORAGE_LIMIT_GB, so the files of the oldest day were removed. Their rows stay, and a dropped row counts the files per product.',
  too_many_in_request:
    'Error events beyond the limit of one request are counted, not stored. SDKs send one per request.',
  heartbeat_output_head:
    'A heartbeat output over 100,000 characters keeps its end, where errors are; the output itself says how much of the start was cut. Over 1 MB it is not read, and the output says so.',
  probe_unknown_monitor:
    'A probe result for a monitor deleted or paused after the probe read the list has no product to belong to. The worker skips it and logs how many.',
  sampled:
    'The source keeps only a share of its logs below warn or of its traces (Settings, Usage and limits). Warn, error and fatal lines and spans with an error always stay. The rest is counted.',
  drop_rule:
    'The source has a rule that leaves these items out (Settings, Usage and limits), such as health check logs. They are counted.',
  invalid_span_id:
    'A Sentry span without a valid trace and span id cannot be placed in any trace. It is counted, not stored.',
} as const

export type DiscardReason = keyof typeof DISCARDS
