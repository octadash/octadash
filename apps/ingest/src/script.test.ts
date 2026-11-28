import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { BROWSER_SCRIPT } from './script'

/** Runs the script as a page would load it from `src`, and returns where it posted. */
function load(src: string, attributes: Record<string, string> = {}) {
  const posts: string[] = []
  const attrs: Record<string, string> = { 'data-key': 'k', ...attributes }
  const window: Record<string, unknown> = {}
  const context = {
    window,
    document: {
      currentScript: {
        src,
        getAttribute: (name: string) => attrs[name] ?? null,
        hasAttribute: (name: string) => name in attrs,
      },
      title: 'Home',
      referrer: '',
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    location: { hostname: 'pagebird.com', href: 'https://pagebird.com/' },
    screen: { width: 1280 },
    history: { pushState() {}, replaceState() {} },
    navigator: {
      sendBeacon: (url: string) => {
        posts.push(url)
        return true
      },
    },
    URL,
    addEventListener: () => {},
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  const octadash = window.octadash as { captureException(e: Error): void }
  octadash.captureException(new Error('boom'))
  return posts
}

describe('browser script', () => {
  it('posts beside script.js, as before', () => {
    expect(load('https://ingest.example.com/o/v1/script.js')).toEqual([
      'https://ingest.example.com/o/v1/events',
      'https://ingest.example.com/o/v1/errors',
    ])
  })

  it('posts beside the neutral path, through a product address or a proxied path', () => {
    expect(load('https://e.pagebird.com/k3x9qa/l.js')).toEqual([
      'https://e.pagebird.com/k3x9qa/v',
      'https://e.pagebird.com/k3x9qa/x',
    ])
    expect(load('https://pagebird.com/m/k3x9qa/l.js?v=2')).toEqual([
      'https://pagebird.com/m/k3x9qa/v',
      'https://pagebird.com/m/k3x9qa/x',
    ])
  })

  it('keeps data-api as an origin for /o/v1/', () => {
    expect(
      load('https://cdn.example.com/k3x9qa/l.js', { 'data-api': 'https://in.pagebird.com/' }),
    ).toEqual(['https://in.pagebird.com/o/v1/events', 'https://in.pagebird.com/o/v1/errors'])
  })
})
