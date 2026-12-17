import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkUrl } from './check'
import { addStage } from './timing'

describe('time per stage', () => {
  let server: Server
  let port = 0
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/hang') return
      if (req.url === '/moved') {
        res.writeHead(301, { location: '/slow' }).end()
        return
      }
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'), 60)
    })
    // Every address, so "localhost" answers whether it resolves to ::1 or 127.0.0.1.
    await new Promise<void>((resolve) => server.listen(0, resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('splits a check into connection and first byte, with no DNS for an IP and no TLS on http', async () => {
    const result = await checkUrl(`http://127.0.0.1:${port}/slow`, { allowPrivate: true })
    expect(result.up).toBe(true)
    expect(result.stages.dnsMs).toBeNull()
    expect(result.stages.tlsMs).toBeNull()
    expect(result.stages.connectMs).toBeGreaterThanOrEqual(0)
    expect(result.stages.firstByteMs).toBeGreaterThanOrEqual(50)
    expect(result.durationMs).toBeGreaterThanOrEqual(result.stages.firstByteMs ?? 0)
  })

  it('times the name lookup and sums the stages of every redirect', async () => {
    const result = await checkUrl(`http://localhost:${port}/moved`, { allowPrivate: true })
    expect(result.up).toBe(true)
    expect(result.redirects).toHaveLength(1)
    expect(result.stages.dnsMs).toBeGreaterThanOrEqual(0)
    expect(result.stages.firstByteMs).toBeGreaterThanOrEqual(50)
  })

  it('still says why a check failed', async () => {
    const hung = await checkUrl(`http://127.0.0.1:${port}/hang`, {
      allowPrivate: true,
      timeoutMs: 300,
    })
    expect(hung).toMatchObject({ up: false, error: 'timeout' })
    const spare = createServer()
    await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', resolve))
    const free = (spare.address() as AddressInfo).port
    await new Promise<void>((resolve) => spare.close(() => resolve()))
    const closed = await checkUrl(`http://127.0.0.1:${free}/`, { allowPrivate: true })
    expect(closed).toMatchObject({ up: false, error: 'ECONNREFUSED' })
  })

  it('keeps a stage that never happened as null', () => {
    expect(addStage(null, null)).toBeNull()
    expect(addStage(null, 4.4)).toBe(4)
    expect(addStage(10, 5.6)).toBe(16)
  })
})
