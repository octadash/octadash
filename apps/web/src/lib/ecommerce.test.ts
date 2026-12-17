import { describe, expect, it } from 'vitest'
import { formatAmount, percentOf, storePeriod } from './ecommerce'

describe('store sales on screen', () => {
  it('shows amounts exactly, with cents always', () => {
    expect(formatAmount('172.3', 'BRL', 'pt-BR')).toBe('R$ 172,30')
    expect(formatAmount('1234567.5', 'USD', 'en')).toBe('$1,234,567.50')
    expect(formatAmount('0.1234', 'USD', 'en')).toBe('$0.1234')
    expect(formatAmount('12345678901234.56', 'USD', 'en')).toBe('$12,345,678,901,234.56')
    expect(formatAmount('9.99', '', 'en')).toBe('9.99')
    expect(formatAmount('9.99', 'REAIS', 'en')).toBe('9.99 REAIS')
  })

  it('reads the period and the share', () => {
    expect(storePeriod('90')).toBe(90)
    expect(storePeriod('12')).toBe(30)
    expect(percentOf(1, 3)).toBe(33.3)
    expect(percentOf(0, 0)).toBeNull()
  })
})
