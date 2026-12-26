import type { IntegrationContext, LocalizedText, SetupGuide, TestResult } from '../types'

/**
 * App stores: where people find, download and open a product's apps. One
 * account (an App Store Connect team) serves many products; each product
 * takes its apps. The store makes reports a day or two late, so Octadash
 * reads them a few times a day and keeps every row it downloads.
 */

export interface StoreConfig {
  /** App Store Connect: the Issuer ID of the team's keys (a UUID). */
  issuerId: string
  /** The key's id, ten characters. */
  keyId: string
  /** The private key (.p8) as PEM text. */
  privateKey: string
}

/** One app of the account. */
export interface StoreApp {
  /** The store's id for it (Apple ID: "1234567890"). */
  id: string
  name: string
  bundleId: string
  sku: string
}

export type StoreAccess = 'ONGOING' | 'ONE_TIME_SNAPSHOT'

/** What Octadash asked the store to make for an app: every day from now on, or the past once. */
export interface StoreReportRequest {
  id: string
  access: StoreAccess
  /** The store stopped making it because nobody read it for a long time; a new one is needed. */
  stopped: boolean
}

/** One report the store makes for a request ("App Sessions Standard"). */
export interface StoreReport {
  id: string
  name: string
  /** APP_STORE_ENGAGEMENT, APP_STORE_COMMERCE, APP_USAGE... */
  category: string
}

/** One delivery of a report: new days, and sometimes past days again (the newest wins). */
export interface StoreInstance {
  id: string
  granularity: string
  /** "2026-11-30": when the store made it. */
  processingDate: string
}

/** One file of an instance. The address works for a few minutes. */
export interface StoreSegment {
  id: string
  url: string
  /** md5 of the file, hex. */
  checksum: string
  sizeInBytes: number
}

/** One row of a report file, as it came: the numbers apart, every other column kept as text. */
export interface StoreRow {
  /** The Date column: the day the events happened. */
  date: string
  dims: Record<string, string>
  metrics: Record<string, number>
}

/**
 * A store Octadash reads. Read-only, except for asking the store to start
 * making reports, which is how its API works (and which needs an Admin key).
 */
export interface StorePlatform {
  /** Stored in the database; never renamed. */
  id: 'app-store-connect'
  name: string
  /** What the key must be, for the "i" next to it. */
  keyHelp: LocalizedText
  /** Where the key is made and how. */
  keyGuide: SetupGuide
  /** Report categories read; the other categories are not downloaded. */
  categories: readonly string[]
  check(config: StoreConfig, ctx: IntegrationContext): Promise<TestResult>
  apps(config: StoreConfig, ctx: IntegrationContext): Promise<StoreApp[]>
  requests(
    config: StoreConfig,
    ctx: IntegrationContext,
    appId: string,
  ): Promise<StoreReportRequest[]>
  /** Asks the store to start making reports for an app. */
  request(
    config: StoreConfig,
    ctx: IntegrationContext,
    appId: string,
    access: StoreAccess,
  ): Promise<StoreReportRequest>
  reports(config: StoreConfig, ctx: IntegrationContext, requestId: string): Promise<StoreReport[]>
  /** The daily instances of a report the store still keeps (35 days for ONGOING). */
  instances(
    config: StoreConfig,
    ctx: IntegrationContext,
    reportId: string,
  ): Promise<StoreInstance[]>
  /**
   * One day of sales of every app of the vendor ("2026-12-21"): no rows when
   * nothing was sold, null when the store has not made that day yet.
   */
  salesDay(
    config: StoreConfig,
    ctx: IntegrationContext,
    vendorNumber: string,
    day: string,
  ): Promise<StoreRow[] | null>
  segments(
    config: StoreConfig,
    ctx: IntegrationContext,
    instanceId: string,
  ): Promise<StoreSegment[]>
  /** Downloads one file, checks its size and checksum, and reads its rows. */
  download(segment: StoreSegment, ctx: IntegrationContext): Promise<StoreRow[]>
}

export class StoreApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'StoreApiError'
  }
}
