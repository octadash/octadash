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
export { type EnsuredRequests, ensureRequests } from './requests'
export * from './types'
export { appStoreConnect }

/** App stores whose reports Octadash reads. */
export const STORE_PLATFORMS: StorePlatform[] = [appStoreConnect]

export function storePlatform(id: string): StorePlatform | undefined {
  return STORE_PLATFORMS.find((p) => p.id === id)
}
