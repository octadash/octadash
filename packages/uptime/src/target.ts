/**
 * Where a TCP or UDP monitor points, kept in the monitor's `url` as
 * `tcp://host:port` or `udp://host:port`, so every place that shows or groups
 * monitors by address keeps working. No Node imports: the panel loads it too.
 */
export type PortProtocol = 'tcp' | 'udp'

export interface PortTarget {
  protocol: PortProtocol
  /** A host name or an IP address, without brackets. */
  host: string
  port: number
}

const HOST =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.?$/
const IPV6 = /^[0-9A-Fa-f:.]+$/

/** A host name, an IPv4 or an IPv6 address (with or without brackets). */
export function cleanHost(value: string): string | null {
  const host = value.trim().replace(/^\[|\]$/g, '')
  if (!host) return null
  if (host.includes(':')) return IPV6.test(host) ? host.toLowerCase() : null
  return HOST.test(host) ? host.replace(/\.$/, '').toLowerCase() : null
}

export function portTarget(protocol: PortProtocol, host: string, port: number): string | null {
  const clean = cleanHost(host)
  if (!clean || !Number.isInteger(port) || port < 1 || port > 65_535) return null
  return `${protocol}://${clean.includes(':') ? `[${clean}]` : clean}:${port}`
}

export function parsePortTarget(value: string | null | undefined): PortTarget | null {
  const match = /^(tcp|udp):\/\/(\[[0-9A-Fa-f:.]+\]|[^/:[\]]+):(\d{1,5})$/.exec(value ?? '')
  if (!match) return null
  const host = cleanHost(match[2] ?? '')
  const port = Number(match[3])
  if (!host || port < 1 || port > 65_535) return null
  return { protocol: match[1] as PortProtocol, host, port }
}

/** The DNS records a DNS monitor can ask for. */
export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT'] as const
export type DnsType = (typeof DNS_TYPES)[number]

export interface DnsTarget {
  /** A host name (never an IP address: there is nothing to resolve). */
  host: string
  type: DnsType
}

/** Where a DNS monitor points, kept in its `url` as `dns://host/TYPE`. */
export function dnsTarget(host: string, type: string): string | null {
  const clean = cleanHost(host)
  const upper = type.trim().toUpperCase()
  if (!clean || clean.includes(':') || /^[0-9.]+$/.test(clean)) return null
  if (!(DNS_TYPES as readonly string[]).includes(upper)) return null
  return `dns://${clean}/${upper}`
}

export function parseDnsTarget(value: string | null | undefined): DnsTarget | null {
  const match = /^dns:\/\/([^/:[\]]+)\/([A-Za-z]+)$/.exec(value ?? '')
  if (!match || !dnsTarget(match[1] ?? '', match[2] ?? '')) return null
  return { host: cleanHost(match[1] ?? '') ?? '', type: (match[2] ?? '').toUpperCase() as DnsType }
}

/** Where a ping monitor points, kept in its `url` as `ping://host` (a name or an address). */
export function pingTarget(host: string): string | null {
  const clean = cleanHost(host)
  if (!clean) return null
  return `ping://${clean.includes(':') ? `[${clean}]` : clean}`
}

/** The host of a `ping://host` target, without brackets. */
export function parsePingTarget(value: string | null | undefined): string | null {
  const match = /^ping:\/\/(\[[0-9A-Fa-f:.]+\]|[^/:[\]]+)$/.exec(value ?? '')
  return match ? cleanHost(match[1] ?? '') : null
}

/**
 * "voice.example.com:5080 (UDP)", "pagebird.com (MX)" or "pagebird.com
 * (ping)": how the panel and the alerts name the target.
 */
export function describeTarget(value: string | null | undefined): string {
  const dns = parseDnsTarget(value)
  if (dns) return `${dns.host} (${dns.type})`
  const ping = parsePingTarget(value)
  if (ping) return `${ping.includes(':') ? `[${ping}]` : ping} (ping)`
  const target = parsePortTarget(value)
  if (!target) return value ?? ''
  const host = target.host.includes(':') ? `[${target.host}]` : target.host
  return `${host}:${target.port} (${target.protocol.toUpperCase()})`
}

/**
 * A SIP OPTIONS request, the usual "are you there" of a SIP server: any
 * answer (200, 401, 404) means it is up. Fixed ids are fine, since checks are
 * further apart than a SIP transaction lives.
 */
export function sipOptions(host: string, port: number): string {
  const uri = `sip:${host.includes(':') ? `[${host}]` : host}:${port}`
  return [
    `OPTIONS ${uri} SIP/2.0`,
    'Via: SIP/2.0/UDP octadash.invalid;branch=z9hG4bK-octadash-uptime;rport',
    'Max-Forwards: 70',
    'From: <sip:uptime@octadash.invalid>;tag=octadash',
    `To: <${uri}>`,
    'Call-ID: octadash-uptime@octadash.invalid',
    'CSeq: 1 OPTIONS',
    'Contact: <sip:uptime@octadash.invalid>',
    'Accept: application/sdp',
    'User-Agent: OctadashUptime/1.0',
    'Content-Length: 0',
    '',
    '',
  ].join('\n')
}
