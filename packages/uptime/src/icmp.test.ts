import { describe, expect, it } from 'vitest'
import {
  checkPing,
  gatherEvidence,
  lastHop,
  parsePing,
  parseTraceroute,
  pingHost,
  type RunTool,
  traceRoute,
} from './icmp'
import { describeTarget, parsePingTarget, pingTarget } from './target'

const PING_OK = `PING 203.0.113.7 (203.0.113.7) 56(84) bytes of data.
64 bytes from 203.0.113.7: icmp_seq=1 ttl=57 time=12.1 ms
64 bytes from 203.0.113.7: icmp_seq=3 ttl=57 time=11.9 ms

--- 203.0.113.7 ping statistics ---
3 packets transmitted, 2 received, 33.3333% packet loss, time 402ms
rtt min/avg/max/mdev = 11.900/12.040/12.100/0.100 ms
`

const TRACE = `traceroute to pagebird.com (203.0.113.7), 20 hops max, 60 byte packets
 1  192.0.2.1  0.272 ms
 2  198.51.100.1  4.010 ms
 3  *
 4  203.0.113.7  12.500 ms
`

describe('ping', () => {
  it('reads replies and the average round trip', () => {
    expect(parsePing(PING_OK, '')).toEqual({ sent: 3, received: 2, avgMs: 12, error: null })
  })

  it('says why nothing came back', () => {
    const lost = '3 packets transmitted, 0 received, 100% packet loss, time 2010ms\n'
    expect(parsePing(lost, '').error).toBe('no reply')
    expect(parsePing('', 'ping: nope.pagebird.com: Name or service not known').error).toBe(
      'ENOTFOUND',
    )
    expect(parsePing('', 'ping: socket: Operation not permitted').error).toBe('not permitted')
    expect(
      parsePing(
        `From 192.0.2.1 icmp_seq=1 Destination Host Unreachable\n3 packets transmitted, 0 received, +3 errors, 100% packet loss`,
        '',
      ).error,
    ).toBe('EHOSTUNREACH')
  })

  it('asks ping for three echoes, and gives null without the tool', async () => {
    const calls: string[][] = []
    const run: RunTool = async (file, args) => {
      calls.push([file, ...args])
      return { stdout: PING_OK, stderr: '', code: 0 }
    }
    expect((await pingHost('203.0.113.7', { run }))?.received).toBe(2)
    expect(calls[0]).toEqual(['ping', '-n', '-c', '3', '-i', '0.2', '-W', '2', '203.0.113.7'])
    await pingHost('2001:db8::1', { run })
    expect(calls[1]).toContain('-6')
    const missing: RunTool = async () => {
      throw Object.assign(new Error('spawn ping ENOENT'), { code: 'ENOENT' })
    }
    expect(await pingHost('203.0.113.7', { run: missing })).toBeNull()
  })
})

describe('traceroute', () => {
  it('reads each hop, silent ones as null, and whether the target was reached', () => {
    const route = parseTraceroute(TRACE, 'pagebird.com')
    expect(route.hops).toEqual([
      { hop: 1, ip: '192.0.2.1', ms: 0.272 },
      { hop: 2, ip: '198.51.100.1', ms: 4.01 },
      { hop: 3, ip: null, ms: null },
      { hop: 4, ip: '203.0.113.7', ms: 12.5 },
    ])
    expect(route.reached).toBe(true)
  })

  it('is not reached when the last hops stay silent', async () => {
    const stopped = `traceroute to pagebird.com (203.0.113.7), 3 hops max\n 1  192.0.2.1  0.3 ms\n 2  *\n 3  *\n`
    const run: RunTool = async () => ({ stdout: stopped, stderr: '', code: 0 })
    const route = await traceRoute('pagebird.com', { run, maxHops: 3 })
    expect(route?.reached).toBe(false)
    expect(route?.hops.filter((h) => h.ip)).toHaveLength(1)
  })
})

describe('checkPing', () => {
  const ok: RunTool = async () => ({ stdout: PING_OK, stderr: '', code: 0 })

  it('is up on a reply, timed by the average round trip', async () => {
    const result = await checkPing('ping://203.0.113.7', { run: ok, allowPrivate: true })
    expect(result).toMatchObject({ up: true, ip: '203.0.113.7', durationMs: 12, error: null })
    expect(result.stages.dnsMs).toBeNull()
  })

  it('refuses private addresses and junk', async () => {
    expect((await checkPing('ping://10.0.0.1', { run: ok })).error).toMatch(/private address/)
    expect((await checkPing('ping://', { run: ok })).error).toBe('invalid address')
  })

  it('is down without replies, and says when ping is missing', async () => {
    const lost: RunTool = async () => ({
      stdout: '3 packets transmitted, 0 received, 100% packet loss',
      stderr: '',
      code: 1,
    })
    const down = await checkPing('ping://203.0.113.7', { run: lost, allowPrivate: true })
    expect(down).toMatchObject({ up: false, error: 'no reply' })
    const missing: RunTool = async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    const none = await checkPing('ping://203.0.113.7', { run: missing, allowPrivate: true })
    expect(none.error).toBe('ping unavailable')
  })

  it('reads ping targets', () => {
    expect(pingTarget(' Pagebird.com ')).toBe('ping://pagebird.com')
    expect(pingTarget('2001:db8::1')).toBe('ping://[2001:db8::1]')
    expect(parsePingTarget('ping://[2001:db8::1]')).toBe('2001:db8::1')
    expect(describeTarget('ping://pagebird.com')).toBe('pagebird.com (ping)')
    expect(pingTarget('bad host!')).toBeNull()
  })
})

describe('gatherEvidence', () => {
  it('pings and traces the same address, and names where the route stopped', async () => {
    const files: string[] = []
    const run: RunTool = async (file) => {
      files.push(file)
      return file === 'ping'
        ? { stdout: '3 packets transmitted, 0 received, 100% packet loss', stderr: '', code: 1 }
        : {
            stdout:
              'traceroute to 203.0.113.7 (203.0.113.7), 20 hops max\n 1  192.0.2.1  0.3 ms\n 2  198.51.100.1  4.1 ms\n 3  *\n',
            stderr: '',
            code: 0,
          }
    }
    const evidence = await gatherEvidence('203.0.113.7', {
      run,
      now: () => new Date('2026-12-16T07:00:00Z'),
    })
    expect(files.sort()).toEqual(['ping', 'traceroute'])
    expect(evidence).toMatchObject({ at: '2026-12-16T07:00:00.000Z', target: '203.0.113.7' })
    expect(evidence.ping?.error).toBe('no reply')
    expect(evidence.route && lastHop(evidence.route)).toEqual({
      hop: 2,
      ip: '198.51.100.1',
      ms: 4.1,
    })
  })
})
