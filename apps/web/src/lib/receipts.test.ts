import { describe, expect, it } from 'vitest'
import { receiptName, receiptType } from './receipts'

const bytes = (head: number[] | string, size = 16) => {
  const out = new Uint8Array(size)
  const list = typeof head === 'string' ? [...head].map((c) => c.charCodeAt(0)) : head
  out.set(list)
  return out
}

describe('receiptType', () => {
  it('reads the kind from the first bytes', () => {
    expect(receiptType(bytes('%PDF-1.7'))).toBe('application/pdf')
    expect(receiptType(bytes([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png')
    expect(receiptType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(receiptType(bytes('RIFF\0\0\0\0WEBP'))).toBe('image/webp')
    expect(receiptType(bytes('\0\0\0\x18ftypheic'))).toBe('image/heic')
  })

  it('turns away pages, scripts and anything too short', () => {
    expect(receiptType(bytes('<html><script>'))).toBeNull()
    expect(receiptType(bytes('%PDF', 4))).toBeNull()
  })
})

describe('receiptName', () => {
  it('keeps the name without folders and with the real extension', () => {
    expect(receiptName('C:\\fotos\\nota fiscal.PNG', 'image/jpeg')).toBe('nota fiscal.jpg')
    expect(receiptName('../../etc/passwd', 'application/pdf')).toBe('passwd.pdf')
    expect(receiptName('', 'application/pdf')).toBe('receipt.pdf')
    expect(receiptName('a"b\n.pdf', 'application/pdf')).toBe('ab.pdf')
  })
})
