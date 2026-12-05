#!/usr/bin/env node
// Health check of one Octadash role, for platforms whose health check command
// takes no quotes or shell operators (Coolify). Exits 0 when the role answers.
// The role comes from the first argument or OCTADASH_ROLE, as in the entrypoint.
const role = process.argv[2] || process.env.OCTADASH_ROLE || 'web'
const env = process.env
const urls = {
  web: `http://127.0.0.1:${env.PORT || 3000}/api/health`,
  ingest: `http://127.0.0.1:${env.PORT || 4000}/health`,
  worker: `http://127.0.0.1:${env.WORKER_HEALTH_PORT || 4100}/health`,
  probe: `http://127.0.0.1:${env.PROBE_HEALTH_PORT || 4200}/health`,
}
const url = urls[role]
if (!url) {
  console.error(`octadash-health: unknown role "${role}"`)
  process.exit(2)
}
fetch(url, { signal: AbortSignal.timeout(4000) }).then(
  (r) => process.exit(r.ok ? 0 : 1),
  () => process.exit(1),
)
