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
function page(answer: (url: string) => Promise<unknown>, overrides: Record<string, unknown> = {}) {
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
    ...overrides,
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

/** A page with the Performance APIs, a console and timers the test drives. */
function measuredPage(attributes: Record<string, string> = {}) {
  const posts: { url: string; body: Record<string, unknown> }[] = []
  const docListeners: [string, () => void][] = []
  const observers: Record<string, (entries: object[]) => void> = {}
  const printed: unknown[][] = []
  const timers: (() => void)[] = []
  const attrs: Record<string, string> = { 'data-key': 'k', ...attributes }
  class Observer {
    static supportedEntryTypes = [
      'paint',
      'largest-contentful-paint',
      'layout-shift',
      'event',
      'first-input',
    ]
    constructor(private readonly callback: (list: { getEntries(): object[] }) => void) {}
    observe(options: { type: string }) {
      observers[options.type] = (entries) => this.callback({ getEntries: () => entries })
    }
  }
  const window: Record<string, unknown> = {}
  const location = { hostname: 'pagebird.com', href: 'https://pagebird.com/', pathname: '/' }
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
      addEventListener: (name: string, fn: () => void) => docListeners.push([name, fn]),
    },
    location,
    screen: { width: 1 },
    history: { pushState() {}, replaceState() {} },
    navigator: {},
    crypto: { getRandomValues: (a: Uint8Array) => a.fill(171) },
    fetch: (url: string, init: { body: string }) => {
      posts.push({ url, body: JSON.parse(init.body) })
      return Promise.resolve()
    },
    URL,
    setTimeout: (fn: () => void) => timers.push(fn),
    clearTimeout: () => {},
    addEventListener: () => {},
    performance: {
      now: () => 10_000,
      getEntriesByType: () => [{ responseStart: 120.4, activationStart: 0 }],
    },
    PerformanceObserver: Observer,
    console: {
      error: (...args: unknown[]) => printed.push(['error', ...args]),
      warn: (...args: unknown[]) => printed.push(['warn', ...args]),
      log: (...args: unknown[]) => printed.push(['log', ...args]),
    },
  }
  Object.assign(window, context)
  runInNewContext(BROWSER_SCRIPT, context)
  type Event = { event: string; session_id?: string; properties: Record<string, unknown> }
  const events = () => posts.flatMap((p) => (p.body.events as Event[] | undefined) ?? [])
  const vitals = () => events().filter((e) => e.event === '$web_vitals')
  const logs = () =>
    posts.flatMap((p) =>
      (
        (p.body.logs as
          | { level: string; message: string; attributes: Record<string, string> }[]
          | undefined) ?? []
      ).map((line) => ({
        ...line,
        session_id: p.body.session_id,
        url: p.url,
      })),
    )
  const hide = () => {
    context.document.visibilityState = 'hidden'
    for (const [name, run] of docListeners) if (name === 'visibilitychange') run()
    context.document.visibilityState = 'visible'
    for (const [name, run] of docListeners) if (name === 'visibilitychange') run()
  }
  const navigate = (path: string) => {
    location.href = `https://pagebird.com${path}`
    location.pathname = path
    context.history.pushState()
  }
  return {
    posts,
    window,
    observers,
    printed,
    timers,
    events,
    vitals,
    logs,
    hide,
    navigate,
    console: context.console,
  }
}

describe('browser script web vitals', () => {
  it('sends the vitals of the page that loaded when the tab hides, once while nothing changes', () => {
    const page = measuredPage()
    page.observers.paint?.([{ name: 'first-contentful-paint', startTime: 300 }])
    page.observers['largest-contentful-paint']?.([{ startTime: 900 }, { startTime: 1500.6 }])
    page.observers['layout-shift']?.([
      { value: 0.05, startTime: 100 },
      { value: 0.03, startTime: 500 },
      { value: 0.5, startTime: 600, hadRecentInput: true },
    ])
    page.observers.event?.([
      { interactionId: 1, duration: 80 },
      { interactionId: 1, duration: 120 },
      { interactionId: 2, duration: 40 },
      { duration: 900 },
    ])
    page.hide()
    page.hide()
    const [sent, ...more] = page.vitals()
    expect(more).toEqual([])
    expect(sent?.properties).toMatchObject({
      $web_vitals_LCP_value: 1501,
      $web_vitals_FCP_value: 300,
      $web_vitals_TTFB_value: 120,
      $web_vitals_CLS_value: 0.08,
      $web_vitals_INP_value: 120,
      $view_id: page.events()[0]?.properties.$view_id,
      $current_url: 'https://pagebird.com/',
    })
    expect(sent?.session_id).toBe('ab'.repeat(16))
    expect(page.events()[0]?.session_id).toBe('ab'.repeat(16))
  })

  it('gives each client-side page its own INP and CLS, and LCP only to the page that loaded', () => {
    const page = measuredPage()
    page.observers['largest-contentful-paint']?.([{ startTime: 800 }])
    page.navigate('/pricing')
    page.observers['layout-shift']?.([{ value: 0.3, startTime: 4000 }])
    page.observers.event?.([{ interactionId: 7, duration: 250 }])
    page.navigate('/docs')
    const [first, second] = page.vitals()
    expect(first?.properties.$web_vitals_LCP_value).toBe(800)
    expect(first?.properties.$web_vitals_CLS_value).toBe(0)
    expect(first?.properties.$current_url).toBe('https://pagebird.com/')
    expect(second?.properties).toMatchObject({
      $web_vitals_CLS_value: 0.3,
      $web_vitals_INP_value: 250,
      $current_url: 'https://pagebird.com/pricing',
    })
    expect(second?.properties.$web_vitals_LCP_value).toBeUndefined()
    // Pages and vitals of the tab share one session.
    expect(new Set(page.events().map((e) => e.session_id))).toEqual(new Set(['ab'.repeat(16)]))
  })

  it('measures nothing with data-vitals="off"', () => {
    const page = measuredPage({ 'data-vitals': 'off' })
    expect(page.observers).toEqual({})
    page.hide()
    expect(page.vitals()).toEqual([])
  })
})

describe('browser script console', () => {
  it('sends console.error and console.warn as log lines of the session, and still prints them', () => {
    const page = measuredPage()
    page.console.error('Payment failed', new Error('card declined'), { step: 2 })
    page.console.warn('Slow answer')
    page.console.log('not sent')
    expect(page.printed.map((p) => p[0])).toEqual(['error', 'warn', 'log'])
    expect(page.logs()).toEqual([])
    page.hide()
    const [error, warning, ...rest] = page.logs()
    expect(rest).toEqual([])
    expect(error).toMatchObject({
      level: 'error',
      session_id: 'ab'.repeat(16),
      url: 'https://ingest.example.com/o/v1/events',
      attributes: { 'url.path': '/', 'octadash.view_id': page.events()[0]?.properties.$view_id },
    })
    expect(error?.message).toMatch(/^Payment failed Error: card declined/)
    expect(error?.message).toContain('{"step":2}')
    expect(warning).toMatchObject({ level: 'warn', message: 'Slow answer' })
  })

  it('sends every 5 seconds, 20 at a time, the same message 5 times, 100 per page load', () => {
    const page = measuredPage()
    page.console.error('once')
    expect(page.timers).toHaveLength(1)
    page.timers[0]?.()
    expect(page.logs()).toHaveLength(1)
    for (let i = 0; i < 10; i++) page.console.warn('again')
    page.hide()
    expect(page.logs()).toHaveLength(6)
    for (let i = 0; i < 200; i++) page.console.error(`line ${i}`)
    page.hide()
    expect(page.logs()).toHaveLength(100)
    expect(page.printed).toHaveLength(211)
  })

  it('adds console lines to the next error, which carries the session', () => {
    const page = measuredPage({ 'data-console': 'off' })
    page.console.error('quiet')
    page.hide()
    expect(page.logs()).toEqual([])
    const loud = measuredPage()
    loud.console.warn('Deprecated call')
    ;(loud.window.octadash as { captureException(e: Error): void }).captureException(
      new Error('boom'),
    )
    const sent = loud.posts.find((p) => p.url.endsWith('/errors'))?.body.events as {
      tags: Record<string, string>
      breadcrumbs: { values: { category: string; message: string; level: string }[] }
    }[]
    expect(sent[0]?.tags).toEqual({ session_id: 'ab'.repeat(16) })
    expect(sent[0]?.breadcrumbs.values).toContainEqual(
      expect.objectContaining({
        category: 'console',
        message: 'Deprecated call',
        level: 'warning',
      }),
    )
  })
})

/** An element for click tests: tag, attributes, text and a parent, with closest() for simple selectors. */
interface FakeElement {
  tagName: string
  id: string
  className: string
  textContent: string
  type?: string
  value?: string
  href?: string
  childElementCount: number
  parentElement: FakeElement | null
  attrs: Record<string, string>
  getAttribute(name: string): string | null
  closest(selector: string): FakeElement | null
}

function matches(node: FakeElement, selector: string): boolean {
  return selector.split(',').some((part) => {
    const m = /^([a-z]*)(?:\[([\w-]+)(?:=(\w+))?\])?(?:\.([\w-]+))?$/.exec(part.trim())
    if (!m) return false
    const [, tag, attr, value, cls] = m
    if (tag && node.tagName.toLowerCase() !== tag) return false
    if (attr && (value ? node.attrs[attr] !== value : !(attr in node.attrs))) return false
    if (cls && !node.className.split(' ').includes(cls)) return false
    return Boolean(tag || attr || cls)
  })
}

function el(
  tagName: string,
  props: Partial<Omit<FakeElement, 'getAttribute' | 'closest'>> = {},
): FakeElement {
  const node: FakeElement = {
    tagName,
    id: '',
    className: '',
    textContent: '',
    childElementCount: 0,
    parentElement: null,
    attrs: {},
    ...props,
    getAttribute(name) {
      return this.attrs[name] ?? null
    },
    closest(selector) {
      for (let n: FakeElement | null = this; n; n = n.parentElement)
        if (matches(n, selector)) return n
      return null
    },
  }
  return node
}

describe('clicks', () => {
  const sent = (p: ReturnType<typeof page>) =>
    p.posts
      .map((post) => JSON.parse(post.body).events?.[0])
      .filter((e) => e && /^\$(autocapture|rageclick|dead_click)$/.test(e.event))

  it('starts only when the answer to a page view says so, and keeps the label, never a field', async () => {
    let on = false
    const p = page(() =>
      Promise.resolve({
        status: 202,
        ok: true,
        json: () => Promise.resolve(on ? { accepted: 1, clicks: true } : { accepted: 1 }),
      }),
    )
    await tick()
    const buy = el('BUTTON', {
      id: 'buy',
      className: 'btn primary big',
      textContent: '  Buy\n now ',
    })
    p.docListeners.click?.({ target: buy, clientX: 10, clientY: 10 })
    expect(sent(p)).toEqual([])

    on = true
    p.location.href = 'https://pagebird.com/pricing'
    ;(p.window.history as { pushState(): void }).pushState()
    await tick()
    await tick()
    const icon = el('SPAN', { parentElement: buy })
    p.docListeners.click?.({ target: icon, clientX: 10, clientY: 10 })
    const field = el('INPUT', { type: 'text', value: 'my secret', attrs: {} })
    p.docListeners.click?.({ target: field, clientX: 300, clientY: 300 })
    const card = el('DIV', { textContent: 'Order 123456' })
    const link = el('A', {
      textContent: 'Help',
      href: 'https://pagebird.com/help?token=x',
      attrs: { href: '/help?token=x' },
      parentElement: card,
    })
    p.docListeners.click?.({ target: link, clientX: 600, clientY: 600 })
    const hidden = el('BUTTON', {
      textContent: 'Hide',
      parentElement: el('DIV', { attrs: { 'data-private': '' } }),
    })
    p.docListeners.click?.({ target: hidden, clientX: 900, clientY: 900 })
    const events = sent(p)
    expect(events.map((e) => e.event)).toEqual(['$autocapture', '$autocapture', '$autocapture'])
    expect(events[0].properties).toMatchObject({
      $el_text: 'Buy now',
      $selector: 'button#buy.btn.primary',
      $tag_name: 'button',
      $event_type: 'click',
    })
    expect(events[1].properties.$el_text).toBe('')
    expect(JSON.stringify(events[1])).not.toContain('my secret')
    expect(events[2].properties).toMatchObject({
      $el_text: 'Help',
      $href: 'https://pagebird.com/help',
    })
  })

  it('sends a rage click for three clicks within a second in one spot, and a dead click when nothing changed', async () => {
    const timers: (() => void)[] = []
    const p = page(
      () =>
        Promise.resolve({
          status: 202,
          ok: true,
          json: () => Promise.resolve({ accepted: 1, clicks: true }),
        }),
      {
        setTimeout: (fn: () => void) => {
          timers.push(fn)
          return timers.length
        },
      },
    )
    await tick()
    await tick()
    const text = el('P', { textContent: 'Free shipping' })
    for (let i = 0; i < 4; i++)
      p.docListeners.click?.({ target: text, clientX: 50 + i, clientY: 50 })
    expect(sent(p).map((e) => e.event)).toEqual(['$rageclick'])
    for (const run of timers.splice(0)) run()
    const after = sent(p).map((e) => e.event)
    expect(after.filter((e) => e === '$dead_click')).toHaveLength(4)
    expect(sent(p)[0].properties.$el_text).toBe('Free shipping')

    // A change on the page after the click: not dead.
    const button = el('BUTTON', { textContent: 'Open' })
    p.docListeners.click?.({ target: button, clientX: 500, clientY: 500 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    p.docListeners.scroll?.({})
    for (const run of timers.splice(0)) run()
    expect(sent(p).filter((e) => e.event === '$dead_click')).toHaveLength(4)
  })
})

describe('surveys', () => {
  function withDocument(answer: unknown, attrs: Record<string, string> = {}) {
    const added: { src: string; async: boolean }[] = []
    const p = page(
      () => Promise.resolve({ status: 202, ok: true, json: () => Promise.resolve(answer) }),
      {
        document: {
          currentScript: {
            src: 'https://e.pagebird.com/k3x9qa/l.js',
            getAttribute: (name: string) => (name === 'data-key' ? 'k' : (attrs[name] ?? null)),
            hasAttribute: (name: string) => name in attrs,
          },
          title: '',
          referrer: '',
          visibilityState: 'visible',
          addEventListener: () => {},
          createElement: () => ({ src: '', async: false }),
          head: { appendChild: (el: { src: string; async: boolean }) => added.push(el) },
        },
      },
    )
    return { p, added }
  }
  const nps = { id: 's1', kind: 'nps', question: 'Recommend us?', after_days: 0 }

  it('loads the survey script beside its own only when the answer lists a survey', async () => {
    const none = withDocument({ accepted: 1 })
    await tick()
    await tick()
    expect(none.added).toEqual([])

    const one = withDocument({ accepted: 1, surveys: [nps] })
    await tick()
    await tick()
    expect(one.added).toEqual([{ src: 'https://e.pagebird.com/k3x9qa/q.js', async: true }])
    const octadash = one.p.window.octadash as {
      _q(): { surveys: unknown[]; button: boolean; wanted: boolean; stored(): boolean }
      feedback(): void
    }
    octadash.feedback()
    expect(octadash._q()).toMatchObject({ surveys: [nps], button: true, wanted: true })
    expect(octadash._q().stored()).toBe(true)

    const off = withDocument({ accepted: 1, surveys: [nps] }, { 'data-surveys': 'off' })
    await tick()
    await tick()
    expect(off.added).toEqual([])
  })

  it('stores nothing for a survey until consent where the site asks for it', async () => {
    const { p } = withDocument({ accepted: 1, surveys: [nps] }, { 'data-consent': 'storage' })
    await tick()
    await tick()
    const octadash = p.window.octadash as { _q(): { stored(): boolean }; consent(y: boolean): void }
    expect(octadash._q().stored()).toBe(false)
    octadash.consent(true)
    expect(octadash._q().stored()).toBe(true)
  })
})
