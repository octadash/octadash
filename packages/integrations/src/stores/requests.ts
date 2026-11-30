import type { IntegrationContext } from '../types'
import type { StoreConfig, StorePlatform, StoreReportRequest } from './types'

export interface EnsuredRequests {
  ongoing: StoreReportRequest | null
  snapshot: StoreReportRequest | null
  /** Why a request could not be made (a key without Admin), or null. */
  error: string | null
}

/**
 * The two requests an app needs: ONGOING (every day from now on) and
 * ONE_TIME_SNAPSHOT (the past, once). Ones already made, by Octadash or
 * anyone else with the team's keys, are used instead of asking again; an
 * ONGOING the store stopped for lack of reads is replaced. Apple allows one
 * snapshot a month, so a refused snapshot never blocks the daily reports.
 */
export async function ensureRequests(
  platform: StorePlatform,
  config: StoreConfig,
  ctx: IntegrationContext,
  appId: string,
): Promise<EnsuredRequests> {
  const known = await platform.requests(config, ctx, appId)
  let ongoing = known.find((r) => r.access === 'ONGOING' && !r.stopped) ?? null
  let snapshot = known.find((r) => r.access === 'ONE_TIME_SNAPSHOT') ?? null
  let error: string | null = null
  if (!ongoing) {
    try {
      ongoing = await platform.request(config, ctx, appId, 'ONGOING')
    } catch (err) {
      error = (err as Error).message
    }
  }
  if (!snapshot && !error) {
    try {
      snapshot = await platform.request(config, ctx, appId, 'ONE_TIME_SNAPSHOT')
    } catch (err) {
      // Without the past the daily reports still come; say why only when nothing else will.
      if (!ongoing) error = (err as Error).message
    }
  }
  return { ongoing, snapshot, error }
}
