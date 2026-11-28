import { describe, expect, it } from 'vitest'
import { checkBrowserAddress, normalizeBrowserAddress } from './browser-address'

describe('normalizeBrowserAddress', () => {
  it('keeps https, a path and no trailing slash', () => {
    expect(normalizeBrowserAddress(' https://e.pagebird.com/ ')).toBe('https://e.pagebird.com')
    expect(normalizeBrowserAddress('https://pagebird.com/m/')).toBe('https://pagebird.com/m')
  })

  it('refuses http, queries and what is not an address', () => {
    expect(normalizeBrowserAddress('http://e.pagebird.com')).toBeNull()
    expect(normalizeBrowserAddress('http://localhost:3000', true)).toBe('http://localhost:3000')
    expect(normalizeBrowserAddress('https://e.pagebird.com/?a=1')).toBeNull()
    expect(normalizeBrowserAddress('e.pagebird.com')).toBeNull()
  })
})

describe('checkBrowserAddress', () => {
  const answer =
    (body: string, status = 200) =>
    async (url: string | URL | Request) => {
      expect(String(url)).toBe('http://127.0.0.1:3000/m/octchk/l.js')
      return new Response(body, { status })
    }
  const options = (fetcher: ReturnType<typeof answer>) => ({
    allowPrivate: true,
    fetch: fetcher as typeof fetch,
  })

  it('passes when the Octadash script comes back through the address', async () => {
    expect(
      await checkBrowserAddress('http://127.0.0.1:3000/m', options(answer('window.octadash = {}'))),
    ).toEqual({ ok: true })
  })

  it('says why it fails', async () => {
    expect(
      await checkBrowserAddress('http://127.0.0.1:3000/m', options(answer('<html>', 200))),
    ).toMatchObject({
      ok: false,
      reason: 'not_octadash',
    })
    expect(
      await checkBrowserAddress('http://127.0.0.1:3000/m', options(answer('', 404))),
    ).toMatchObject({
      ok: false,
      reason: 'status',
      status: 404,
    })
    expect(
      await checkBrowserAddress('http://127.0.0.1:3000/m', options(answer('', 301))),
    ).toMatchObject({
      ok: false,
      reason: 'redirect',
    })
  })

  it('refuses private addresses unless the instance allows them', async () => {
    expect(await checkBrowserAddress('https://127.0.0.1/m', { allowPrivate: false })).toEqual({
      ok: false,
      reason: 'blocked',
    })
  })
})
