import { getJson } from '../money/shared'
import type { IntegrationContext } from '../types'
import type { CostConfig, CostItem, CostProvider, CostTag } from './types'

const BASE = 'https://openrouter.ai/api/v1'
const DAY = 86_400_000

const get = <T>(config: CostConfig, ctx: IntegrationContext, path: string) =>
  getJson<T>(ctx, `${BASE}${path}`, {
    authorization: `Bearer ${config.key}`,
    'user-agent': 'Octadash',
  })

/** One row of /activity: a day, a model endpoint and what it cost in US dollars. */
export interface OpenRouterActivity {
  date: string
  model: string
  usage: number
}

interface KeysPage {
  data: { hash: string; name?: string | null; label?: string | null }[]
}

/**
 * Items from OpenRouter's daily activity, in cents, per model. `tag` is the
 * API key the rows were filtered by, '' for the account as a whole.
 */
export function openrouterCosts(
  rows: OpenRouterActivity[],
  tag: string,
  from: Date,
  to: Date,
): CostItem[] {
  const byDay = new Map<string, CostItem>()
  for (const row of rows) {
    // "2026-11-27", or with a time ("2026-11-27 00:00:00"): the UTC day is what counts.
    const day = String(row.date ?? '').slice(0, 10)
    const at = new Date(`${day}T00:00:00Z`)
    const amount = Number(row.usage) * 100
    if (!amount || Number.isNaN(at.getTime())) continue
    if (at.getTime() < from.getTime() || at.getTime() >= to.getTime()) continue
    // Several endpoints (providers) of one model on one day make one line.
    const key = `${day}|${row.model}`
    const item = byDay.get(key)
    if (item) item.amount += amount
    else byDay.set(key, { at, hours: 24, tag, lineItem: row.model, amount, currency: 'USD' })
  }
  return [...byDay.values()]
}

/**
 * What the keys left of the account total: spend of keys deleted since, or of
 * keys no product claims, by day and model. Never negative.
 */
export function openrouterRest(total: CostItem[], perKey: CostItem[]): CostItem[] {
  const used = new Map<string, number>()
  for (const item of perKey) {
    const key = `${item.at.getTime()}|${item.lineItem}`
    used.set(key, (used.get(key) ?? 0) + item.amount)
  }
  return total.flatMap((item) => {
    const left = item.amount - (used.get(`${item.at.getTime()}|${item.lineItem}`) ?? 0)
    return left > 0.0001 ? [{ ...item, amount: left }] : []
  })
}

/**
 * OpenRouter, read with a management key through the activity report: what
 * each day cost per model, over the last 30 finished UTC days, and per API key
 * so each product can claim the keys its apps use. Today shows up tomorrow;
 * calls the app reports itself show it live.
 */
export const openrouter: CostProvider = {
  id: 'openrouter',
  name: 'OpenRouter',
  kind: 'ai',
  keyPlaceholder: 'sk-or-v1-...',
  keyHelp: {
    en: 'A management key reads the activity report and the list of API keys; Octadash never calls a model with it, and creates or changes no key. Create it in the account menu, OpenRouter › Management keys, not inside a workspace: a key made in a workspace reads only that workspace and misses older activity. The key is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'Uma management key lê o relatório de atividade e a lista de chaves de API; o Octadash nunca chama um modelo com ela, nem cria ou muda chave. Crie no menu da conta, OpenRouter › Management keys, não dentro de um workspace: uma chave criada em um workspace lê só aquele workspace e não vê a atividade antiga. A chave fica guardada criptografada e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://openrouter.ai/settings/management-keys',
    steps: [
      {
        en: 'Open OpenRouter › Settings › Management keys, from the account menu, not inside a workspace.',
        'pt-BR':
          'Abra OpenRouter › Settings › Management keys, pelo menu da conta, não dentro de um workspace.',
      },
      {
        en: 'Click Create new key and name it Octadash.',
        'pt-BR': 'Clique em Create new key e dê o nome Octadash.',
      },
      {
        en: 'Copy it right away: it is shown only once.',
        'pt-BR': 'Copie na hora: ela aparece uma vez só.',
      },
    ],
  },
  tagName: { en: 'API key', 'pt-BR': 'chave de API' },
  every: 60,
  async check(config, ctx) {
    if (!config.key.startsWith('sk-or-'))
      return { ok: false, message: 'Use an OpenRouter management key (sk-or-...).' }
    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10)
    await get(config, ctx, `/activity?date=${yesterday}`)
    return { ok: true }
  },
  async tags(config, ctx) {
    const tags: CostTag[] = []
    for (let offset = 0; offset < 2000; offset += 100) {
      const page = await get<KeysPage>(config, ctx, `/keys?offset=${offset}`)
      tags.push(...page.data.map((k) => ({ id: k.hash, name: k.name || k.label || k.hash })))
      if (page.data.length < 100) break
    }
    return tags
  },
  async *costs(config, ctx, from, to) {
    // The report covers the last 30 finished days at once; older days are gone.
    const activity = (query: string) =>
      get<{ data: OpenRouterActivity[] }>(config, ctx, `/activity${query}`).then((b) => b.data)
    const total = openrouterCosts(await activity(''), '', from, to)
    if (total.length === 0) return
    const perKey: CostItem[] = []
    for (const key of await openrouter.tags(config, ctx)) {
      const items = openrouterCosts(
        await activity(`?api_key_hash=${encodeURIComponent(key.id)}`),
        key.id,
        from,
        to,
      )
      perKey.push(...items)
      if (items.length > 0) yield items
    }
    yield openrouterRest(total, perKey)
  },
}
