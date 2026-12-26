import { appStoreConnect } from './app-store-connect'
import type { StorePlatform } from './types'

export {
  appStoreToken,
  isVendorNumber,
  parseTable,
  pemOf,
  readReport,
  readSalesReport,
  readsAsKey,
  STORE_METRICS,
} from './app-store-connect'
export {
  accountApps,
  bucketOf,
  decodeReport,
  type GooglePlay,
  googleAccessToken,
  googleAssertion,
  googleError,
  googlePlay,
  ISSUES_REPORT,
  PACKAGE,
  type PlayApp,
  type PlayConfig,
  type PlayFile,
  type PlayKind,
  packagesOf,
  playFileOf,
  readIssues,
  readPlayReport,
  readVitalsRows,
  type ServiceAccount,
  serviceAccountOf,
  VITALS,
  type VitalsSet,
} from './google-play'
export { type EnsuredRequests, ensureRequests } from './requests'
export {
  readDays,
  readSplit,
  SEARCH_REPORTS,
  SEARCH_ROWS_PER_DAY,
  type SearchConsole,
  type SearchConsoleConfig,
  type SearchReport,
  type SearchSite,
  searchConsole,
  searchConsoleError,
  siteName,
} from './search-console'
export * from './types'
export { appStoreConnect }

/** App stores whose reports Octadash reads. */
export const STORE_PLATFORMS: StorePlatform[] = [appStoreConnect]

export function storePlatform(id: string): StorePlatform | undefined {
  return STORE_PLATFORMS.find((p) => p.id === id)
}

/**
 * Every integration kept as an account with items in store_app and rows in
 * store_rows: App Store Connect and Google Play (apps), Search Console (sites).
 */
export const STORE_INTEGRATIONS = ['app-store-connect', 'google-play', 'search-console'] as const

export function isStoreIntegration(id: string): boolean {
  return (STORE_INTEGRATIONS as readonly string[]).includes(id)
}
