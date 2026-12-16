/**
 * One OpenTelemetry Collector per server sends the server itself (CPU,
 * memory, disk and network, from the host metrics receiver) and every
 * container on it (CPU and memory, from the Docker stats receiver) as
 * metrics. Uptime's Servers and Containers tables read them, and the disk
 * forecast warns before a disk fills up. The panel and the docs show the
 * same code.
 */

export const COLLECTOR_IMAGE = 'otel/opentelemetry-collector-contrib:0.167.0'

export const SERVER_STATS_WAYS = ['compose', 'collector'] as const
export type ServerStatsWay = (typeof SERVER_STATS_WAYS)[number]

/** The host metrics a server sends; the utilization ones are off unless asked for. */
export const SERVER_METRICS = {
  cpu: 'system.cpu.utilization',
  load: 'system.cpu.load_average.1m',
  memory: 'system.memory.utilization',
  memoryBytes: 'system.memory.usage',
  disk: 'system.filesystem.utilization',
  diskBytes: 'system.filesystem.usage',
  network: 'system.network.io',
} as const

function config(base: string, key: string, rootPath: boolean, indent: string) {
  return `receivers:
  docker_stats:
    endpoint: unix:///var/run/docker.sock
    collection_interval: 30s
  host_metrics:${rootPath ? '\n    root_path: /hostfs' : ''}
    collection_interval: 30s
    scrapers:
      cpu:
        metrics:
          system.cpu.utilization:
            enabled: true
      load:
      memory:
        metrics:
          system.memory.utilization:
            enabled: true
      filesystem:
        metrics:
          system.filesystem.utilization:
            enabled: true
        exclude_fs_types:
          fs_types: [overlay, tmpfs, devtmpfs, squashfs, nsfs, proc, sysfs, cgroup2, autofs]
          match_type: strict
        exclude_mount_points:
          mount_points: ["/var/lib/docker/.*", "/run/.*", "/snap/.*", "/boot/efi"]
          match_type: regexp
      network:
        exclude:
          interfaces: ["lo", "veth.*", "docker.*", "br-.*"]
          match_type: regexp
processors:
  resource_detection:
    detectors: [system]
    system:
      hostname_sources: ["os"]
exporters:
  otlp_http/octadash:
    endpoint: ${base}
    headers:
      x-octadash-key: ${key}
service:
  pipelines:
    metrics:
      receivers: [docker_stats, host_metrics]
      processors: [resource_detection]
      exporters: [otlp_http/octadash]`
    .split('\n')
    .map((line) => (line ? indent + line : line))
    .join('\n')
}

/**
 * compose: a collector of its own, one per server (a Docker Compose resource
 * on Coolify), with the config in an environment variable so no file is
 * mounted. It shares the server's network, so it reads the server's own
 * traffic and name. collector: what to add to a collector already running on
 * the server.
 */
export function serverStatsSnippet(
  way: ServerStatsWay,
  o: { ingestUrl: string; publicKey: string },
) {
  const base = `${o.ingestUrl.replace(/\/+$/, '')}/otlp`
  if (way === 'collector') {
    return { file: 'otel-collector.yaml', code: config(base, o.publicKey, false, '') }
  }
  return {
    file: 'docker-compose.yml',
    code: `services:
  server-stats:
    image: ${COLLECTOR_IMAGE}
    command: ["--config=env:OCTADASH_COLLECTOR_CONFIG"]
    # Reading the Docker socket and the server's own files needs root inside the container.
    user: "0:0"
    # The server's network and name, not the container's.
    network_mode: host
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - /:/hostfs:ro
    environment:
      OCTADASH_COLLECTOR_CONFIG: |
${config(base, o.publicKey, true, '        ')}`,
  }
}
