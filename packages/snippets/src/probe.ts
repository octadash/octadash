/**
 * A probe: the same uptime checks run from another place (another server,
 * city or cloud), so a monitor is down only when more than one place agrees.
 * It runs the Octadash image with the `probe` role and needs no database.
 * The panel (Settings, Check locations) and the docs show the same commands.
 */

export const PROBE_IMAGE = 'ghcr.io/octadash/octadash:edge'

export const PROBE_WAYS = ['docker', 'compose', 'coolify'] as const
export type ProbeWay = (typeof PROBE_WAYS)[number]

/** What to run on the other server for each way. */
export function probeSnippet(way: ProbeWay, ingestUrl: string, token = 'opb_...') {
  const ingest = ingestUrl.replace(/\/+$/, '')
  switch (way) {
    case 'docker':
      return {
        file: 'Terminal',
        code: `docker run -d --name octadash-probe --restart unless-stopped \\\n  -e OCTADASH_INGEST_URL=${ingest} \\\n  -e OCTADASH_PROBE_TOKEN=${token} \\\n  ${PROBE_IMAGE} probe`,
      }
    case 'compose':
      return {
        file: 'docker-compose.yml',
        code: `services:\n  probe:\n    image: ${PROBE_IMAGE}\n    command: probe\n    restart: unless-stopped\n    environment:\n      OCTADASH_INGEST_URL: ${ingest}\n      OCTADASH_PROBE_TOKEN: ${token}\n    healthcheck:\n      test: ["CMD", "octadash-health", "probe"]\n      interval: 30s`,
      }
    case 'coolify':
      return {
        file: 'Coolify',
        code: `New resource > Docker Image: ${PROBE_IMAGE}\n\nEnvironment variables:\nOCTADASH_ROLE=probe\nOCTADASH_INGEST_URL=${ingest}\nOCTADASH_PROBE_TOKEN=${token}\n\nNo domain and no port: the probe only calls out.\nHealth check command: octadash-health probe`,
      }
  }
}
