import { describe, expect, it } from 'vitest'
import { type Handshake, type HandshakeOptions, probeTls } from './tls'

const good: Handshake = {
  ok: true,
  protocol: 'TLSv1.3',
  cipher: 'TLS_AES_128_GCM_SHA256',
  authorizationError: null,
  bits: 256,
  curve: 'prime256v1',
}
const refused: Handshake = { ok: false, code: 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', local: false }
const resolve = async () => '203.0.113.10'

/** A server that answers each handshake as `answer` says. */
const server =
  (answer: (o: HandshakeOptions) => Handshake) =>
  async (o: HandshakeOptions): Promise<Handshake> =>
    answer(o)

describe('probeTls', () => {
  it('reads a modern server as clean', async () => {
    const seen: HandshakeOptions[] = []
    const report = await probeTls('shop.example.com', 443, {
      resolve,
      handshake: server((o) => {
        seen.push(o)
        return o.minVersion || o.ciphers ? refused : good
      }),
    })
    expect(report).toMatchObject({
      protocol: 'TLSv1.3',
      old: { TLSv1: false, 'TLSv1.1': false },
      anonymous: false,
      forwardSecrecy: true,
    })
    // The host goes in SNI, the checked address is what it connects to.
    expect(seen.every((o) => o.host === 'shop.example.com' && o.address === '203.0.113.10')).toBe(
      true,
    )
  })

  it('finds the old versions a server still accepts', async () => {
    const report = await probeTls('old.example.com', 443, {
      resolve,
      handshake: server((o) =>
        o.minVersion === 'TLSv1' ? { ...good, protocol: 'TLSv1' } : o.ciphers ? refused : good,
      ),
    })
    expect(report?.old).toEqual({ TLSv1: true, 'TLSv1.1': false })
  })

  it('says nothing about what our side could not offer', async () => {
    const report = await probeTls('old.example.com', 443, {
      resolve,
      handshake: server((o) =>
        o.minVersion ? { ok: false, code: 'ERR_SSL_NO_PROTOCOLS_AVAILABLE', local: true } : good,
      ),
    })
    expect(report?.old).toEqual({ TLSv1: null, 'TLSv1.1': null })
  })

  it('asks for forward secrecy only when the server has no TLS 1.3', async () => {
    const report = await probeTls('legacy.example.com', 443, {
      resolve,
      handshake: server((o) =>
        o.ciphers?.startsWith('ECDHE')
          ? refused
          : o.minVersion || o.ciphers
            ? refused
            : { ...good, protocol: 'TLSv1.2', cipher: 'AES256-GCM-SHA384' },
      ),
    })
    expect(report?.forwardSecrecy).toBe(false)
  })

  it('gives null for a server it cannot reach, or a private address', async () => {
    expect(
      await probeTls('down.example.com', 443, {
        resolve,
        handshake: server(() => ({ ok: false, code: 'ECONNREFUSED', local: false })),
      }),
    ).toBeNull()
    expect(
      await probeTls('intranet.example.com', 443, {
        resolve: async () => {
          throw new Error('private')
        },
        handshake: server(() => good),
      }),
    ).toBeNull()
  })

  it('asks the authority about the certificate the server sent', async () => {
    const certificate = Buffer.from('leaf')
    const issuer = Buffer.from('issuer')
    const asked: [Buffer, Buffer | null][] = []
    const report = await probeTls('shop.example.com', 443, {
      resolve,
      handshake: server((o) =>
        o.minVersion || o.ciphers ? refused : { ...good, certificate, issuer },
      ),
      revocation: async (leaf, by) => {
        asked.push([leaf, by])
        return { revoked: true, source: 'crl', revokedAt: null, reason: 'keyCompromise' }
      },
    })
    expect(asked).toEqual([[certificate, issuer]])
    expect(report?.revocation).toMatchObject({ revoked: true, reason: 'keyCompromise' })
  })

  it('asks nothing when the handshake gave no certificate', async () => {
    let asked = false
    const report = await probeTls('shop.example.com', 443, {
      resolve,
      handshake: server((o) => (o.minVersion || o.ciphers ? refused : good)),
      revocation: async () => {
        asked = true
        return null
      },
    })
    expect(asked).toBe(false)
    expect(report?.revocation).toBeNull()
  })
})
