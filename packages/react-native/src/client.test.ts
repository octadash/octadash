import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type DeviceInfo,
  OctadashClient,
  type OctadashOptions,
  type Runtime,
  surveyPageMatches,
  VERSION,
} from './client'

type Call = { url: string; body: { events: Record<string, unknown>[] } }

function fakeFetch(statuses: number[] = []) {
  const calls: Call[] = []
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    const status = statuses.shift() ?? 202
    if (status === 0) throw new Error('offline')
    return new Response('{}', { status })
  })
  return { calls, send: send as unknown as typeof fetch }
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v)
    },
  }
}

const DEVICE: DeviceInfo = {
  os: 'iOS',
  osVersion: '18.1',
  deviceType: 'mobile',
  manufacturer: 'Apple',
  screenWidth: 393,
  screenHeight: 852,
  locale: 'pt-BR',
  timeZone: 'America/Sao_Paulo',
}

function fakeRuntime() {
  const state: {
    appState?: (active: boolean) => void
    uncaught?: (e: unknown, f: boolean) => Promise<void>
  } = {}
  const runtime: Runtime = {
    device: () => DEVICE,
    onAppState: (l) => {
      state.appState = l
    },
    onUncaught: (r) => {
      state.uncaught = r
    },
    debugIds: () => ({
      'Error\n    at anonymous (address at /var/app/main.jsbundle:1:10)':
        'ABCDEF00-0000-4000-8000-000000000001',
    }),
    isDev: false,
  }
  return { runtime, state }
}

function make(options: Partial<OctadashOptions> = {}, statuses: number[] = []) {
  const { calls, send } = fakeFetch(statuses)
  const { runtime, state } = fakeRuntime()
  const client = new OctadashClient(
    {
      key: 'pk_test',
      host: 'https://ingest.example.com/',
      fetch: send,
      appVersion: '1.4.0',
      appBuild: '42',
      appId: 'com.example.app',
      ...options,
    },
    runtime,
  )
  const events = () =>
    calls.filter((c) => c.url.endsWith('/o/v1/events')).flatMap((c) => c.body.events)
  const errors = () =>
    calls.filter((c) => c.url.endsWith('/o/v1/errors')).flatMap((c) => c.body.events)
  return { client, calls, events, errors, state }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('OctadashClient', () => {
  it('keeps VERSION equal to package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(VERSION).toBe(pkg.version)
  })

  it('sends the screens, events and breadcrumbs before an error', async () => {
    const { client, errors } = make({ captureLifecycle: false })
    client.screen('Cart')
    client.track('checkout_started')
    client.addBreadcrumb({ category: 'cart', message: 'coupon applied', data: { code: 'X' } })
    client.captureException(new Error('payment failed'))
    client.captureException(new Error('again'))
    await client.flush()
    const [first, second] = errors()
    const crumbs =
      (first?.breadcrumbs as { values: Record<string, unknown>[] } | undefined)?.values ?? []
    expect(crumbs.map((c) => [c.category, c.message])).toEqual([
      ['navigation', 'Cart'],
      ['event', 'checkout_started'],
      ['cart', 'coupon applied'],
    ])
    expect(crumbs[2]?.data).toEqual({ code: 'X' })
    const next =
      (second?.breadcrumbs as { values: Record<string, unknown>[] } | undefined)?.values ?? []
    expect(next.at(-1)).toMatchObject({ category: 'error', message: 'Error: payment failed' })
  })

  it('sends nothing without a key', async () => {
    const { client, calls } = make({ key: '' })
    client.track('saved')
    client.captureException(new Error('x'))
    await client.flush()
    expect(client.enabled).toBe(false)
    expect(calls).toEqual([])
  })

  it('sends a screen as $screen with the device, the app, the session and the install id', async () => {
    const { client, events } = make({ captureLifecycle: false })
    client.screen('Home')
    client.screen('Home')
    client.screen('Settings', { tab: 'account' })
    await client.flush()
    const sent = events()
    expect(
      sent.map((e) => [e.event, (e.properties as Record<string, unknown>).$screen_name]),
    ).toEqual([
      ['$screen', 'Home'],
      ['$screen', 'Settings'],
    ])
    const props = sent[1]?.properties as Record<string, unknown>
    expect(props).toMatchObject({
      tab: 'account',
      $os: 'iOS',
      $os_version: '18.1',
      $device_type: 'mobile',
      $app_version: '1.4.0',
      $app_build: '42',
      $app_namespace: 'com.example.app',
      $locale: 'pt-BR',
      $lib: 'octadash-react-native',
      client: 'ios',
    })
    expect(props.$visitor_id).toMatch(/^[0-9a-f]{32}$/)
    expect(sent[0]?.session_id).toBe(sent[1]?.session_id)
    expect(sent[0]?.distinct_id).toBeUndefined()
  })

  it('sends where the person acted as client, and lets the app or the event say otherwise', async () => {
    const own = make({ captureLifecycle: false, client: 'tv' })
    own.client.track('a')
    own.client.track('b', { properties: { client: 'widget' } })
    await own.client.flush()
    expect(own.events().map((e) => (e.properties as Record<string, unknown>).client)).toEqual([
      'tv',
      'widget',
    ])
  })

  it('ties events to the user after identify and forgets them on reset', async () => {
    const storage = memoryStorage()
    const { client, events } = make({ storage, captureLifecycle: false })
    client.track('a')
    client.identify('user_1')
    client.track('b')
    client.reset()
    client.track('c')
    await client.flush()
    const sent = events()
    expect(sent.map((e) => e.distinct_id)).toEqual([undefined, 'user_1', undefined])
    const visitor = (i: number) =>
      (sent[i]?.properties as Record<string, unknown> | undefined)?.$visitor_id
    expect(visitor(0)).toBe(visitor(1))
    expect(visitor(2)).not.toBe(visitor(1))
    expect(storage.data.get('@octadash:person')).toBe('')
  })

  it('keeps the install id and the user between launches, and tells installs from updates', async () => {
    const storage = memoryStorage()
    const first = make({ storage })
    await first.client.flush()
    expect(first.events().map((e) => e.event)).toEqual(['$app_installed', '$app_opened'])
    const id = storage.data.get('@octadash:visitor')
    expect(id).toMatch(/^[0-9a-f]{32}$/)

    const second = make({ storage, appVersion: '1.5.0' })
    await second.client.flush()
    expect(
      second.events().map((e) => [e.event, (e.properties as Record<string, unknown>).$visitor_id]),
    ).toEqual([
      ['$app_updated', id],
      ['$app_opened', id],
    ])
    expect(storage.data.get('@octadash:app-version')).toBe('1.5.0')
  })

  it('keeps what could not be sent and sends it on the next launch', async () => {
    const storage = memoryStorage()
    const offline = make({ storage, captureLifecycle: false }, [0])
    offline.client.track('saved_offline')
    await offline.client.flush()
    expect(JSON.parse(storage.data.get('@octadash:queue') ?? '[]')).toHaveLength(1)

    const online = make({ storage, captureLifecycle: false })
    await online.client.flush()
    expect(online.events().map((e) => e.event)).toEqual(['saved_offline'])
    expect(JSON.parse(storage.data.get('@octadash:queue') ?? '[]')).toEqual([])
  })

  it('drops a batch the ingest refused for good', async () => {
    const { client, calls } = make({ captureLifecycle: false }, [401])
    client.track('x')
    await client.flush()
    await client.flush()
    expect(calls).toHaveLength(1)
  })

  it('starts a new session after 30 minutes in the background', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { client, events, state } = make()
    await client.loaded
    client.screen('Home')
    state.appState?.(false)
    vi.setSystemTime(Date.now() + 10 * 60_000)
    state.appState?.(true)
    client.screen('Home')
    state.appState?.(false)
    vi.setSystemTime(Date.now() + 31 * 60_000)
    state.appState?.(true)
    client.screen('Home')
    await client.flush()
    const screens = events().filter((e) => e.event === '$screen')
    expect(screens).toHaveLength(2)
    expect(screens[0]?.session_id).not.toBe(screens[1]?.session_id)
    const opened = events().filter((e) => e.event === '$app_opened')
    expect(opened.map((e) => (e.properties as Record<string, unknown>).from_background)).toEqual([
      false,
      true,
      true,
    ])
  })

  it('sends an error with the release, dist, device, debug id and the Hermes frames', async () => {
    const { client, errors } = make({ captureLifecycle: false })
    const err = new TypeError('undefined is not a function')
    err.stack = [
      'TypeError: undefined is not a function',
      '    at save (address at /var/app/main.jsbundle:1:2345)',
      '    at apply (native)',
      '    at anonymous (address at /var/app/main.jsbundle:1:10)',
    ].join('\n')
    client.identify('user_1')
    const id = client.captureException(err, { tags: { screen: 'Home' } })
    await client.flush()
    const [sent] = errors()
    expect(sent).toMatchObject({
      event_id: id,
      platform: 'javascript',
      release: 'com.example.app@1.4.0+42',
      dist: '42',
      environment: 'production',
      user: { id: 'user_1' },
      tags: { screen: 'Home' },
      contexts: { os: { name: 'iOS', version: '18.1' }, app: { app_version: '1.4.0' } },
      debug_meta: {
        images: [
          {
            type: 'sourcemap',
            code_file: 'app:///main.jsbundle',
            debug_id: 'abcdef00-0000-4000-8000-000000000001',
          },
        ],
      },
    })
    const frames = (sent as { exception: { values: { stacktrace: { frames: unknown[] } }[] } })
      .exception.values[0]?.stacktrace.frames
    expect(frames).toEqual([
      expect.objectContaining({
        function: 'anonymous',
        abs_path: 'app:///main.jsbundle',
        lineno: 1,
        colno: 10,
      }),
      expect.objectContaining({ function: 'save', abs_path: 'app:///main.jsbundle', colno: 2345 }),
    ])
  })

  it('reports an uncaught error as not handled and sends it before the app ends', async () => {
    const { client, errors, state } = make({ captureLifecycle: false })
    await client.loaded
    await state.uncaught?.(new Error('crash'), true)
    const [sent] = errors() as {
      level: string
      exception: { values: { mechanism: { handled: boolean } }[] }
    }[]
    expect(sent?.level).toBe('fatal')
    expect(sent?.exception.values[0]?.mechanism.handled).toBe(false)
  })

  it('sends a cost as $cost', async () => {
    const { client, events } = make({ captureLifecycle: false })
    client.cost({ provider: 'Tavily', item: 'search', amount: 0.008, customer: 'cus_1' })
    await client.flush()
    expect(events()[0]).toMatchObject({
      event: '$cost',
      properties: {
        $cost_provider: 'Tavily',
        $cost_item: 'search',
        $cost_amount: 0.008,
        $customer: 'cus_1',
      },
    })
  })

  it('lists the surveys of each answer, and gives the one due on a screen once', async () => {
    const answer = {
      accepted: 1,
      surveys: [
        {
          id: 's-later',
          kind: 'nps',
          question: 'Recommend us?',
          after_days: 7,
          options: [],
          page: null,
        },
        {
          id: 's-plans',
          kind: 'choice',
          question: 'Why this plan?',
          after_days: 0,
          options: ['Price', 'Features'],
          page: '/plans*',
        },
        {
          id: 's-box',
          kind: 'feedback',
          question: 'Ideas?',
          after_days: 0,
          options: [],
          page: null,
        },
      ],
    }
    const calls: { body: { events: { event: string; properties: Record<string, unknown> }[] } }[] =
      []
    const send = (async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify(answer), { status: 202 })
    }) as unknown as typeof fetch
    const storage = memoryStorage()
    const { runtime } = fakeRuntime()
    const client = new OctadashClient(
      {
        key: 'pk_test',
        host: 'https://ingest.example.com',
        fetch: send,
        storage,
        captureLifecycle: false,
      },
      runtime,
    )
    let changed = 0
    client.onSurveys(() => {
      changed++
    })
    expect(client.dueSurvey('Plans')).toBeNull()
    client.screen('Home')
    await client.flush()
    expect(changed).toBe(1)
    expect(client.surveys().map((s) => s.id)).toEqual(['s-later', 's-box'])
    // NPS waits 7 days after the first launch; the feedback box is never due.
    expect(client.dueSurvey()).toBeNull()
    client.screen('Plans')
    const due = client.dueSurvey()
    expect(due).toMatchObject({ id: 's-plans', options: ['Price', 'Features'], page: '/plans*' })
    if (due) {
      client.surveyShown(due)
      client.surveySent(due, 'Price', '  ')
    }
    expect(client.dueSurvey()).toBeNull()
    await client.flush()
    const sent = calls.flatMap((c) => c.body.events).filter((e) => e.event.startsWith('survey'))
    expect(
      sent.map((e) => [e.event, e.properties.$survey_id, e.properties.$survey_response]),
    ).toEqual([
      ['survey shown', 's-plans', undefined],
      ['survey sent', 's-plans', 'Price'],
    ])
    expect(sent[1]?.properties).not.toHaveProperty('$survey_response_1')
    // The next launch remembers what was asked and the list.
    const again = new OctadashClient(
      {
        key: 'pk_test',
        host: 'https://ingest.example.com',
        fetch: send,
        storage,
        captureLifecycle: false,
      },
      runtime,
    )
    await again.loaded
    expect(again.surveys('/plans/team').map((s) => s.id)).toContain('s-plans')
    expect(again.dueSurvey('/plans')).toBeNull()
  })

  it('matches a page against a screen name or path', () => {
    expect(surveyPageMatches('/settings', 'Settings')).toBe(true)
    expect(surveyPageMatches('/settings/*', '/settings/profile')).toBe(true)
    expect(surveyPageMatches('/settings', '/settings/profile')).toBe(false)
    expect(surveyPageMatches(null, 'Anything')).toBe(true)
  })
})
