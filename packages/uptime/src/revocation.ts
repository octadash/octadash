import { createHash, type KeyObject, verify, X509Certificate } from 'node:crypto'
import {
  bits,
  children,
  content,
  type Der,
  encode,
  integerHex,
  OID,
  oid,
  read,
  SIGNATURE_HASH,
  TAG,
  time,
  walk,
  whole,
} from './der'
import { assertPublicUrl } from './net'

/** Whether a certificate's authority took it back, and how we know. */
export interface Revocation {
  revoked: boolean
  /** Where the answer came from: the authority's revocation list or its OCSP responder. */
  source: 'crl' | 'ocsp'
  revokedAt: string | null
  /** The reason the authority gave (`keyCompromise`, `superseded`...), when it gave one. */
  reason: string | null
}

export interface RevocationOptions {
  allowPrivate?: boolean
  fetch?: typeof fetch
  now?: () => number
  /** Refuses an address on a private network (tests replace the DNS lookup). */
  check?: typeof assertPublicUrl
}

/** RFC 5280 reason codes, by number (7 is unused). */
const REASONS = [
  'unspecified',
  'keyCompromise',
  'cACompromise',
  'affiliationChanged',
  'superseded',
  'cessationOfOperation',
  'certificateHold',
  null,
  'removeFromCRL',
  'privilegeWithdrawn',
  'aACompromise',
] as const

/** Revocation lists past this size are not read: the answer is "could not say". */
const MAX_CRL_BYTES = 20 * 1024 * 1024
const MAX_SMALL_BYTES = 64 * 1024
/** A list is kept at most this long (less when its next update comes sooner). */
const CRL_KEEP_MS = 6 * 3_600_000
const CRL_CACHE_SIZE = 32

/** The parts of a certificate the checks need. */
interface Cert {
  serial: string
  serialRaw: Buffer
  subject: Buffer
  /** The public key bits, which the OCSP request hashes. */
  key: Buffer
  crls: string[]
  ocsp: string[]
  caIssuers: string[]
}

function parseCert(der: Buffer): Cert {
  const [tbs] = children(read(der))
  if (!tbs) throw new Error('certificate: no body')
  const fields = children(tbs)
  const i = fields[0]?.tag === 0xa0 ? 1 : 0
  const serial = fields[i]
  const subject = fields[i + 4]
  const spki = fields[i + 5]
  if (!serial || !subject || !spki) throw new Error('certificate: missing fields')
  const key = children(spki)[1]
  if (!key) throw new Error('certificate: no key')
  const cert: Cert = {
    serial: integerHex(serial),
    serialRaw: content(serial),
    subject: whole(subject),
    key: bits(key),
    crls: [],
    ocsp: [],
    caIssuers: [],
  }
  const extensions = fields.find((f) => f.tag === 0xa3)
  const list = extensions ? children(extensions)[0] : undefined
  for (const extension of list ? children(list) : []) {
    const parts = children(extension)
    const id = parts[0]
    const value = parts[parts.length - 1]
    if (!id || !value || value.tag !== TAG.octetString) continue
    const inner = read(content(value))
    if (oid(id) === OID.crlDistributionPoints) {
      // A URI is a GeneralName [6]; the other names (a directory name) are not fetchable.
      for (const node of walk(inner))
        if (node.tag === 0x86) cert.crls.push(content(node).toString('latin1'))
    } else if (oid(id) === OID.authorityInfoAccess) {
      for (const access of children(inner)) {
        const [method, name] = children(access)
        if (!method || name?.tag !== 0x86) continue
        const url = content(name).toString('latin1')
        if (oid(method) === OID.ocsp) cert.ocsp.push(url)
        else if (oid(method) === OID.caIssuers) cert.caIssuers.push(url)
      }
    }
  }
  return cert
}

/** A CRL entry extension list's reason, or null. */
function reasonOf(extensions: Der | undefined): string | null {
  if (!extensions) return null
  for (const extension of children(extensions)) {
    const [id, value] = [children(extension)[0], children(extension).at(-1)]
    if (!id || !value || oid(id) !== OID.crlReason) continue
    return REASONS[content(read(content(value)))[0] ?? 0] ?? null
  }
  return null
}

interface Crl {
  issuer: Buffer
  tbs: Buffer
  algorithm: string
  signature: Buffer
  nextUpdate: Date | null
  revoked: Map<string, { at: Date | null; reason: string | null }>
  /** Public keys (as their DER) this list's signature already checked against. */
  verified: Set<string>
}

function parseCrl(der: Buffer): Crl {
  const [tbs, algorithm, signature] = children(read(der))
  if (!tbs || !algorithm || !signature) throw new Error('CRL: missing parts')
  const fields = children(tbs)
  const i = fields[0]?.tag === TAG.integer ? 1 : 0
  const issuer = fields[i + 1]
  if (!issuer) throw new Error('CRL: no issuer')
  let next = i + 3
  let nextUpdate: Date | null = null
  const maybeNext = fields[next]
  if (maybeNext && (maybeNext.tag === TAG.utcTime || maybeNext.tag === TAG.generalizedTime)) {
    nextUpdate = time(maybeNext)
    next++
  }
  const revoked = new Map<string, { at: Date | null; reason: string | null }>()
  const entries = fields[next]
  if (entries?.tag === TAG.sequence)
    for (const entry of children(entries)) {
      const [serial, at, extensions] = children(entry)
      if (!serial || !at) continue
      revoked.set(integerHex(serial), { at: time(at), reason: reasonOf(extensions) })
    }
  const algorithmId = children(algorithm)[0]
  return {
    issuer: whole(issuer),
    tbs: whole(tbs),
    algorithm: algorithmId ? oid(algorithmId) : '',
    signature: bits(signature),
    nextUpdate,
    revoked,
    verified: new Set(),
  }
}

/** Checks a signature made by `key`; false for an algorithm this does not know. */
function signedBy(algorithm: string, data: Buffer, signature: Buffer, key: KeyObject): boolean {
  if (!(algorithm in SIGNATURE_HASH)) return false
  try {
    return verify(SIGNATURE_HASH[algorithm] ?? null, data, key, signature)
  } catch {
    return false
  }
}

const sha1 = (data: Buffer) => createHash('sha1').update(data).digest()

/** The OCSP request for one certificate (RFC 6960), without a nonce so answers can be cached by the responder. */
export function ocspRequest(leafDer: Buffer, issuerDer: Buffer): Buffer {
  const leaf = parseCert(leafDer)
  const issuer = parseCert(issuerDer)
  const certId = encode(
    TAG.sequence,
    encode(TAG.sequence, encode(TAG.oid, Buffer.from(OID.sha1, 'hex')), encode(TAG.null)),
    encode(TAG.octetString, sha1(issuer.subject)),
    encode(TAG.octetString, sha1(issuer.key)),
    encode(TAG.integer, leaf.serialRaw),
  )
  return encode(
    TAG.sequence,
    encode(TAG.sequence, encode(TAG.sequence, encode(TAG.sequence, certId))),
  )
}

/** Reads an OCSP answer about `leaf`, checking it was signed by its authority or a responder it named. */
export function readOcspAnswer(
  answer: Buffer,
  leafDer: Buffer,
  issuerDer: Buffer,
): Revocation | null {
  try {
    const leaf = parseCert(leafDer)
    const issuer = parseCert(issuerDer)
    const issuerKey = new X509Certificate(issuerDer).publicKey
    const [status, bytes] = children(read(answer))
    if (!status || content(status)[0] !== 0 || !bytes) return null
    const [type, octets] = children(children(bytes)[0] ?? status)
    if (!type || !octets || oid(type) !== OID.ocspBasic) return null
    const [tbs, algorithm, signature, certs] = children(read(content(octets)))
    const algorithmId = algorithm ? children(algorithm)[0] : undefined
    if (!tbs || !algorithmId || !signature) return null
    const keys = [issuerKey]
    const list = certs?.tag === 0xa0 ? children(certs)[0] : undefined
    for (const cert of list ? children(list) : []) {
      const responder = new X509Certificate(whole(cert))
      // A responder the authority delegated: signed by it, for OCSP signing only.
      const usage =
        (responder as unknown as { extKeyUsage?: string[] }).extKeyUsage ?? responder.keyUsage
      if (responder.verify(issuerKey) && usage?.includes(OID.ocspSigning))
        keys.push(responder.publicKey)
    }
    if (!keys.some((key) => signedBy(oid(algorithmId), whole(tbs), bits(signature), key)))
      return null
    const fields = children(tbs)
    const produced = fields.findIndex((f) => f.tag === TAG.generalizedTime)
    const responses = fields[produced + 1]
    if (produced < 0 || responses?.tag !== TAG.sequence) return null
    for (const single of children(responses)) {
      const [certId, state] = children(single)
      const id = certId ? children(certId) : []
      if (!state || id.length < 4 || integerHex(id[3] as Der) !== leaf.serial) continue
      const hashAlgorithm = children(id[0] as Der)[0]
      if (hashAlgorithm && oid(hashAlgorithm) === OID.sha1) {
        if (!content(id[2] as Der).equals(sha1(issuer.key))) continue
      }
      if (state.tag === 0x80)
        return { revoked: false, source: 'ocsp', revokedAt: null, reason: null }
      if (state.tag === 0xa1) {
        const [at, reason] = children(state)
        const code = reason ? content(children(reason)[0] ?? reason)[0] : undefined
        return {
          revoked: true,
          source: 'ocsp',
          revokedAt: at ? (time(at)?.toISOString() ?? null) : null,
          reason: code === undefined ? null : (REASONS[code] ?? null),
        }
      }
      return null
    }
    return null
  } catch {
    return null
  }
}

/** Revocation lists already read, by address. */
const crls = new Map<string, { until: number; crl: Crl }>()

/** Forgets the lists read so far (tests). */
export function clearRevocationCache() {
  crls.clear()
}

/**
 * Whether the authority revoked a server's certificate. Reads the revocation
 * list the certificate points to (every public authority publishes one;
 * Let's Encrypt only that since 2025) and, when it names none, asks its OCSP
 * responder. Each answer counts only when the authority's signature on it
 * checks. Null when nothing could say: no issuer, no list or responder, a
 * list too big, a network failure, an address on a private network.
 */
export async function checkRevocation(
  leafDer: Buffer,
  issuerDer: Buffer | null,
  options: RevocationOptions = {},
): Promise<Revocation | null> {
  const doFetch = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const get = (url: string, max: number, init?: RequestInit) =>
    download(
      url,
      max,
      doFetch,
      () => (options.check ?? assertPublicUrl)(new URL(url), options.allowPrivate ?? false),
      init,
    )
  try {
    const leaf = parseCert(leafDer)
    let issuerRaw = issuerDer
    // The server sent no chain: the certificate says where its authority's certificate is.
    for (const url of issuerRaw ? [] : leaf.caIssuers) {
      issuerRaw = certificateFrom(await get(url, MAX_SMALL_BYTES))
      if (issuerRaw) break
    }
    if (!issuerRaw) return null
    const issuerCert = new X509Certificate(issuerRaw)
    if (!new X509Certificate(leafDer).verify(issuerCert.publicKey)) return null
    const issuer = parseCert(issuerRaw)
    const keyId = issuerCert.publicKey.export({ format: 'der', type: 'spki' }).toString('hex')
    for (const url of leaf.crls) {
      let cached = crls.get(url)
      if (!cached || cached.until <= now()) {
        const body = await get(url, MAX_CRL_BYTES)
        if (!body) continue
        const crl = parseCrl(body)
        const keep = now() + CRL_KEEP_MS
        const until = crl.nextUpdate ? Math.min(keep, crl.nextUpdate.getTime()) : keep
        cached = { until: Math.max(until, now() + 60_000), crl }
        crls.delete(url)
        crls.set(url, cached)
        while (crls.size > CRL_CACHE_SIZE) crls.delete(crls.keys().next().value as string)
      }
      const { crl } = cached
      if (!crl.issuer.equals(issuer.subject)) continue
      if (!crl.verified.has(keyId)) {
        if (!signedBy(crl.algorithm, crl.tbs, crl.signature, issuerCert.publicKey)) {
          crls.delete(url)
          continue
        }
        crl.verified.add(keyId)
      }
      const entry = crl.revoked.get(leaf.serial)
      const revoked = !!entry && entry.reason !== 'removeFromCRL'
      return {
        revoked,
        source: 'crl',
        revokedAt: revoked ? (entry?.at?.toISOString() ?? null) : null,
        reason: revoked ? (entry?.reason ?? null) : null,
      }
    }
    for (const url of leaf.ocsp) {
      const answer = await get(url, MAX_SMALL_BYTES, {
        method: 'POST',
        headers: { 'content-type': 'application/ocsp-request' },
        body: new Uint8Array(ocspRequest(leafDer, issuerRaw)),
      })
      const result = answer ? readOcspAnswer(answer, leafDer, issuerRaw) : null
      if (result) return result
    }
    return null
  } catch {
    return null
  }
}

/** A certificate in DER or PEM; null for anything else (a PKCS#7 bundle). */
function certificateFrom(body: Buffer | null): Buffer | null {
  if (!body) return null
  try {
    return new X509Certificate(body).raw
  } catch {
    return null
  }
}

/** Fetches a public http(s) address, at most `max` bytes, no redirects. */
async function download(
  url: string,
  max: number,
  doFetch: typeof fetch,
  check: () => Promise<unknown>,
  init: RequestInit = {},
): Promise<Buffer | null> {
  let parsed: URL
  try {
    parsed = new URL(url)
    await check()
  } catch {
    return null
  }
  try {
    const response = await doFetch(parsed, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok || !response.body) return null
    if (Number(response.headers.get('content-length') ?? 0) > max) {
      await response.body.cancel()
      return null
    }
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } catch {
    return null
  }
}
