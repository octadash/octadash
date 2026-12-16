import { describe, expect, it } from 'vitest'
import { scrubSecret } from './actions'

describe('scrubSecret', () => {
  it('hides the header value and its bare token from an answer', () => {
    expect(scrubSecret('{"auth":"Bearer abc123xyz"}', 'Bearer abc123xyz')).toBe('{"auth":"••••"}')
    expect(scrubSecret('token abc123xyz was used', 'Bearer abc123xyz')).toBe('token •••• was used')
    expect(scrubSecret('nothing here', null)).toBe('nothing here')
    // A very short value is hidden only whole, not in every word that holds it.
    expect(scrubSecret('ok', 'Bearer ok')).toBe('ok')
  })
})
