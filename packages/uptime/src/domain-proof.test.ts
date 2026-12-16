import { describe, expect, it } from 'vitest'
import { lookForProof } from './domain-proof'

const err = (code: string) => Object.assign(new Error(code), { code })

describe('lookForProof', () => {
  it('finds the value among the TXT records, split or not', async () => {
    const asked: string[] = []
    const resolver = {
      resolveTxt: async (name: string) => {
        asked.push(name)
        return [['google-site-verification=x'], ['octadash-verify=', 'abc123']]
      },
    }
    expect(await lookForProof(resolver, 'example.com', 'octadash-verify=abc123')).toBe(true)
    expect(await lookForProof(resolver, 'example.com', 'octadash-verify=other')).toBe(false)
    expect(asked[0]).toBe('_octadash.example.com')
  })

  it('tells a missing record from a lookup that failed', async () => {
    const missing = { resolveTxt: async () => Promise.reject(err('ENODATA')) }
    const broken = { resolveTxt: async () => Promise.reject(err('ETIMEOUT')) }
    expect(await lookForProof(missing, 'example.com', 'v')).toBe(false)
    expect(await lookForProof(broken, 'example.com', 'v')).toBeNull()
  })
})
