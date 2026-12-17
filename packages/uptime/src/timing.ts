import { isIP, connect as netConnect, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { Agent, type buildConnector, fetch as undiciFetch } from 'undici'

/**
 * Where the time of a check went, summed over its redirects: finding the
 * address (DNS), opening the connection, the TLS handshake, and waiting for
 * the first byte of the answer once the request was sent. Null when that
 * stage did not happen (an IP address has no DNS, plain http has no TLS) or
 * could not be measured.
 */
export interface Stages {
  dnsMs: number | null
  connectMs: number | null
  tlsMs: number | null
  firstByteMs: number | null
}

export const NO_STAGES: Stages = { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null }

/** Adds a stage's milliseconds, keeping null for one that never happened. */
export function addStage(total: number | null, ms: number | null): number | null {
  if (ms === null) return total
  return Math.round((total ?? 0) + ms)
}

type ConnectOptions = {
  hostname: string
  host?: string
  protocol: string
  port: string
  servername?: string | null
}
type ConnectCallback = (error: Error | null, socket: Socket | null) => void

/**
 * A fetch that opens its own connections, so it can time them: one agent per
 * call, closed after, so no connection is reused between checks and every
 * check pays (and measures) the full trip. `address` connects to the address
 * the caller already resolved and checked, instead of resolving the name a
 * second time: the server checked is the server reached.
 */
export function timedFetch(options: { now: () => number; timeoutMs: number }) {
  const { now, timeoutMs } = options
  return async (
    url: URL,
    init: RequestInit,
    address: string | null,
  ): Promise<{
    response: Response
    connectMs: number | null
    tlsMs: number | null
    firstByteMs: number
  }> => {
    let connectMs: number | null = null
    let tlsMs: number | null = null
    const connect = (opts: ConnectOptions, callback: ConnectCallback) => {
      let settled = false
      const done = (error: Error | null, socket: Socket | null) => {
        if (settled) return
        settled = true
        callback(error, socket)
      }
      const startedAt = now()
      const host = address ?? opts.hostname.replace(/^\[|\]$/g, '')
      const https = opts.protocol === 'https:'
      const socket = netConnect({ host, port: Number(opts.port) || (https ? 443 : 80) })
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error('timeout')))
      socket.once('error', (error) => done(error, null))
      socket.once('connect', () => {
        connectMs = now() - startedAt
        if (!https) {
          socket.setTimeout(0)
          return done(null, socket)
        }
        const name = opts.servername || opts.hostname
        const handshakeAt = now()
        const secure = tlsConnect({
          socket,
          servername: isIP(name) ? undefined : name,
          ALPNProtocols: ['http/1.1'],
        })
        secure.once('error', (error) => done(error, null))
        secure.once('secureConnect', () => {
          tlsMs = now() - handshakeAt
          socket.setTimeout(0)
          done(null, secure)
        })
      })
    }
    const agent = new Agent({
      connect: connect as unknown as buildConnector.connector,
      pipelining: 0,
      keepAliveTimeout: 1,
    })
    const sentAt = now()
    try {
      const response = (await undiciFetch(url, {
        ...(init as object),
        dispatcher: agent,
      } as Parameters<typeof undiciFetch>[1])) as unknown as Response
      const total = now() - sentAt
      return {
        response,
        connectMs,
        tlsMs,
        firstByteMs: Math.max(0, total - (connectMs ?? 0) - (tlsMs ?? 0)),
      }
    } finally {
      // The body is read (or cancelled) by the caller; close once it is done.
      void agent.close().catch(() => {})
    }
  }
}
