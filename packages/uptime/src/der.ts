/**
 * Just enough DER (the binary form of ASN.1) to read certificates, CRLs and
 * OCSP answers and to write an OCSP request. Node reads certificates, but not
 * their CRL distribution points, nor CRLs or OCSP at all.
 */

/** One element: its tag byte and where its content sits in the buffer. */
export interface Der {
  tag: number
  /** First byte of the element (its tag). */
  start: number
  /** First byte of its content. */
  body: number
  /** First byte after it. */
  end: number
  buf: Buffer
}

export const TAG = {
  boolean: 0x01,
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  null: 0x05,
  oid: 0x06,
  enumerated: 0x0a,
  utcTime: 0x17,
  generalizedTime: 0x18,
  sequence: 0x30,
} as const

/** Reads the element at `at`. Throws on a truncated or malformed one. */
export function read(buf: Buffer, at = 0): Der {
  const tag = buf[at]
  let length = buf[at + 1]
  if (tag === undefined || length === undefined) throw new Error('DER: truncated')
  if ((tag & 0x1f) === 0x1f) throw new Error('DER: long tags are not used here')
  let body = at + 2
  if (length & 0x80) {
    const bytes = length & 0x7f
    if (bytes === 0 || bytes > 4) throw new Error('DER: bad length')
    length = 0
    for (let i = 0; i < bytes; i++) length = length * 256 + (buf[body + i] ?? 0)
    body += bytes
  }
  const end = body + length
  if (end > buf.length) throw new Error('DER: truncated')
  return { tag, start: at, body, end, buf }
}

/** The elements inside a constructed one. */
export function children(node: Der): Der[] {
  const out: Der[] = []
  let at = node.body
  while (at < node.end) {
    const child = read(node.buf, at)
    out.push(child)
    at = child.end
  }
  return out
}

export const content = (node: Der): Buffer => node.buf.subarray(node.body, node.end)
export const whole = (node: Der): Buffer => node.buf.subarray(node.start, node.end)

/** The bits of a BIT STRING, without the byte that counts unused bits. */
export const bits = (node: Der): Buffer => node.buf.subarray(node.body + 1, node.end)

/** An OID's content bytes as hex, the form the constants below use. */
export const oid = (node: Der): string => content(node).toString('hex')

/** A positive INTEGER's bytes as hex, without the sign byte DER adds. */
export function integerHex(node: Der): string {
  const hex = content(node).toString('hex')
  return hex.replace(/^(00)+(?=..)/, '')
}

/** A UTCTime or GeneralizedTime. */
export function time(node: Der): Date | null {
  const text = content(node).toString('latin1')
  const match =
    node.tag === TAG.utcTime
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(text)
      : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(text)
  if (!match) return null
  let year = Number(match[1])
  if (node.tag === TAG.utcTime) year += year < 50 ? 2000 : 1900
  return new Date(
    Date.UTC(
      year,
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6] ?? 0),
    ),
  )
}

/** Every element under `node` (itself included), depth first. */
export function* walk(node: Der): Generator<Der> {
  yield node
  // Constructed: universal SEQUENCE/SET, or a context tag with the constructed bit.
  if (node.tag & 0x20) for (const child of children(node)) yield* walk(child)
}

/** Writes one element. */
export function encode(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const n = body.length
  let length: Buffer
  if (n < 0x80) length = Buffer.from([n])
  else {
    const bytes: number[] = []
    for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256)
    length = Buffer.from([0x80 | bytes.length, ...bytes])
  }
  return Buffer.concat([Buffer.from([tag]), length, body])
}

/** Object identifiers used here, as the hex of their DER content. */
export const OID = {
  crlDistributionPoints: '551d1f',
  crlReason: '551d15',
  authorityInfoAccess: '2b06010505070101',
  ocsp: '2b06010505073001',
  caIssuers: '2b06010505073002',
  ocspBasic: '2b0601050507300101',
  ocspSigning: '1.3.6.1.5.5.7.3.9',
  sha1: '2b0e03021a',
} as const

/** Signature algorithms and the hash Node verifies them with (null: the key says, as Ed25519). */
export const SIGNATURE_HASH: Record<string, string | null> = {
  '2a864886f70d010105': 'sha1',
  '2a864886f70d01010b': 'sha256',
  '2a864886f70d01010c': 'sha384',
  '2a864886f70d01010d': 'sha512',
  '2a8648ce3d040301': 'sha1',
  '2a8648ce3d040302': 'sha256',
  '2a8648ce3d040303': 'sha384',
  '2a8648ce3d040304': 'sha512',
  '2b6570': null,
  '2b6571': null,
}
