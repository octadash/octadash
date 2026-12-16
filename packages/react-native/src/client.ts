import { debugIdsOf, parseStack } from './stack'

/** This package's version, sent with each event and error; a test keeps it equal to package.json. */
export const VERSION = '0.3.0'

/** Where the queue and the ids are kept between launches: AsyncStorage, MMKV, expo-secure-store... */
export interface OctadashStorage {
  getItem(key: string): Promise<string | null> | string | null | undefined
  setItem(key: string, value: string): Promise<void> | void
}

export interface OctadashOptions {
  /** The source's key, from Set up in the panel. Empty turns the client off. */
  key: string | undefined | null
  /** The ingest's public address, such as https://ingest.example.com. */
  host: string
  /**
   * Keeps what was not sent yet (offline, app closed) and the install id
   * between launches. Without it nothing survives a restart: each launch is a
   * new visitor and what was waiting is lost.
   */
  storage?: OctadashStorage
  /** The version people see, such as "1.4.0" (expo-application's nativeApplicationVersion). */
  appVersion?: string | null
  /** The build number, such as "42" (nativeBuildVersion). */
  appBuild?: string | null
  /** The bundle id or package name, such as "com.example.app" (applicationId). */
  appId?: string | null
  /**
   * The release errors start in, matching the source map upload. "<appId>@<appVersion>+<appBuild>"
   * by default, as the Sentry and Expo plugins upload it.
   */
  release?: string
  /** The dist the source maps were uploaded with; the build number by default. */
  dist?: string
  /** "production" by default ("development" in a dev build). */
  environment?: string
  /**
   * Where the person acted, sent as the `client` property of every event: "ios" or
   * "android" by default (Platform.OS). A `client` in an event's properties wins.
   */
  client?: string
  /** Report uncaught errors and unhandled promise rejections. true by default. */
  captureErrors?: boolean
  /** Send $app_installed, $app_updated, $app_opened and $app_backgrounded. true by default. */
  captureLifecycle?: boolean
  /** Minutes in the background after which a new session starts. 30 by default. */
  sessionTimeout?: number
  /** How long events wait to be sent together, in milliseconds. 10000 by default. */
  flushInterval?: number
  /** Events that make a batch go at once. 20 by default. */
  flushAt?: number
  /** Most items kept while offline; the oldest go first. 1000 by default. */
  maxQueue?: number
  /** For tests and other runtimes. */
  fetch?: typeof fetch
}

export interface TrackOptions {
  properties?: Record<string, unknown>
  timestamp?: Date
}

/** One use your app paid a provider for, for Costs: a map load, an API request. */
export interface CostOptions {
  provider: string
  item?: string
  quantity?: number
  unit?: string
  amount?: number
  unitPrice?: number
  currency?: string
  customer?: string
  customerName?: string
  properties?: Record<string, unknown>
  timestamp?: Date
}

export interface Breadcrumb {
  category?: string
  message?: string
  data?: Record<string, unknown>
  level?: 'fatal' | 'error' | 'warning' | 'info' | 'debug'
}

/**
 * An in-app survey made in the panel (Product usage › Surveys). The SDK draws
 * nothing: your app shows it its own way and reports what happened with
 * `surveyShown`, `surveyDismissed` and `surveySent`.
 */
export interface OctadashSurvey {
  id: string
  /** nps: 0 to 10. csat: 1 to 5. choice: one of `options`. feedback: free text, any time. */
  kind: 'nps' | 'csat' | 'choice' | 'feedback'
  question: string
  /** The options of a choice, in order. */
  options: string[]
  /** Only on this screen, such as /settings or /settings/* (* is any part); null for every screen. */
  page: string | null
  /** Asked only this many days after the app's first launch. */
  afterDays: number
}

/** Breadcrumbs kept for the next error. */
const MAX_BREADCRUMBS = 30

export interface CaptureOptions {
  tags?: Record<string, string>
  extra?: Record<string, unknown>
  /** false for an error that reached the global handler. true by default (you caught it). */
  handled?: boolean
  level?: 'fatal' | 'error' | 'warning' | 'info'
}

/** What the device says about itself, read once at start. */
export interface DeviceInfo {
  os: string
  osVersion: string
  deviceType: 'mobile' | 'tablet' | 'desktop' | ''
  model?: string
  manufacturer?: string
  screenWidth?: number
  screenHeight?: number
  locale?: string
  timeZone?: string
}

/** The parts of React Native the client uses, so tests and other runtimes can give their own. */
export interface Runtime {
  device(): DeviceInfo
  /** Calls back with true when the app comes to the front, false when it leaves. */
  onAppState(listener: (active: boolean) => void): void
  /** Hooks uncaught errors; `report` resolves when the error is safe (sent or stored). */
  onUncaught(report: (error: unknown, fatal: boolean) => Promise<void>): void
  /** `globalThis._sentryDebugIds`, when the bundle has one. */
  debugIds(): unknown
  isDev: boolean
}

type Item = { kind: 'event' | 'error'; body: Record<string, unknown>; tries: number }

const BATCH = 100
const ERRORS_PER_REQUEST = 50
const TIMEOUT_MS = 10_000
/** A refusal for good (a bad key) drops the batch; anything else waits and tries again. */
const MAX_TRIES = 50
const MAX_BACKOFF_MS = 5 * 60_000
const READY_TIMEOUT_MS = 3_000
const STORE = {
  visitor: '@octadash:visitor',
  person: '@octadash:person',
  version: '@octadash:app-version',
  queue: '@octadash:queue',
  surveys: '@octadash:surveys',
} as const

/** What the surveys need between launches: the first launch, the surveys asked, the last list. */
interface SurveyState {
  first: number
  asked: string[]
  list: OctadashSurvey[]
}

/** Whether a survey's page matches a screen: the whole name, `*` for any part, a / in front. */
export function surveyPageMatches(page: string | null, screen: string): boolean {
  if (!page) return true
  const path = screen.startsWith('/') ? screen : `/${screen}`
  const pattern = page
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${pattern}$`, 'i').test(path)
}

/** The surveys of an ingest answer, as the app sees them; null when it holds none. */
function surveysOf(answer: unknown): OctadashSurvey[] | null {
  const list = (answer as { surveys?: unknown } | null)?.surveys
  if (!Array.isArray(list)) return null
  return list.flatMap((raw): OctadashSurvey[] => {
    const s = raw as Record<string, unknown>
    if (typeof s?.id !== 'string' || typeof s.question !== 'string') return []
    if (!['nps', 'csat', 'choice', 'feedback'].includes(String(s.kind))) return []
    return [
      {
        id: s.id,
        kind: s.kind as OctadashSurvey['kind'],
        question: s.question,
        options: Array.isArray(s.options) ? s.options.map(String) : [],
        page: typeof s.page === 'string' ? s.page : null,
        afterDays: Number(s.after_days ?? s.afterDays ?? 0) || 0,
      },
    ]
  })
}

/** 32 hex characters, from the device's random source when there is one. */
export function randomId(): string {
  const bytes = new Uint8Array(16)
  const crypto = (globalThis as { crypto?: { getRandomValues?(a: Uint8Array): Uint8Array } }).crypto
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function asError(value: unknown): Error {
  if (value instanceof Error) return value
  if (typeof value === 'string') return new Error(value)
  try {
    return new Error(JSON.stringify(value))
  } catch {
    return new Error(String(value))
  }
}

function clean<T extends Record<string, unknown>>(input: T): T {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input))
    if (v !== undefined && v !== null && v !== '') out[k] = v
  return out as T
}

export class OctadashClient {
  private readonly key: string
  private readonly host: string
  private readonly send: typeof fetch
  private readonly storage?: OctadashStorage
  private readonly runtime: Runtime
  private readonly options: OctadashOptions
  private readonly device: DeviceInfo
  private queue: Item[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private sending: Promise<void> | null = null
  private ready = false
  private readonly waiting: (() => void)[] = []
  private visitorId = randomId()
  private person = ''
  private sessionId = randomId()
  private leftAt = 0
  private lastScreen = ''
  private debugIds: Map<string, string> | null = null
  private crumbs: (Breadcrumb & { timestamp: number })[] = []
  private readonly startedAt = new Date()
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private surveyState: SurveyState = { first: Date.now(), asked: [], list: [] }
  private readonly surveyListeners = new Set<() => void>()
  /** Resolves when the ids and the waiting queue were read from storage. */
  readonly loaded: Promise<void>

  constructor(options: OctadashOptions, runtime: Runtime) {
    this.options = options
    this.runtime = runtime
    this.key = options.key?.trim() ?? ''
    this.host = options.host.replace(/\/+$/, '')
    this.send = options.fetch ?? fetch
    this.storage = options.storage
    const none: DeviceInfo = { os: '', osVersion: '', deviceType: '' }
    this.device = this.enabled ? safe(() => runtime.device(), none) : none
    this.loaded = this.enabled ? this.load() : Promise.resolve()
    if (!this.enabled) return
    runtime.onAppState((active) => this.appState(active))
    if (options.captureErrors !== false) {
      runtime.onUncaught(async (error, fatal) => {
        this.captureException(error, { handled: false, level: fatal ? 'fatal' : 'error' })
        await this.flush(2_000)
      })
    }
  }

  /** False without a key: every call is then a no-op, so local runs send nothing. */
  get enabled(): boolean {
    return this.key !== ''
  }

  /** The id of this install: the visitor in Traffic until `identify`. */
  get installId(): string {
    return this.visitorId
  }

  /** Something a person did, for Product usage. */
  track(event: string, options: TrackOptions = {}): void {
    if (!this.enabled || !event) return
    const at = options.timestamp ?? new Date()
    if (event === '$screen') {
      const name = options.properties?.$screen_name
      this.addBreadcrumb({ category: 'navigation', message: typeof name === 'string' ? name : '' })
    } else if (!event.startsWith('$')) this.addBreadcrumb({ category: 'event', message: event })
    this.whenReady(() => {
      this.push('event', {
        event,
        distinct_id: this.person || undefined,
        session_id: this.sessionId,
        timestamp: at.toISOString(),
        properties: { ...this.context(), ...options.properties },
      })
    })
  }

  /** A screen the person opened: a view in Traffic, as a page view is on a site. */
  screen(name: string | null | undefined, properties?: Record<string, unknown>): void {
    if (!name || name === this.lastScreen) return
    this.lastScreen = name
    this.track('$screen', { properties: { ...properties, $screen_name: name } })
  }

  /** Ties what follows to your user id (Octadash keeps only a hash). Call it at login. */
  identify(userId: string | number | null | undefined): void {
    if (!this.enabled) return
    const id = userId === null || userId === undefined ? '' : String(userId)
    this.whenReady(() => {
      if (id === this.person) return
      this.person = id
      void this.write(STORE.person, id)
    })
  }

  /** At logout: forgets the user and starts a new install id and session. */
  reset(): void {
    if (!this.enabled) return
    this.whenReady(() => {
      this.person = ''
      this.visitorId = randomId()
      this.sessionId = randomId()
      this.lastScreen = ''
      void this.write(STORE.person, '')
      void this.write(STORE.visitor, this.visitorId)
    })
  }

  /** What one use cost, for Costs and cost per customer: a `$cost` event. */
  cost(options: CostOptions): void {
    if (!options?.provider) return
    this.track('$cost', {
      timestamp: options.timestamp,
      properties: clean({
        ...options.properties,
        $cost_provider: options.provider,
        $cost_item: options.item,
        $cost_quantity: options.quantity,
        $cost_unit: options.unit,
        $cost_amount: options.amount,
        $cost_unit_price: options.unitPrice,
        $cost_currency: options.currency,
        $customer: options.customer,
        $customer_name: options.customerName,
      }),
    })
  }

  /**
   * Something that happened, sent with the next errors: the last 30. Screens
   * and events are added on their own.
   */
  addBreadcrumb(crumb: Breadcrumb): void {
    if (!this.enabled || !crumb || !(crumb.message || crumb.category)) return
    let data: Record<string, unknown> | undefined
    try {
      data = crumb.data && JSON.parse(JSON.stringify(crumb.data))
    } catch {
      data = undefined
    }
    this.crumbs.push(
      clean({
        timestamp: Date.now() / 1000,
        category: (crumb.category ?? 'custom').slice(0, 100),
        message: (crumb.message ?? '').slice(0, 500),
        data,
        level: crumb.level ?? 'info',
      }) as Breadcrumb & { timestamp: number },
    )
    if (this.crumbs.length > MAX_BREADCRUMBS) this.crumbs.shift()
  }

  /** An error for Errors. Returns its event id. */
  captureException(error: unknown, options: CaptureOptions = {}): string {
    const id = randomId()
    if (!this.enabled) return id
    const err = asError(error)
    const at = Date.now() / 1000
    const values = this.exceptions(err, options.handled ?? true)
    const ids = this.bundleIds()
    const images = [
      ...new Set(values.flatMap((v) => v.stacktrace.frames.map((f) => f.abs_path))),
    ].flatMap((path) => {
      const debugId = ids.get(path)
      return debugId ? [{ type: 'sourcemap', code_file: path, debug_id: debugId }] : []
    })
    const d = this.device
    const app = this.app()
    const breadcrumbs = this.crumbs.slice()
    this.addBreadcrumb({
      category: 'error',
      message: `${err.name}: ${err.message}`.slice(0, 200),
      level: 'error',
    })
    const send = () =>
      this.push('error', {
        event_id: id,
        timestamp: at,
        platform: 'javascript',
        level: options.level ?? 'error',
        release: app.release,
        dist: app.dist,
        environment:
          this.options.environment ?? (this.runtime.isDev ? 'development' : 'production'),
        sdk: { name: 'octadash.react-native', version: VERSION },
        user: this.person ? { id: this.person } : undefined,
        tags: options.tags,
        extra: { ...options.extra, session_id: this.sessionId },
        contexts: {
          os: clean({ name: d.os, version: d.osVersion }),
          device: clean({ model: d.model, manufacturer: d.manufacturer, family: d.deviceType }),
          app: clean({
            app_version: this.options.appVersion ?? undefined,
            app_build: this.options.appBuild ?? undefined,
            app_identifier: this.options.appId ?? undefined,
          }),
        },
        exception: { values },
        ...(breadcrumbs.length > 0 ? { breadcrumbs: { values: breadcrumbs } } : {}),
        ...(images.length > 0 ? { debug_meta: { images } } : {}),
      })
    // An uncaught error goes at once, even before the storage is read: it may end the app.
    if (this.ready || options.handled === false) send()
    else this.whenReady(send)
    return id
  }

  /** Sends what is queued, waiting at most `timeoutMs`. */
  /**
   * The surveys made in the panel that apply on this screen (the last one sent
   * with `screen` by default) and to this person, as the ingest last listed
   * them: the list comes back with each batch of events.
   */
  surveys(screen: string = this.lastScreen): OctadashSurvey[] {
    return this.surveyState.list.filter((s) => surveyPageMatches(s.page, screen || '/'))
  }

  /**
   * The survey to ask now, or null: an NPS, CSAT or choice for this screen,
   * never asked on this install, past its days after the first launch. Call it
   * when a screen opens; show it, then call `surveyShown`.
   */
  dueSurvey(screen: string = this.lastScreen): OctadashSurvey | null {
    const { first, asked } = this.surveyState
    const now = Date.now()
    return (
      this.surveys(screen).find(
        (s) =>
          s.kind !== 'feedback' && !asked.includes(s.id) && now - first >= s.afterDays * 86_400_000,
      ) ?? null
    )
  }

  /** Calls back when the list of surveys changes; returns the function that stops it. */
  onSurveys(listener: () => void): () => void {
    this.surveyListeners.add(listener)
    return () => this.surveyListeners.delete(listener)
  }

  /** You showed a survey: it counts as asked on this install, and `survey shown` is sent. */
  surveyShown(survey: Pick<OctadashSurvey, 'id' | 'kind'>): void {
    if (!this.enabled) return
    if (survey.kind !== 'feedback' && !this.surveyState.asked.includes(survey.id)) {
      this.surveyState.asked.push(survey.id)
      void this.saveSurveys()
    }
    this.track('survey shown', { properties: { $survey_id: survey.id } })
  }

  /** The person closed it without answering. */
  surveyDismissed(survey: Pick<OctadashSurvey, 'id'>): void {
    this.track('survey dismissed', { properties: { $survey_id: survey.id } })
  }

  /**
   * The answer: the score (nps, csat), the option chosen (choice) or the text
   * (feedback), and for a score an optional comment.
   */
  surveySent(
    survey: Pick<OctadashSurvey, 'id'>,
    response: number | string,
    comment?: string,
  ): void {
    const properties: Record<string, unknown> = {
      $survey_id: survey.id,
      $survey_response: response,
    }
    if (comment?.trim()) properties.$survey_response_1 = comment.trim()
    this.track('survey sent', { properties })
  }

  private surveysAnswered(answer: unknown) {
    const list = surveysOf(answer)
    if (!list) return
    const before = JSON.stringify(this.surveyState.list)
    if (JSON.stringify(list) === before) return
    this.surveyState.list = list
    void this.saveSurveys()
    for (const listener of this.surveyListeners) safe(listener, undefined)
  }

  private saveSurveys() {
    return this.write(STORE.surveys, JSON.stringify(this.surveyState))
  }

  async flush(timeoutMs = 10_000): Promise<void> {
    if (!this.enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      this.flushNow(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      }),
    ])
    clearTimeout(timer)
  }

  private async flushNow(): Promise<void> {
    await this.loaded
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    while (this.sending) await this.sending
    if (this.queue.length === 0) return
    this.sending = this.drain().finally(() => {
      this.sending = null
    })
    await this.sending
  }

  private context(): Record<string, unknown> {
    const d = this.device
    return clean({
      $lib: 'octadash-react-native',
      $lib_version: VERSION,
      client: this.options.client || d.os.toLowerCase() || undefined,
      $os: d.os,
      $os_version: d.osVersion,
      $device_type: d.deviceType,
      $device_model: d.model,
      $device_manufacturer: d.manufacturer,
      $screen_width: d.screenWidth,
      $screen_height: d.screenHeight,
      $locale: d.locale,
      $timezone: d.timeZone,
      $app_version: this.options.appVersion ?? undefined,
      $app_build: this.options.appBuild ?? undefined,
      $app_namespace: this.options.appId ?? undefined,
      $visitor_id: this.visitorId,
    })
  }

  private app() {
    const o = this.options
    const version = o.appVersion ?? ''
    const build = o.appBuild ?? ''
    const release =
      o.release ??
      (version ? `${o.appId ? `${o.appId}@` : ''}${version}${build ? `+${build}` : ''}` : undefined)
    return { release, dist: o.dist ?? (build || undefined) }
  }

  private bundleIds(): Map<string, string> {
    if (!this.debugIds) this.debugIds = debugIdsOf(safe(() => this.runtime.debugIds(), undefined))
    return this.debugIds
  }

  /** The chain of causes, outermost last, as Sentry lists exceptions. */
  private exceptions(error: Error, handled: boolean) {
    const chain: Error[] = []
    let current: unknown = error
    while (current instanceof Error && chain.length < 5 && !chain.includes(current)) {
      chain.push(current)
      current = (current as { cause?: unknown }).cause
    }
    return chain.reverse().map((e) => ({
      type: e.name || 'Error',
      value: e.message,
      mechanism: { type: handled ? 'generic' : 'onerror', handled },
      stacktrace: { frames: parseStack(e.stack) },
    }))
  }

  private appState(active: boolean) {
    const now = Date.now()
    if (!active) {
      if (this.leftAt === 0) {
        this.leftAt = now
        if (this.options.captureLifecycle !== false) this.track('$app_backgrounded')
        void this.flush()
      }
      return
    }
    if (this.leftAt === 0) return
    const timeout = (this.options.sessionTimeout ?? 30) * 60_000
    if (now - this.leftAt > timeout) {
      this.sessionId = randomId()
      this.lastScreen = ''
    }
    this.leftAt = 0
    if (this.options.captureLifecycle !== false) {
      this.track('$app_opened', { properties: { from_background: true } })
    }
  }

  private whenReady(fn: () => void) {
    if (this.ready) fn()
    else this.waiting.push(fn)
  }

  private async load() {
    const read = async (name: string) => {
      try {
        return (await this.storage?.getItem(name)) ?? null
      } catch {
        return null
      }
    }
    const reading = (async () => {
      if (!this.storage) return null
      const [visitor, person, version, queued, surveys] = await Promise.all([
        read(STORE.visitor),
        read(STORE.person),
        read(STORE.version),
        read(STORE.queue),
        read(STORE.surveys),
      ])
      return { visitor, person, version, queued, surveys }
    })()
    const stored = await Promise.race([
      reading,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), READY_TIMEOUT_MS)),
    ])
    const firstLaunch = Boolean(this.storage) && !stored?.visitor
    if (stored?.visitor && /^[0-9a-f]{32}$/.test(stored.visitor)) this.visitorId = stored.visitor
    if (stored?.person) this.person = stored.person
    if (stored?.queued) {
      try {
        const items = JSON.parse(stored.queued) as Item[]
        if (Array.isArray(items)) this.queue = [...items.filter((i) => i?.body), ...this.queue]
      } catch {
        // A queue that does not parse is lost, never the app.
      }
    }
    if (stored?.surveys) {
      try {
        const kept = JSON.parse(stored.surveys) as Partial<SurveyState>
        this.surveyState = {
          first: Number(kept.first) || this.surveyState.first,
          asked: Array.isArray(kept.asked) ? kept.asked.map(String) : [],
          list: surveysOf({ surveys: kept.list }) ?? [],
        }
      } catch {
        // Unreadable: surveys start over, nothing else does.
      }
    } else void this.saveSurveys()
    this.ready = true
    if (firstLaunch) void this.write(STORE.visitor, this.visitorId)
    const version = this.options.appVersion ?? ''
    // The launch comes first, at the time the app started, then what was called meanwhile.
    if (this.options.captureLifecycle !== false) {
      const timestamp = this.startedAt
      if (firstLaunch) this.track('$app_installed', { timestamp, properties: { version } })
      else if (stored && version && stored.version && stored.version !== version) {
        this.track('$app_updated', {
          timestamp,
          properties: { version, previous_version: stored.version },
        })
      }
      this.track('$app_opened', { timestamp, properties: { from_background: false } })
    }
    for (const fn of this.waiting.splice(0)) fn()
    if (version && stored?.version !== version) void this.write(STORE.version, version)
    if (this.queue.length > 0) this.schedule(1_000)
  }

  private push(kind: Item['kind'], body: Record<string, unknown>) {
    const max = this.options.maxQueue ?? 1_000
    this.queue.push({ kind, body, tries: 0 })
    if (this.queue.length > max) this.queue.splice(0, this.queue.length - max)
    this.save(kind === 'error' ? 0 : 500)
    const events = this.queue.filter((i) => i.kind === 'event').length
    const soon = kind === 'error' || events >= (this.options.flushAt ?? 20)
    this.schedule(soon ? 100 : (this.options.flushInterval ?? 10_000))
  }

  private schedule(ms: number) {
    if (this.timer) {
      if (ms > 1_000) return
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flushNow()
    }, ms)
  }

  /** Writes the queue to storage, so a closed app or a crash loses nothing. */
  private save(ms: number) {
    if (!this.storage) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    const write = () => {
      this.saveTimer = undefined
      void this.write(STORE.queue, JSON.stringify(this.queue))
    }
    if (ms === 0) write()
    else this.saveTimer = setTimeout(write, ms)
  }

  private async write(name: string, value: string) {
    try {
      await this.storage?.setItem(name, value)
    } catch {
      // Full or broken storage: the data stays in memory.
    }
  }

  private async drain() {
    const retry: Item[] = []
    while (this.queue.length > 0) {
      const events = this.take('event', BATCH)
      const errors = this.take('error', ERRORS_PER_REQUEST)
      const [eventsOk, errorsOk] = await Promise.all([
        events.length > 0
          ? this.post('/o/v1/events', { events: events.map((i) => i.body) }, (answer) =>
              this.surveysAnswered(answer),
            )
          : true,
        errors.length > 0
          ? this.post('/o/v1/errors', { key: this.key, events: errors.map((i) => i.body) })
          : true,
      ])
      if (!eventsOk) retry.push(...events)
      if (!errorsOk) retry.push(...errors)
      // Offline: the rest waits too, no point trying each batch now.
      if (!eventsOk || !errorsOk) {
        retry.push(...this.queue.splice(0))
        break
      }
    }
    const again = retry.filter((item) => ++item.tries < MAX_TRIES)
    this.queue.unshift(...again)
    this.save(0)
    if (again.length > 0) {
      const tries = Math.min(...again.map((i) => i.tries))
      this.schedule(Math.min(MAX_BACKOFF_MS, 2_000 * 2 ** tries))
    }
  }

  private take(kind: Item['kind'], max: number): Item[] {
    const taken: Item[] = []
    const rest: Item[] = []
    for (const item of this.queue) {
      if (item.kind === kind && taken.length < max) taken.push(item)
      else rest.push(item)
    }
    this.queue = rest
    return taken
  }

  /** true when done with the batch: sent, or refused for good (a bad key, a bad body). */
  private async post(
    path: string,
    body: unknown,
    answered?: (answer: unknown) => void,
  ): Promise<boolean> {
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = setTimeout(() => controller?.abort(), TIMEOUT_MS)
    try {
      const response = await this.send(`${this.host}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-octadash-key': this.key },
        body: JSON.stringify(body),
        signal: controller?.signal,
      })
      if (answered && response.ok) answered(await response.json().catch(() => null))
      return !(response.status === 429 || response.status >= 500)
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}
