import { execFile } from 'node:child_process'
import { isIPv6 } from 'node:net'
import type { CheckResult } from './check'
import { assertPublicHost } from './net'
import { parsePingTarget } from './target'
import { NO_STAGES } from './timing'

/**
 * Ping (ICMP echo) and traceroute through the system's own tools, so the
 * worker needs no raw socket: `ping` uses the unprivileged ICMP socket a
 * container allows (Docker opens `net.ipv4.ping_group_range` by default) and
 * `traceroute` sends UDP and reads the ICMP errors back. Both are in the
 * Octadash image; without them these return null and nothing else breaks.
 */
export type RunTool = (
  file: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string; code: number | null }>

export const runTool: RunTool = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
        env: { ...process.env, LC_ALL: 'C' },
      },
      (error, stdout, stderr) => {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code === 'ENOENT') return reject(error)
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        })
      },
    )
  })

export interface PingResult {
  sent: number
  received: number
  /** Average round trip of the replies, in ms. Null when none came back. */
  avgMs: number | null
  /** Why nothing came back, when the tool said: "ENOTFOUND", "not permitted", "unreachable". */
  error: string | null
}

/** "-n -c 3 -i 0.2 -W 2": three echoes 200 ms apart, the last waited for up to `waitS`. */
export function parsePing(stdout: string, stderr: string): PingResult {
  const counts = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(stdout)
  const rtt = /= [\d.]+\/([\d.]+)\/[\d.]+/.exec(stdout)
  const sent = Number(counts?.[1] ?? 0)
  const received = Number(counts?.[2] ?? 0)
  const all = `${stdout}\n${stderr}`
  let error: string | null = null
  if (received === 0) {
    if (/Name or service not known|unknown host|Temporary failure in name resolution/i.test(all))
      error = 'ENOTFOUND'
    else if (/not permitted|Permission denied|socket:/i.test(all)) error = 'not permitted'
    else if (/Unreachable/i.test(all)) error = 'EHOSTUNREACH'
    else error = 'no reply'
  }
  return { sent, received, avgMs: rtt ? Math.round(Number(rtt[1]) * 10) / 10 : null, error }
}

/** Pings a host or address three times. Null when `ping` is not installed. */
export async function pingHost(
  host: string,
  options: { waitS?: number; count?: number; run?: RunTool } = {},
): Promise<PingResult | null> {
  const run = options.run ?? runTool
  const count = options.count ?? 3
  const waitS = Math.max(1, Math.round(options.waitS ?? 2))
  const args = ['-n', '-c', String(count), '-i', '0.2', '-W', String(waitS)]
  if (isIPv6(host)) args.push('-6')
  try {
    const out = await run('ping', [...args, host], (count * 0.2 + waitS + 2) * 1000)
    return parsePing(out.stdout, out.stderr)
  } catch {
    return null
  }
}

export interface RouteHop {
  hop: number
  /** The router that answered, or null when this hop stayed silent ("*"). */
  ip: string | null
  ms: number | null
}

export interface Route {
  target: string
  hops: RouteHop[]
  /** The last hop is the target itself. */
  reached: boolean
}

export function parseTraceroute(stdout: string, target: string): Route {
  const hops: RouteHop[] = []
  let address: string | null = null
  for (const line of stdout.split('\n')) {
    const head = /^traceroute to \S+ \(([^)]+)\)/.exec(line)
    if (head) address = head[1] ?? null
    const match = /^\s*(\d+)\s+(\S+)(?:\s+([\d.]+) ms)?/.exec(line)
    if (!match) continue
    const ip = match[2] === '*' ? null : (match[2] ?? null)
    hops.push({ hop: Number(match[1]), ip, ms: match[3] ? Number(match[3]) : null })
  }
  const last = hops.at(-1)
  return { target, hops, reached: Boolean(last?.ip && address && last.ip === address) }
}

/** The way from this server to the host, one probe per hop. Null when `traceroute` is missing. */
export async function traceRoute(
  host: string,
  options: { maxHops?: number; run?: RunTool } = {},
): Promise<Route | null> {
  const run = options.run ?? runTool
  const maxHops = options.maxHops ?? 20
  const args = ['-n', '-q', '1', '-w', '2', '-m', String(maxHops)]
  if (isIPv6(host)) args.push('-6')
  try {
    const out = await run('traceroute', [...args, host], (maxHops * 2 + 5) * 1000)
    return parseTraceroute(out.stdout, host)
  } catch {
    return null
  }
}

export interface PingCheckOptions {
  timeoutMs?: number
  /** Only for local development. */
  allowPrivate?: boolean
  now?: () => number
  run?: RunTool
}

/**
 * Checks a host with ping: up when one of three echoes comes back, timed as
 * their average round trip. The name is resolved and checked first, like
 * every other target, so a private address is refused.
 */
export async function checkPing(
  target: string,
  options: PingCheckOptions = {},
): Promise<CheckResult> {
  const now = options.now ?? (() => performance.now())
  const empty: CheckResult = {
    url: target,
    up: false,
    status: null,
    durationMs: null,
    stages: NO_STAGES,
    error: null,
    ip: null,
    finalUrl: null,
    redirects: [],
    httpsRedirect: null,
    tls: null,
    answer: null,
  }
  const host = parsePingTarget(target)
  if (!host) return { ...empty, error: 'invalid address' }
  const started = now()
  let ip: string | null
  try {
    ip = await assertPublicHost(host, options.allowPrivate ?? false)
  } catch (error) {
    const code = (error as { code?: string }).code
    return { ...empty, error: code ?? (error instanceof Error ? error.message : String(error)) }
  }
  if (!ip) return { ...empty, error: 'ENOTFOUND' }
  const dnsMs = Math.round(now() - started)
  const waitS = Math.min(10, Math.max(1, Math.floor((options.timeoutMs ?? 5000) / 1000) - 1))
  const result = await pingHost(ip, { waitS, run: options.run })
  if (!result) return { ...empty, ip, error: 'ping unavailable' }
  return {
    ...empty,
    ip,
    up: result.received > 0,
    durationMs: result.avgMs === null ? null : Math.round(result.avgMs),
    stages: { ...NO_STAGES, dnsMs: host === ip ? null : dnsMs },
    error: result.error,
    answer:
      result.received > 0 && result.received < result.sent
        ? { headers: {}, body: `${result.received}/${result.sent}` }
        : null,
  }
}

/**
 * What was seen from this server right after a monitor went down: a ping and
 * the route to the address it checked. Kept on the emergency, so whoever takes
 * it sees whether the server still answers and where the way stops.
 */
export interface Evidence {
  at: string
  /** The address checked (an IP), never a private one. */
  target: string
  ping: PingResult | null
  route: Route | null
}

export async function gatherEvidence(
  target: string,
  options: { run?: RunTool; now?: () => Date } = {},
): Promise<Evidence> {
  const [ping, route] = await Promise.all([
    pingHost(target, { run: options.run }),
    traceRoute(target, { run: options.run }),
  ])
  return { at: (options.now?.() ?? new Date()).toISOString(), target, ping, route }
}

/** The last hop that answered, when the route stopped before the target. */
export function lastHop(route: Route): RouteHop | null {
  if (route.reached) return null
  return [...route.hops].reverse().find((hop) => hop.ip) ?? null
}
