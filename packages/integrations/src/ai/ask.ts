import { aiCostMicros, aiPrice } from '../costs/ai-prices'

/** The AI providers an organization can bring its own key for. */
export const AI_PROVIDERS = ['openai', 'anthropic', 'openrouter'] as const
export type AiProvider = (typeof AI_PROVIDERS)[number]

/** What each provider runs when the person does not name a model. */
export const DEFAULT_MODELS: Record<AiProvider, string> = {
  openai: 'gpt-6.2-sol',
  anthropic: 'claude-opus-5-5',
  openrouter: 'anthropic/claude-opus-5.5',
}

export interface AskInput {
  provider: AiProvider
  model: string
  key: string
  /** The rules: who the model is and what it may say. */
  system: string
  /** The question with the evidence. */
  prompt: string
  /** JSON Schema the answer must follow. */
  schema: Record<string, unknown>
  schemaName: string
  /** Milliseconds; the call is abandoned after it. */
  timeoutMs?: number
  fetch?: typeof fetch
}

export interface AskResult {
  /** The model's answer, as text (JSON when the provider kept to the schema). */
  text: string
  /** The provider's id of the response; empty when it sent none. */
  id: string
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Millionths of a US dollar: what the provider billed, or the list price of the tokens. */
  costMicros: number
}

/** A provider said no or did not answer. `reason` is safe to show; it never holds the key. */
export class AiError extends Error {
  constructor(
    readonly reason: 'key' | 'model' | 'limit' | 'refused' | 'timeout' | 'provider' | 'answer',
    message: string,
  ) {
    super(message)
  }
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function reasonOf(status: number): AiError['reason'] {
  if (status === 401 || status === 403) return 'key'
  if (status === 404) return 'model'
  if (status === 402 || status === 429) return 'limit'
  return 'provider'
}

async function post(
  input: AskInput,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Record<string, unknown>> {
  const run = input.fetch ?? fetch
  let response: Response
  try {
    response = await run(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Octadash', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 120_000),
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError')
      throw new AiError('timeout', 'The provider did not answer in time')
    throw new AiError(
      'provider',
      err instanceof Error ? err.message : 'Could not reach the provider',
    )
  }
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    // Kept empty: the status says what happened.
  }
  if (!response.ok) {
    const error = json.error as { message?: unknown } | string | undefined
    const message =
      typeof error === 'string'
        ? error
        : typeof error?.message === 'string'
          ? error.message
          : `HTTP ${response.status}`
    throw new AiError(reasonOf(response.status), message.slice(0, 300))
  }
  return json
}

const listCost = (model: string, tokens: AskResult['tokens']) => {
  const price = aiPrice(model)
  return price ? aiCostMicros(tokens, price) : 0
}

/** OpenAI's Responses API, with the answer held to the schema. */
async function askOpenAi(input: AskInput): Promise<AskResult> {
  const json = await post(
    input,
    'https://api.openai.com/v1/responses',
    { authorization: `Bearer ${input.key}` },
    {
      model: input.model,
      instructions: input.system,
      input: input.prompt,
      store: false,
      text: {
        format: { type: 'json_schema', name: input.schemaName, schema: input.schema, strict: true },
      },
    },
  )
  const output = Array.isArray(json.output) ? (json.output as Record<string, unknown>[]) : []
  const parts = output.flatMap((item) =>
    item.type === 'message' && Array.isArray(item.content)
      ? (item.content as Record<string, unknown>[])
      : [],
  )
  if (parts.some((part) => part.type === 'refusal'))
    throw new AiError('refused', 'The model declined to answer')
  const text = parts
    .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('')
  const usage = (json.usage ?? {}) as Record<string, unknown>
  const details = (usage.input_tokens_details ?? {}) as Record<string, unknown>
  const tokens = {
    input: num(usage.input_tokens),
    output: num(usage.output_tokens),
    cacheRead: num(details.cached_tokens),
    cacheWrite: 0,
  }
  return {
    text,
    id: typeof json.id === 'string' ? json.id : '',
    tokens,
    costMicros: listCost(input.model, tokens),
  }
}

/** Anthropic's Messages API, with structured output. */
async function askAnthropic(input: AskInput): Promise<AskResult> {
  const json = await post(
    input,
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': input.key, 'anthropic-version': '2023-06-01' },
    {
      model: input.model,
      max_tokens: 16_000,
      system: input.system,
      messages: [{ role: 'user', content: input.prompt }],
      output_config: { format: { type: 'json_schema', schema: input.schema } },
    },
  )
  if (json.stop_reason === 'refusal') throw new AiError('refused', 'The model declined to answer')
  const content = Array.isArray(json.content) ? (json.content as Record<string, unknown>[]) : []
  const text = content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
  const usage = (json.usage ?? {}) as Record<string, unknown>
  const cacheRead = num(usage.cache_read_input_tokens)
  const cacheWrite = num(usage.cache_creation_input_tokens)
  // Anthropic counts cached input apart; the price list wants every input token.
  const tokens = {
    input: num(usage.input_tokens) + cacheRead + cacheWrite,
    output: num(usage.output_tokens),
    cacheRead,
    cacheWrite,
  }
  return {
    text,
    id: typeof json.id === 'string' ? json.id : '',
    tokens,
    costMicros: listCost(input.model, tokens),
  }
}

/** OpenRouter's chat completions; the cost it billed comes back in the usage. */
async function askOpenRouter(input: AskInput): Promise<AskResult> {
  const json = await post(
    input,
    'https://openrouter.ai/api/v1/chat/completions',
    { authorization: `Bearer ${input.key}`, 'x-title': 'Octadash' },
    {
      model: input.model,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: input.schemaName, strict: true, schema: input.schema },
      },
      usage: { include: true },
    },
  )
  const choices = Array.isArray(json.choices) ? (json.choices as Record<string, unknown>[]) : []
  const message = (choices[0]?.message ?? {}) as Record<string, unknown>
  if (typeof message.refusal === 'string' && message.refusal)
    throw new AiError('refused', 'The model declined to answer')
  const usage = (json.usage ?? {}) as Record<string, unknown>
  const details = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>
  const tokens = {
    input: num(usage.prompt_tokens),
    output: num(usage.completion_tokens),
    cacheRead: num(details.cached_tokens),
    cacheWrite: 0,
  }
  const billed = num(usage.cost)
  return {
    text: typeof message.content === 'string' ? message.content : '',
    id: typeof json.id === 'string' ? json.id : '',
    tokens,
    costMicros: billed > 0 ? Math.round(billed * 1_000_000) : listCost(input.model, tokens),
  }
}

/**
 * One question to the organization's own AI provider, with its own key. Plain
 * HTTP: one call, no SDK, nothing kept by Octadash but the answer and the
 * tokens. Throws AiError.
 */
export async function askAi(input: AskInput): Promise<AskResult> {
  const result =
    input.provider === 'openai'
      ? await askOpenAi(input)
      : input.provider === 'anthropic'
        ? await askAnthropic(input)
        : await askOpenRouter(input)
  if (!result.text.trim()) throw new AiError('answer', 'The model sent an empty answer')
  return result
}
