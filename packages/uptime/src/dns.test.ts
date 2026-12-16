import { describe, expect, it } from 'vitest'
import { checkDns, normalizeRecords, sameRecords } from './dns'
import { failureOf } from './failure'
import { describeTarget, dnsTarget, parseDnsTarget } from './target'

const clock = () => {
  let t = 0
  return () => (t += 7)
}

describe('dns targets', () => {
  it('builds and reads dns://host/TYPE', () => {
    expect(dnsTarget(' Pagebird.com. ', 'mx')).toBe('dns://pagebird.com/MX')
    expect(parseDnsTarget('dns://pagebird.com/MX')).toEqual({ host: 'pagebird.com', type: 'MX' })
    expect(describeTarget('dns://pagebird.com/TXT')).toBe('pagebird.com (TXT)')
  })

  it('refuses addresses, unknown types and junk', () => {
    expect(dnsTarget('10.0.0.1', 'A')).toBeNull()
    expect(dnsTarget('::1', 'AAAA')).toBeNull()
    expect(dnsTarget('pagebird.com', 'SOA')).toBeNull()
    expect(parseDnsTarget('dns://pagebird.com')).toBeNull()
    expect(parseDnsTarget('https://pagebird.com/A')).toBeNull()
  })
})

describe('checkDns', () => {
  it('is up with the records sorted, cleaned and timed', async () => {
    const result = await checkDns('dns://pagebird.com/A', {
      now: clock(),
      lookup: async () => ['203.0.113.9', '203.0.113.4', '203.0.113.9'],
    })
    expect(result.up).toBe(true)
    expect(result.records).toEqual(['203.0.113.4', '203.0.113.9'])
    expect(result.ip).toBe('203.0.113.4')
    expect(result.durationMs).toBe(7)
    expect(result.stages.dnsMs).toBe(7)
  })

  it('reads MX and CNAME names in lower case without the final dot', () => {
    expect(normalizeRecords('MX', ['10 MX2.Pagebird.com.', '5 mx1.pagebird.com'])).toEqual([
      '10 mx2.pagebird.com',
      '5 mx1.pagebird.com',
    ])
    expect(normalizeRecords('TXT', ['v=spf1 Include:x ~all'])).toEqual(['v=spf1 Include:x ~all'])
  })

  it('is down when the expected value is in no record', async () => {
    const result = await checkDns('dns://pagebird.com/TXT', {
      expected: 'google-site-verification',
      lookup: async () => ['v=spf1 -all'],
    })
    expect(result.up).toBe(false)
    expect(result.error).toBe('answer missing')
    expect(result.answer?.body).toBe('v=spf1 -all')
    expect(failureOf(result.error ?? '').key).toBe('answerMissing')
  })

  it('is up when a record contains the expected value, case ignored', async () => {
    const result = await checkDns('dns://pagebird.com/MX', {
      expected: 'MX1.pagebird.com',
      lookup: async () => ['5 mx1.pagebird.com.'],
    })
    expect(result.up).toBe(true)
  })

  it('reads resolver errors as failures', async () => {
    const fail = (code: string) => async () => {
      throw Object.assign(new Error(code), { code })
    }
    expect((await checkDns('dns://nope.pagebird.com/A', { lookup: fail('ENOTFOUND') })).error).toBe(
      'ENOTFOUND',
    )
    const servfail = await checkDns('dns://pagebird.com/A', { lookup: fail('ESERVFAIL') })
    expect(failureOf(servfail.error ?? '').key).toBe('servfail')
    expect((await checkDns('dns://pagebird.com/A', { lookup: fail('ETIMEOUT') })).error).toBe(
      'timeout',
    )
    const empty = await checkDns('dns://pagebird.com/AAAA', { lookup: async () => [] })
    expect(failureOf(empty.error ?? '').key).toBe('noRecords')
  })

  it('gives up at the timeout', async () => {
    const result = await checkDns('dns://pagebird.com/A', {
      timeoutMs: 20,
      lookup: () => new Promise(() => {}),
    })
    expect(result.error).toBe('timeout')
  })

  it('compares answers as sets already sorted', () => {
    expect(sameRecords(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameRecords(['a'], ['a', 'b'])).toBe(false)
    expect(sameRecords(null, null)).toBe(true)
    expect(sameRecords(null, ['a'])).toBe(false)
  })
})
