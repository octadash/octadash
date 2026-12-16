/**
 * CPU and memory of every container on a server: the OpenTelemetry
 * Collector's Docker stats receiver reads the Docker socket and sends
 * `container.cpu.utilization`, `container.memory.usage.total` and the rest as
 * metrics, one series per `container.name`. Uptime's Containers table matches
 * them to the platform's items. The panel and the docs show the same code.
 */

export const COLLECTOR_IMAGE = 'otel/opentelemetry-collector-contrib:0.167.0'

export const CONTAINER_STATS_WAYS = ['compose', 'collector'] as const
export type ContainerStatsWay = (typeof CONTAINER_STATS_WAYS)[number]

function config(base: string, key: string, indent: string) {
  return `receivers:
  docker_stats:
    endpoint: unix:///var/run/docker.sock
    collection_interval: 30s
exporters:
  otlphttp/octadash:
    endpoint: ${base}
    headers:
      x-octadash-key: ${key}
service:
  pipelines:
    metrics:
      receivers: [docker_stats]
      exporters: [otlphttp/octadash]`
    .split('\n')
    .map((line) => indent + line)
    .join('\n')
}

/**
 * compose: a collector of its own, one per server (a Docker Compose resource
 * on Coolify), with the config in an environment variable so no file is
 * mounted. collector: what to add to a collector already running.
 */
export function containerStatsSnippet(
  way: ContainerStatsWay,
  o: { ingestUrl: string; publicKey: string },
) {
  const base = `${o.ingestUrl.replace(/\/+$/, '')}/otlp`
  if (way === 'collector') {
    return { file: 'otel-collector.yaml', code: config(base, o.publicKey, '') }
  }
  return {
    file: 'docker-compose.yml',
    code: `services:
  docker-stats:
    image: ${COLLECTOR_IMAGE}
    command: ["--config=env:OCTADASH_COLLECTOR_CONFIG"]
    # Reading the Docker socket needs root inside the container.
    user: "0:0"
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    environment:
      OCTADASH_COLLECTOR_CONFIG: |
${config(base, o.publicKey, '        ')}`,
  }
}
