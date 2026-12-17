import { Resolver } from 'node:dns/promises'
import type { CheckResult } from './check'
import { type DnsType, parseDnsTarget } from './target'
import { NO_STAGES } from './timing'

const DEFAULT_TIMEOUT_MS = 10_000
/** Records kept from an answer: a TXT list or a round robin past this is cut. */
const MAX_RECORDS = 50
const MAX_RECORD_CHARS = 500

export type DnsLookup = (host: string, type: DnsType, timeoutMs: number) => Promise<string[]>

export interface DnsCheckOptions {
  timeoutMs?: number
  /** A record must contain this text (case ignored), or the monitor is down. */
  expected?: string | null
  now?: () => number
  /** Replaces the resolver, for tests. */
  lookup?: DnsLookup
}

/**
 * Asks the configured name servers, the same ones the sites are reached
 * through, once and without a cache of its own. Every answer comes back as
 * plain text: "10 mx.pagebird.com" for MX, the joined strings for TXT.
 */
export const resolveRecords: DnsLookup = async (host, type, timeoutMs) => {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 })
  switch (type) {
    case 'A':
      return resolver.resolve4(host)
    case 'AAAA':
      return resolver.resolve6(host)
    case 'CNAME':
      return resolver.resolveCname(host)
    case 'NS':
      return resolver.resolveNs(host)
    case 'MX':
      return (await resolver.resolveMx(host)).map((mx) => `${mx.priority} ${mx.exchange}`)
    case 'TXT':
      return (await resolver.resolveTxt(host)).map((parts) => parts.join(''))
  }
}

/** Sorted, without repeats, names in lower case without the final dot: two answers compare as text. */
export function normalizeRecords(type: DnsType, records: string[]): string[] {
  const clean = records.map((record) => {
    const cut = record.slice(0, MAX_RECORD_CHARS)
    return type === 'TXT' ? cut : cut.toLowerCase().replace(/\.$/, '')
  })
  return [...new Set(clean)].sort().slice(0, MAX_RECORDS)
}

/** True when the two answers hold the same records. */
export function sameRecords(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (!a || !b) return a === b
  return a.length === b.length && a.every((record, i) => record === b[i])
}

/**
 * Checks a DNS name: up when the record type resolves (and, with an expected
 * value, one record contains it). The records go back in `records`, so the
 * worker can tell when the answer changed.
 */
export async function checkDns(
  target: string,
  options: DnsCheckOptions = {},
): Promise<CheckResult & { records: string[] }> {
  const now = options.now ?? (() => performance.now())
  const lookup = options.lookup ?? resolveRecords
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const result: CheckResult & { records: string[] } = {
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
    records: [],
  }
  const parsed = parseDnsTarget(target)
  if (!parsed) return { ...result, error: 'invalid target' }
  const started = now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const raw = await Promise.race([
      lookup(parsed.host, parsed.type, timeoutMs),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('timeout'), { code: 'timeout' })),
          timeoutMs,
        )
      }),
    ])
    const durationMs = Math.round(now() - started)
    const records = normalizeRecords(parsed.type, raw)
    const timed = { ...result, durationMs, stages: { ...NO_STAGES, dnsMs: durationMs }, records }
    const ip = parsed.type === 'A' || parsed.type === 'AAAA' ? (records[0] ?? null) : null
    if (records.length === 0) return { ...timed, error: 'ENODATA' }
    const expected = options.expected?.trim().toLowerCase()
    if (expected && !records.some((record) => record.toLowerCase().includes(expected))) {
      return {
        ...timed,
        ip,
        error: 'answer missing',
        answer: { headers: {}, body: records.join('\n') },
      }
    }
    return { ...timed, up: true, ip }
  } catch (err) {
    const code = (err as { code?: string }).code
    return {
      ...result,
      durationMs: Math.round(now() - started),
      error: code === 'ETIMEOUT' || code === 'timeout' ? 'timeout' : (code ?? 'other'),
    }
  } finally {
    clearTimeout(timer)
  }
}
