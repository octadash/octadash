import { describe, expect, it } from 'vitest'
import { usdMicros } from './ai-money'

describe('usdMicros', () => {
  it('keeps cents and the digits small costs need', () => {
    expect(usdMicros(0, 'en')).toBe('$0.00')
    expect(usdMicros(4_200, 'en')).toBe('$0.0042')
    expect(usdMicros(123, 'en')).toBe('$0.000123')
    expect(usdMicros(1_234_567, 'en')).toBe('$1.23')
    expect(usdMicros(52_000, 'pt-BR').replace(/\s/g, ' ')).toBe('US$ 0,05')
  })
})
