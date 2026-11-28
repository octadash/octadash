import { anthropic } from './anthropic'
import { openai } from './openai'
import { openrouter } from './openrouter'
import type { CostProvider } from './types'

export * from './ai-prices'
export { anthropicCosts } from './anthropic'
export { openaiCosts } from './openai'
export { openrouterCosts, openrouterRest } from './openrouter'
export * from './split'
export * from './types'
export { anthropic, openai, openrouter }

/** Providers Costs reads from, in the order the form shows them. Fixed bills need no provider. */
export const COST_PROVIDERS: CostProvider[] = [openai, anthropic, openrouter]

export function costProvider(id: string): CostProvider | undefined {
  return COST_PROVIDERS.find((p) => p.id === id)
}
