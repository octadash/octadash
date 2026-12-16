import { beforeEach, describe, expect, it } from 'vitest'
import { checkRevocation, clearRevocationCache, ocspRequest, readOcspAnswer } from './revocation'
import * as f from './revocation.fixtures'

/** A network where each address answers with the given bytes; records what was asked. */
function network(answers: Record<string, Buffer | undefined>) {
  const asked: { url: string; method: string; body?: Buffer }[] = []
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input)
    asked.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? Buffer.from(init.body as Uint8Array) : undefined,
    })
    const body = answers[url]
    return body ? new Response(new Uint8Array(body)) : new Response('missing', { status: 404 })
  }) as typeof fetch
  return { fetchFn, asked }
}

/** No DNS lookup in tests: every address counts as public. */
const options = (fetchFn: typeof fetch) => ({ fetch: fetchFn, check: async () => null })

beforeEach(() => clearRevocationCache())

describe('checkRevocation', () => {
  it('reads a revoked certificate from its authority list, with the reason', async () => {
    const { fetchFn } = network({ 'http://crl.example.com/1.crl': f.crl })
    const result = await checkRevocation(f.revoked, f.ca, options(fetchFn))
    expect(result).toMatchObject({ revoked: true, source: 'crl', reason: 'keyCompromise' })
    expect(result?.revokedAt).toMatch(/^2026-12-16T/)
  })

  it('says a certificate not on the list is fine, and reads the list once', async () => {
    const { fetchFn, asked } = network({ 'http://crl.example.com/1.crl': f.crl })
    expect(await checkRevocation(f.good, f.ca, options(fetchFn))).toEqual({
      revoked: false,
      source: 'crl',
      revokedAt: null,
      reason: null,
    })
    await checkRevocation(f.revoked, f.ca, options(fetchFn))
    expect(asked).toHaveLength(1)
  })

  it('ignores a list someone else signed', async () => {
    const { fetchFn } = network({ 'http://crl.example.com/1.crl': f.forgedCrl })
    // The forged list names `good`, but its signature does not check; OCSP is then asked and fails.
    expect(await checkRevocation(f.good, f.ca, options(fetchFn))).toBeNull()
  })

  it('fetches the authority certificate when the server sent no chain', async () => {
    const { fetchFn, asked } = network({
      'http://ca.example.com/ca.der': f.ca,
      'http://crl.example.com/1.crl': f.crl,
    })
    const result = await checkRevocation(f.revoked, null, options(fetchFn))
    expect(result?.revoked).toBe(true)
    expect(asked.map((a) => a.url)).toEqual([
      'http://ca.example.com/ca.der',
      'http://crl.example.com/1.crl',
    ])
  })

  it('asks the OCSP responder when the certificate names no list', async () => {
    const { fetchFn, asked } = network({ 'http://ocsp.example.com/': f.ocspRevokedByCa })
    const result = await checkRevocation(f.ocspRevoked, f.ca, options(fetchFn))
    expect(result).toMatchObject({ revoked: true, source: 'ocsp', reason: 'superseded' })
    expect(asked[0]?.method).toBe('POST')
  })

  it('says nothing when the network does not answer', async () => {
    const { fetchFn } = network({})
    expect(await checkRevocation(f.good, f.ca, options(fetchFn))).toBeNull()
    expect(await checkRevocation(f.good, null, options(fetchFn))).toBeNull()
  })

  it('never reaches a private address', async () => {
    const { fetchFn, asked } = network({ 'http://crl.example.com/1.crl': f.crl })
    const result = await checkRevocation(f.good, f.ca, {
      fetch: fetchFn,
      check: async () => {
        throw new Error('crl.example.com resolves to a private address')
      },
    })
    expect(result).toBeNull()
    expect(asked).toHaveLength(0)
  })

  it('refuses an issuer that did not sign the certificate', async () => {
    const { fetchFn } = network({ 'http://crl.example.com/1.crl': f.crl })
    expect(await checkRevocation(f.ca, f.good, options(fetchFn))).toBeNull()
  })
})

describe('OCSP', () => {
  it('writes the same request as openssl', () => {
    expect(ocspRequest(f.ocspGood, f.ca).equals(f.ocspGoodRequest)).toBe(true)
  })

  it('reads answers signed by the authority', () => {
    expect(readOcspAnswer(f.ocspGoodByCa, f.ocspGood, f.ca)).toMatchObject({ revoked: false })
    expect(readOcspAnswer(f.ocspRevokedByCa, f.ocspRevoked, f.ca)).toMatchObject({
      revoked: true,
      reason: 'superseded',
    })
  })

  it('reads answers from a responder the authority delegated', () => {
    expect(readOcspAnswer(f.ocspGoodDelegated, f.ocspGood, f.ca)).toMatchObject({
      revoked: false,
    })
    expect(readOcspAnswer(f.ocspRevokedDelegated, f.ocspRevoked, f.ca)?.revoked).toBe(true)
  })

  it('ignores an answer about another certificate', () => {
    expect(readOcspAnswer(f.ocspRevokedByCa, f.ocspGood, f.ca)).toBeNull()
  })

  it('ignores an answer whose signature does not check', () => {
    // Moves the answer's date a year: the bytes the signature covers.
    const tampered = Buffer.from(f.ocspGoodByCa)
    const year = tampered.indexOf('2026')
    tampered.write('2027', year, 'latin1')
    expect(readOcspAnswer(tampered, f.ocspGood, f.ca)).toBeNull()
  })
})
