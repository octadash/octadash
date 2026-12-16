/** The largest receipt kept: a phone photo or a scanned PDF fits. */
export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to))

/**
 * What a receipt really is, read from its first bytes rather than from the name
 * or type the browser claims: PDF, PNG, JPEG, WebP or HEIC. Null for anything
 * else, so a page or a script is never stored as a receipt.
 */
export function receiptType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf'
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG') return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  if (ascii(bytes, 4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|heif)$/.test(ascii(bytes, 8, 12)))
    return 'image/heic'
  return null
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/heic': 'heic',
}

/** A file name safe to keep and to send back: no folders, no control characters, its real extension. */
export function receiptName(name: string, type: string): string {
  const base =
    name
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\p{Cc}"]/gu, '')
      .trim()
      .slice(0, 120) || 'receipt'
  const extension = EXTENSIONS[type] ?? 'bin'
  const stem = base.replace(/\.[^.]*$/, '') || 'receipt'
  return `${stem}.${extension}`
}
