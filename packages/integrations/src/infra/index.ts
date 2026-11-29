import { coolify } from './coolify'
import type { InfraPlatform } from './types'

export { coolifyBase, coolifyDeploy, coolifyResource, coolifyStatus } from './coolify'
export * from './types'
export { coolify }

/** Platforms whose containers Octadash watches. */
export const INFRA_PLATFORMS: InfraPlatform[] = [coolify]

export function infraPlatform(id: string): InfraPlatform | undefined {
  return INFRA_PLATFORMS.find((p) => p.id === id)
}
