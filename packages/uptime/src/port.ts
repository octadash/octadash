import { createSocket } from 'node:dgram'
import { isIPv6, connect as tcpConnect } from 'node:net'
import type { CheckResult } from './check'
import { assertPublicHost } from './net'
import { parsePortTarget } from './target'
import { NO_STAGES } from './timing'

/** A reply is read up to this much, enough for a banner or a SIP answer. */
const REPLY_LIMIT = 4096
/** Kept from a reply when the check failed. */
const ANSWER_CHARS = 1024
const DEFAULT_TIMEOUT_MS = 10_000

export interface PortCheckOptions {
  timeoutMs?: number
  /** Sent once connected (TCP) or as the datagram (UDP). Line breaks go out as CRLF. */
  payload?: string | null
  /** The reply must contain this text. TCP without it is up once the port accepts. */
  keyword?: string | null
  /** Only for local development. */
  allowPrivate?: boolean
  now?: () => number
}

/** Text protocols (SIP, SMTP, Redis, memcached) end lines with CRLF. */
export function wirePayload(payload: string): Buffer {
  return Buffer.from(payload.replace(/\r?\n/g, '\r\n'), 'utf8')
}

interface Probe {
  up: boolean
  error: string | null
  reply: string
  durationMs: number
}

/**
 * Checks a TCP or UDP port: TCP is up when the port accepts the connection
 * (and, with a keyword, the reply contains it); UDP is up when the service
 * answers the payload (a closed port answers "unreachable", which reads as
 * refused; silence reads as no reply).
 */
export async function checkPort(
  target: string,
  options: PortCheckOptions = {},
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
  const parsed = parsePortTarget(target)
  if (!parsed) return { ...empty, error: 'invalid address' }

  const started = now()
  let ip: string | null
  try {
    ip = await assertPublicHost(parsed.host, options.allowPrivate ?? false)
  } catch (error) {
    const code = (error as { code?: string }).code
    return {
      ...empty,
      durationMs: Math.round(now() - started),
      error: code ?? (error instanceof Error ? error.message : String(error)),
    }
  }
  if (!ip) return { ...empty, durationMs: Math.round(now() - started), error: 'ENOTFOUND' }

  const run = parsed.protocol === 'tcp' ? probeTcp : probeUdp
  const probe = await run(ip, parsed.port, {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    payload: options.payload ?? null,
    keyword: options.keyword?.length ? options.keyword : null,
    started,
    now,
  })
  return {
    ...empty,
    up: probe.up,
    durationMs: probe.durationMs,
    error: probe.error,
    ip,
    answer:
      !probe.up && probe.reply ? { headers: {}, body: probe.reply.slice(0, ANSWER_CHARS) } : null,
  }
}

interface ProbeOptions {
  timeoutMs: number
  payload: string | null
  keyword: string | null
  started: number
  now: () => number
}

function probeTcp(ip: string, port: number, options: ProbeOptions): Promise<Probe> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let connected = false
    let settled = false
    const socket = tcpConnect({ host: ip, port })
    const reply = () => Buffer.concat(chunks).toString('utf8')
    const done = (up: boolean, error: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve({
        up,
        error,
        reply: reply(),
        durationMs: Math.round(options.now() - options.started),
      })
    }
    const timer = setTimeout(() => {
      if (!connected) return done(false, 'timeout')
      done(false, size > 0 ? 'keyword missing' : 'no reply')
    }, options.timeoutMs)
    socket.once('connect', () => {
      connected = true
      if (options.payload) socket.write(wirePayload(options.payload))
      if (!options.keyword) done(true, null)
    })
    socket.on('data', (data: Buffer) => {
      chunks.push(data)
      size += data.byteLength
      if (options.keyword && reply().includes(options.keyword)) return done(true, null)
      if (size >= REPLY_LIMIT) done(false, 'keyword missing')
    })
    socket.once('end', () => done(false, size > 0 ? 'keyword missing' : 'closed'))
    socket.on('error', (error: Error & { code?: string }) => {
      done(false, error.code ?? error.message)
    })
  })
}

function probeUdp(ip: string, port: number, options: ProbeOptions): Promise<Probe> {
  return new Promise((resolve) => {
    const replies: string[] = []
    let settled = false
    const socket = createSocket(isIPv6(ip) ? 'udp6' : 'udp4')
    const done = (up: boolean, error: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // Already closed.
      }
      resolve({
        up,
        error,
        reply: replies.join('\n'),
        durationMs: Math.round(options.now() - options.started),
      })
    }
    const timer = setTimeout(
      () => done(false, replies.length > 0 ? 'keyword missing' : 'no reply'),
      options.timeoutMs,
    )
    socket.on('message', (message: Buffer) => {
      replies.push(message.subarray(0, REPLY_LIMIT).toString('utf8'))
      // A SIP server may answer "100 Trying" first: wait for one with the keyword.
      if (!options.keyword || replies.some((r) => r.includes(options.keyword as string)))
        done(true, null)
    })
    // On a connected socket a closed port comes back as ECONNREFUSED.
    socket.on('error', (error: Error & { code?: string }) =>
      done(false, error.code ?? error.message),
    )
    socket.connect(port, ip, () => {
      socket.send(wirePayload(options.payload ?? ''), (error) => {
        if (error) done(false, (error as Error & { code?: string }).code ?? error.message)
      })
    })
  })
}
