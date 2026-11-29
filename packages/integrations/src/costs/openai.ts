import { getJson } from '../money/shared'
import type { IntegrationContext } from '../types'
import type { CostConfig, CostItem, CostProvider, CostTag } from './types'

const BASE = 'https://api.openai.com/v1'

const get = <T>(config: CostConfig, ctx: IntegrationContext, path: string) =>
  getJson<T>(ctx, `${BASE}${path}`, {
    authorization: `Bearer ${config.key}`,
    'user-agent': 'Octadash',
  })

interface CostsPage {
  data: {
    start_time: number
    end_time: number
    results: {
      amount: { value: number; currency: string }
      line_item: string | null
      project_id: string | null
      api_key_id?: string | null
    }[]
  }[]
  has_more: boolean
  next_page: string | null
}

interface ProjectsPage {
  data: { id: string; name: string; status?: string }[]
  has_more: boolean
  last_id?: string | null
}

interface KeysPage {
  data: { id: string; name: string }[]
  has_more: boolean
  last_id?: string | null
}

/**
 * The tag of a cost: its project, or "project/key" when OpenAI says which
 * API key spent it. A product claims a whole project or one key in it
 * (`splitCost` gives a key to whoever claims it before its project), so an
 * organization with one project and a key per product still splits exactly.
 */
export function openaiTag(projectId: string | null, keyId: string | null | undefined): string {
  if (!projectId) return ''
  return keyId ? `${projectId}/${keyId}` : projectId
}

/** OpenAI's daily cost buckets, one item per project, key and line item. Amounts come in dollars. */
export function openaiCosts(page: CostsPage): CostItem[] {
  const items: CostItem[] = []
  for (const bucket of page.data) {
    for (const r of bucket.results) {
      const value = Number(r.amount?.value ?? 0)
      if (!value) continue
      items.push({
        at: new Date(bucket.start_time * 1000),
        hours: Math.max(1, Math.round((bucket.end_time - bucket.start_time) / 3600)),
        tag: openaiTag(r.project_id, r.api_key_id),
        lineItem: r.line_item ?? '',
        amount: value * 100,
        currency: (r.amount.currency || 'usd').toUpperCase(),
      })
    }
  }
  return items
}

/**
 * OpenAI, read with an admin key (sk-admin-...), which only organization
 * owners can make. The costs endpoint has daily buckets only; read every hour,
 * today's bucket grows and the increase is the hour's spend.
 */
export const openai: CostProvider = {
  id: 'openai',
  name: 'OpenAI',
  kind: 'ai',
  keyPlaceholder: 'sk-admin-...',
  keyHelp: {
    en: 'An admin key reads usage and costs only; Octadash never calls a model with it. Organization owners create it in OpenAI › Settings › Organization › Admin keys. The key is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'Uma chave de admin só lê uso e custos; o Octadash nunca chama um modelo com ela. Donos da organização criam em OpenAI › Settings › Organization › Admin keys. A chave fica guardada criptografada e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://platform.openai.com/settings/organization/admin-keys',
    steps: [
      {
        en: 'Open OpenAI › Settings › Organization › Admin keys. Only organization owners see it.',
        'pt-BR':
          'Abra OpenAI › Settings › Organization › Admin keys. Só donos da organização veem essa tela.',
      },
      {
        en: 'Click Create new admin key and name it Octadash.',
        'pt-BR': 'Clique em Create new admin key e dê o nome Octadash.',
      },
      {
        en: 'Copy it right away: OpenAI shows it only once. It starts with sk-admin-.',
        'pt-BR': 'Copie na hora: a OpenAI mostra a chave uma vez só. Ela começa com sk-admin-.',
      },
    ],
  },
  tagName: { en: 'project or key', 'pt-BR': 'projeto ou chave' },
  every: 60,
  async check(config, ctx) {
    if (!config.key.startsWith('sk-admin-'))
      return {
        ok: false,
        message: 'Use an admin key (sk-admin-...); project keys cannot read costs.',
      }
    const start = Math.floor(Date.now() / 1000) - 86_400
    await get(config, ctx, `/organization/costs?start_time=${start}&limit=1`)
    return { ok: true }
  },
  async tags(config, ctx) {
    const projects: CostTag[] = []
    let after = ''
    for (let i = 0; i < 20; i++) {
      const page = await get<ProjectsPage>(
        config,
        ctx,
        `/organization/projects?limit=100&include_archived=true${after ? `&after=${after}` : ''}`,
      )
      projects.push(...page.data.map((p) => ({ id: p.id, name: p.name })))
      if (!page.has_more || !page.last_id) break
      after = page.last_id
    }
    // Each project's API keys, by name, right under it; a project whose keys
    // cannot be read is still listed whole.
    const keys = await Promise.all(
      projects.map(async (p) => {
        const list: CostTag[] = []
        try {
          let from = ''
          for (let i = 0; i < 10; i++) {
            const page = await get<KeysPage>(
              config,
              ctx,
              `/organization/projects/${encodeURIComponent(p.id)}/api_keys?limit=100${from ? `&after=${from}` : ''}`,
            )
            list.push(
              ...page.data.map((k) => ({
                id: openaiTag(p.id, k.id),
                name: `${p.name} › ${k.name || k.id}`,
                parent: p.id,
              })),
            )
            if (!page.has_more || !page.last_id) break
            from = page.last_id
          }
        } catch {
          // Listed as a project only.
        }
        return list
      }),
    )
    return projects.flatMap((p, i) => [p, ...(keys[i] ?? [])])
  },
  async *costs(config, ctx, from, to) {
    const params = (byKey: boolean) => {
      const p = new URLSearchParams({
        start_time: String(Math.floor(from.getTime() / 1000)),
        end_time: String(Math.floor(to.getTime() / 1000)),
        bucket_width: '1d',
        limit: '180',
      })
      p.append('group_by', 'project_id')
      if (byKey) p.append('group_by', 'api_key_id')
      p.append('group_by', 'line_item')
      return p
    }
    // By key when OpenAI allows it; an organization where it does not still
    // reads by project.
    let byKey = true
    let page = ''
    for (let i = 0; i < 100; i++) {
      const path = `/organization/costs?${params(byKey)}${page ? `&page=${encodeURIComponent(page)}` : ''}`
      let body: CostsPage
      try {
        body = await get<CostsPage>(config, ctx, path)
      } catch (err) {
        if (!byKey || page) throw err
        byKey = false
        body = await get<CostsPage>(config, ctx, `/organization/costs?${params(false)}`)
      }
      yield openaiCosts(body)
      if (!body.has_more || !body.next_page) return
      page = body.next_page
    }
  },
}
