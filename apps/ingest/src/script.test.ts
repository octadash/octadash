import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { BROWSER_SCRIPT } from './script'

/** Runs the script as a page would load it from `src`, and returns where it posted with fetch. */
function load(src: string, attributes: Record<string, string> = {}) {
  const posts: string[] = []
  const beacons: string[] = []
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
        beacons.push(url)
        return true
      },
    },
    fetch: (url: string, init: { keepalive?: boolean }) => {
      if (init.keepalive) posts.push(url)
      return Promise.resolve()
    },
    URL,
    addEventListener: () => {},
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  const octadash = window.octadash as { captureException(e: Error): void }
  octadash.captureException(new Error('boom'))
  expect(beacons).toEqual([])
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

  it('falls back to the beacon only without fetch', () => {
    const beacons: string[] = []
    const window: Record<string, unknown> = {}
    const context = {
      window,
      document: {
        currentScript: {
          src: 'https://e.pagebird.com/k3x9qa/l.js',
          getAttribute: (n: string) => (n === 'data-key' ? 'k' : null),
          hasAttribute: () => false,
        },
        title: '',
        referrer: '',
        visibilityState: 'visible',
        addEventListener: () => {},
      },
      location: { hostname: 'pagebird.com', href: 'https://pagebird.com/' },
      screen: { width: 1 },
      history: { pushState() {}, replaceState() {} },
      navigator: { sendBeacon: (url: string) => beacons.push(url) > 0 },
      URL,
      addEventListener: () => {},
    }
    Object.assign(window, context)
    runInNewContext(BROWSER_SCRIPT, context)
    expect(beacons).toEqual(['https://e.pagebird.com/k3x9qa/v'])
  })
})

/** Loads the script and fires one uncaught error; returns where it posted. */
function uncaught(attributes: Record<string, string>, sentry?: unknown) {
  const posts: string[] = []
  const listeners: Record<string, (e: unknown) => void> = {}
  const attrs: Record<string, string> = { 'data-key': 'k', ...attributes }
  const window: Record<string, unknown> = sentry ? { __SENTRY__: sentry } : {}
  const context = {
    window,
    document: {
      currentScript: {
        src: 'https://ingest.example.com/o/v1/script.js',
        getAttribute: (name: string) => attrs[name] ?? null,
        hasAttribute: (name: string) => name in attrs,
      },
      title: '',
      referrer: '',
      visibilityState: 'visible',
      addEventListener: () => {},
    },
    location: { hostname: 'pagebird.com', href: 'https://pagebird.com/' },
    screen: { width: 1 },
    history: { pushState() {}, replaceState() {} },
    navigator: {},
    fetch: (url: string) => {
      posts.push(url)
      return Promise.resolve()
    },
    URL,
    addEventListener: (name: string, fn: (e: unknown) => void) => {
      listeners[name] = fn
    },
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  listeners.error?.({ error: new Error('boom') })
  ;(window.octadash as { captureException(e: Error): void }).captureException(new Error('handled'))
  return posts.filter((p) => p.endsWith('/errors'))
}

const sentryWith = (dsn: { publicKey: string; host: string }) => {
  const client = { getDsn: () => dsn }
  return { version: '8.55.0', '8.55.0': { defaultCurrentScope: { getClient: () => client } } }
}

describe('browser script errors', () => {
  it('reports uncaught and handled errors', () => {
    expect(uncaught({})).toHaveLength(2)
  })

  it('leaves uncaught errors out with data-errors="off"', () => {
    expect(uncaught({ 'data-errors': 'off' })).toHaveLength(1)
  })

  it('steps aside for a Sentry SDK that sends to this Octadash', () => {
    expect(uncaught({}, sentryWith({ publicKey: 'k', host: 'other.example.com' }))).toHaveLength(1)
    expect(
      uncaught({}, sentryWith({ publicKey: 'other', host: 'ingest.example.com' })),
    ).toHaveLength(1)
    // Sentry 7 keeps its client on the hub.
    const hub = { hub: { getClient: () => ({ getDsn: () => ({ publicKey: 'k', host: 'x' }) }) } }
    expect(uncaught({}, hub)).toHaveLength(1)
  })

  it('keeps reporting when Sentry sends elsewhere', () => {
    expect(uncaught({}, sentryWith({ publicKey: 'o', host: 'o.ingest.sentry.io' }))).toHaveLength(2)
  })
})

/** The script on a page with localStorage, returning its API and what it sent and stored. */
function consentPage(attributes: Record<string, string> = {}) {
  const bodies: string[] = []
  const stored = new Map<string, string>()
  const attrs: Record<string, string> = { 'data-key': 'k', ...attributes }
  const window: Record<string, unknown> = {}
  const clock = { now: 1_000_000 }
  const listeners: [string, () => void][] = []
  const context = {
    window,
    document: {
      currentScript: {
        src: 'https://ingest.example.com/o/v1/script.js',
        getAttribute: (name: string) => attrs[name] ?? null,
        hasAttribute: (name: string) => name in attrs,
      },
      title: 'Home',
      referrer: '',
      visibilityState: 'visible',
      addEventListener: (name: string, run: () => void) => listeners.push([name, run]),
      removeEventListener: () => {},
    },
    location: { hostname: 'pagebird.com', href: 'https://pagebird.com/', protocol: 'https:' },
    screen: { width: 1280 },
    history: { pushState() {}, replaceState() {} },
    navigator: {},
    localStorage: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
      removeItem: (k: string) => stored.delete(k),
    },
    crypto: { getRandomValues: (a: Uint8Array) => a.fill(171) },
    fetch: (_url: string, init: { body: string }) => {
      bodies.push(init.body)
      return Promise.resolve()
    },
    Date: { now: () => clock.now },
    URL,
    addEventListener: () => {},
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  const octadash = window.octadash as {
    track(name: string): void
    consent(yes: boolean): void
  }
  const events = () =>
    bodies.flatMap(
      (b) =>
        (JSON.parse(b) as { events: { event: string; properties: Record<string, unknown> }[] })
          .events,
    )
  const hide = (visible: boolean) => {
    context.document.visibilityState = visible ? 'visible' : 'hidden'
    for (const [name, run] of listeners) if (name === 'visibilitychange') run()
  }
  const navigate = (href: string) => {
    context.location.href = href
    context.history.pushState()
  }
  return { octadash, events, stored, hide, navigate, clock }
}

describe('browser script consent', () => {
  it('sends nothing before consent when required, then what waited', () => {
    const { octadash, events } = consentPage({ 'data-consent': 'required' })
    octadash.track('signed_up')
    expect(events()).toEqual([])
    octadash.consent(true)
    expect(events().map((e) => e.event)).toEqual(['$pageview', 'signed_up'])
    octadash.track('paid')
    expect(events()).toHaveLength(3)
  })

  it('throws away what waited when consent is refused', () => {
    const { octadash, events } = consentPage({ 'data-consent': 'required' })
    octadash.consent(false)
    octadash.track('signed_up')
    expect(events()).toEqual([])
  })

  it('counts by the day until consent, then keeps the visitor id, and removes it on refusal', () => {
    const { octadash, events, stored } = consentPage({
      'data-consent': 'storage',
      'data-visitor': 'persistent',
    })
    expect(events()[0]?.properties.$visitor_id).toBeUndefined()
    expect(stored.size).toBe(0)
    octadash.consent(true)
    octadash.track('signed_up')
    expect(events()[1]?.properties.$visitor_id).toBe('ab'.repeat(16))
    octadash.consent(false)
    expect(stored.size).toBe(0)
    octadash.track('paid')
    expect(events()[2]?.properties.$visitor_id).toBeUndefined()
  })

  it('keeps the visitor id at once without data-consent', () => {
    const { events, stored } = consentPage({ 'data-visitor': 'persistent' })
    expect(events()[0]?.properties.$visitor_id).toBe('ab'.repeat(16))
    expect(stored.get('octadash_vid')).toBe('ab'.repeat(16))
  })
})

describe('browser script time on page', () => {
  it('sends a page leave with the visible time when the tab hides and on the next page', () => {
    const { events, hide, navigate, clock } = consentPage()
    const view = events()[0]?.properties.$view_id
    expect(typeof view).toBe('string')
    clock.now += 4_000
    hide(false)
    const left = events()[1]
    expect(left?.event).toBe('$pageleave')
    expect(left?.properties.$view_id).toBe(view)
    expect(left?.properties.$duration_ms).toBe(4_000)
    clock.now += 60_000
    hide(true)
    clock.now += 2_000
    navigate('https://pagebird.com/pricing')
    const [, , again, next] = events()
    expect(again?.event).toBe('$pageleave')
    // The minute hidden does not count.
    expect(again?.properties.$duration_ms).toBe(6_000)
    expect(again?.properties.$current_url).toBe('https://pagebird.com/')
    expect(next?.event).toBe('$pageview')
    expect(next?.properties.$view_id).not.toBe(view)
  })
})

/** A page with history, fetch and listeners the test drives. */
function page(answer: (url: string) => Promise<unknown>) {
  const posts: { url: string; body: string }[] = []
  const listeners: Record<string, (e: unknown) => void> = {}
  const docListeners: Record<string, (e: unknown) => void> = {}
  const window: Record<string, unknown> = {}
  const location = { hostname: 'pagebird.com', href: 'https://pagebird.com/' }
  const context = {
    window,
    document: {
      currentScript: {
        src: 'https://ingest.example.com/o/v1/script.js',
        getAttribute: (name: string) => (name === 'data-key' ? 'k' : null),
        hasAttribute: () => false,
      },
      title: '',
      referrer: '',
      visibilityState: 'visible',
      addEventListener: (name: string, fn: (e: unknown) => void) => {
        docListeners[name] = fn
      },
    },
    location,
    screen: { width: 1 },
    history: { pushState() {}, replaceState() {} },
    navigator: {},
    fetch: (url: string, init: { body?: string }) => {
      if (init?.body) posts.push({ url, body: init.body })
      return answer(url)
    },
    URL,
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: (name: string, fn: (e: unknown) => void) => {
      listeners[name] = fn
    },
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  return { window, location, posts, listeners, docListeners }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('breadcrumbs and resending', () => {
  it('sends what happened before an error, without query strings or element text', async () => {
    const p = page((url) =>
      Promise.resolve(url.includes('/api/') ? { status: 500 } : { status: 202 }),
    )
    const octadash = p.window.octadash as {
      track(name: string): void
      addBreadcrumb(b: unknown): void
      captureException(e: Error): void
    }
    p.location.href = 'https://pagebird.com/cart?token=secret'
    ;(p.window.history as { pushState(): void }).pushState()
    p.docListeners.click?.({
      target: { tagName: 'BUTTON', id: 'pay', className: 'btn primary big' },
    })
    octadash.track('checkout_started')
    await (p.window.fetch as (url: string, init: unknown) => Promise<unknown>)(
      'https://pagebird.com/api/pay?card=1',
      { method: 'post' },
    )
    await tick()
    octadash.addBreadcrumb({ category: 'cart', message: 'coupon applied', data: { code: 'X' } })
    octadash.captureException(new Error('payment failed'))
    const error = p.posts.find((post) => post.url.endsWith('/errors'))
    const crumbs = JSON.parse(error?.body ?? '{}').events[0].breadcrumbs.values
    expect(crumbs.map((c: { category: string }) => c.category)).toEqual([
      'navigation',
      'ui.click',
      'event',
      'fetch',
      'cart',
    ])
    expect(crumbs[0].data).toEqual({
      from: 'https://pagebird.com/',
      to: 'https://pagebird.com/cart',
    })
    expect(crumbs[1].message).toBe('button#pay.btn.primary')
    expect(crumbs[3]).toMatchObject({
      message: 'POST https://pagebird.com/api/pay',
      level: 'warning',
    })
    expect(crumbs[3].message).not.toContain('card')
    expect(crumbs[3].data).toEqual({ status_code: 500 })
  })

  it('sends again what failed, once the browser is back online', async () => {
    let down = true
    const p = page(() =>
      down ? Promise.reject(new Error('offline')) : Promise.resolve({ status: 202 }),
    )
    await tick()
    expect(p.posts.map((post) => post.url)).toEqual(['https://ingest.example.com/o/v1/events'])
    down = false
    p.listeners.online?.({})
    await tick()
    expect(p.posts.map((post) => post.url)).toEqual([
      'https://ingest.example.com/o/v1/events',
      'https://ingest.example.com/o/v1/events',
    ])
    p.listeners.online?.({})
    await tick()
    expect(p.posts).toHaveLength(2)
  })

  it('gives up after three tries', async () => {
    const p = page(() => Promise.resolve({ status: 503 }))
    for (let i = 0; i < 5; i++) {
      await tick()
      p.listeners.online?.({})
    }
    await tick()
    expect(p.posts).toHaveLength(3)
  })
})
