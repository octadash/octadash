import { appStoreConnect } from './app-store-connect'
import type { StorePlatform } from './types'

export {
  appStoreToken,
  parseTable,
  pemOf,
  readReport,
  readsAsKey,
  STORE_METRICS,
} from './app-store-connect'
export {
  accountApps,
  bucketOf,
  decodeReport,
  type GooglePlay,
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
export * from './types'
export { appStoreConnect }

/** App stores whose reports Octadash reads. */
export const STORE_PLATFORMS: StorePlatform[] = [appStoreConnect]

export function storePlatform(id: string): StorePlatform | undefined {
  return STORE_PLATFORMS.find((p) => p.id === id)
}

/** Every app store integration: App Store Connect and Google Play. */
export const STORE_INTEGRATIONS = ['app-store-connect', 'google-play'] as const

export function isStoreIntegration(id: string): boolean {
  return (STORE_INTEGRATIONS as readonly string[]).includes(id)
}
