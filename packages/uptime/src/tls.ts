import { connect, type SecureVersion } from 'node:tls'
import { assertPublicHost } from './net'
import { checkRevocation, type Revocation } from './revocation'

/** What one TLS handshake with a server gave. */
export type Handshake =
  | {
      ok: true
      protocol: string | null
      cipher: string
      /** Why the certificate is not trusted (`DEPTH_ZERO_SELF_SIGNED_CERT`...), null when it is. */
      authorizationError: string | null
      /** Size of the certificate's key, in bits. */
      bits: number | null
      /** The elliptic curve of the key, for an EC certificate; null for RSA. */
      curve: string | null
      /** The server's certificate (DER), to ask its authority whether it was revoked. */
      certificate?: Buffer | null
      /** The certificate that signed it, when the server sent it. */
      issuer?: Buffer | null
    }
  | {
      ok: false
      /** The server refused, or the network failed. */
      code: string
      /** True when our side could not even offer it (this OpenSSL lacks the version or cipher). */
      local: boolean
    }

export interface HandshakeOptions {
  host: string
  /** The address to connect to (resolved and checked beforehand); the host name goes in SNI. */
  address: string
  port: number
  minVersion?: SecureVersion
  maxVersion?: SecureVersion
  ciphers?: string
  timeoutMs?: number
}

export type HandshakeFn = (options: HandshakeOptions) => Promise<Handshake>

/** Errors raised by our own OpenSSL before anything reaches the server. */
const LOCAL_ERRORS = new Set([
  'ERR_SSL_NO_CIPHERS_AVAILABLE',
  'ERR_SSL_NO_CIPHER_MATCH',
  'ERR_SSL_NO_PROTOCOLS_AVAILABLE',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
])

/** One TLS handshake, never failing on a bad certificate: it is what is being judged. */
export const tlsHandshake: HandshakeFn = (options) =>
  new Promise((resolve) => {
    let socket: ReturnType<typeof connect>
    try {
      socket = connect({
        host: options.address,
        port: options.port,
        servername: options.host,
        rejectUnauthorized: false,
        minVersion: options.minVersion,
        maxVersion: options.maxVersion,
        ciphers: options.ciphers,
      })
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'ERR_TLS'
      resolve({ ok: false, code, local: true })
      return
    }
    let settled = false
    const done = (value: Handshake) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(options.timeoutMs ?? 8_000, () =>
      done({ ok: false, code: 'timeout', local: false }),
    )
    socket.once('error', (err) => {
      const code = (err as { code?: string }).code ?? err.message
      done({ ok: false, code, local: LOCAL_ERRORS.has(code) })
    })
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate(true)
      const error = socket.authorizationError
      const issuer = cert?.issuerCertificate
      const raw = cert?.raw ?? null
      done({
        ok: true,
        protocol: socket.getProtocol(),
        cipher: socket.getCipher()?.name ?? '',
        authorizationError: error ? String((error as { code?: string }).code ?? error) : null,
        bits: typeof cert?.bits === 'number' ? cert.bits : null,
        curve: (cert as { asn1Curve?: string } | undefined)?.asn1Curve ?? null,
        certificate: raw,
        // A self-signed certificate is its own issuer: there is no authority to ask.
        issuer: issuer?.raw && raw && !issuer.raw.equals(raw) ? issuer.raw : null,
      })
    })
  })

/**
 * Everything the TLS checks judge about one server, read with a few
 * handshakes a browser could make: the one a current browser makes, then one
 * per old version, one with only anonymous ciphers, and, when the server has
 * no TLS 1.3, one with only forward-secret ciphers. Null where a handshake
 * could not say (our side lacks the version, or the network failed).
 */
export interface TlsReport {
  protocol: string | null
  cipher: string
  authorizationError: string | null
  bits: number | null
  curve: string | null
  /** Each old version: true when the server accepted it. */
  old: { TLSv1: boolean | null; 'TLSv1.1': boolean | null }
  /** True when the server accepts a cipher that proves nothing about who it is (aNULL). */
  anonymous: boolean | null
  /** False when the server only offers ciphers without forward secrecy. */
  forwardSecrecy: boolean | null
  /** Whether the certificate's authority revoked it; null when nothing could say. */
  revocation?: Revocation | null
}

/** Old ciphers and versions are only offered with OpenSSL's lowest security level. */
const LEGACY = 'DEFAULT:@SECLEVEL=0'

/**
 * Reads a server's TLS. Null when it could not be reached over TLS at all
 * (down, or not https): nothing is judged then. The address goes through the
 * same check as the monitors, so a private address is never reached.
 */
export async function probeTls(
  host: string,
  port: number,
  options: {
    allowPrivate?: boolean
    handshake?: HandshakeFn
    resolve?: typeof assertPublicHost
    revocation?: (certificate: Buffer, issuer: Buffer | null) => Promise<Revocation | null>
  } = {},
): Promise<TlsReport | null> {
  const handshake = options.handshake ?? tlsHandshake
  let address: string | null
  try {
    address = await (options.resolve ?? assertPublicHost)(host, options.allowPrivate ?? false)
  } catch {
    return null
  }
  if (!address) return null
  const base = { host, address, port }
  const main = await handshake(base)
  if (!main.ok) return null
  const accepted = async (extra: Partial<HandshakeOptions>): Promise<boolean | null> => {
    const answer = await handshake({ ...base, ...extra })
    if (answer.ok) return true
    if (answer.local || answer.code === 'timeout') return null
    return false
  }
  const v1 = await accepted({ minVersion: 'TLSv1', maxVersion: 'TLSv1', ciphers: LEGACY })
  const v11 = await accepted({ minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: LEGACY })
  const anonymous = await accepted({
    maxVersion: 'TLSv1.2',
    ciphers: 'aNULL:!eNULL:@SECLEVEL=0',
  })
  // TLS 1.3 always has forward secrecy; only an older server can lack it.
  const forwardSecrecy =
    main.protocol === 'TLSv1.3'
      ? true
      : await accepted({ maxVersion: 'TLSv1.2', ciphers: 'ECDHE:DHE:!aNULL:!eNULL' })
  const revocation = main.certificate
    ? await (
        options.revocation ??
        ((certificate, issuer) =>
          checkRevocation(certificate, issuer, { allowPrivate: options.allowPrivate }))
      )(main.certificate, main.issuer ?? null)
    : null
  return {
    protocol: main.protocol,
    cipher: main.cipher,
    authorizationError: main.authorizationError,
    bits: main.bits,
    curve: main.curve,
    old: { TLSv1: v1, 'TLSv1.1': v11 },
    anonymous,
    forwardSecrecy,
    revocation,
  }
}
