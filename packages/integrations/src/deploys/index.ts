import { github } from './github'
import type { DeployPlatform } from './types'
import { vercel } from './vercel'

export { DeployHookBodyError } from './shared'
export * from './types'
export { github, vercel }

/** Platforms that tell Octadash about deploys by webhook. */
export const DEPLOY_PLATFORMS: DeployPlatform[] = [github, vercel]

export function deployPlatform(id: string): DeployPlatform | undefined {
  return DEPLOY_PLATFORMS.find((p) => p.id === id)
}
