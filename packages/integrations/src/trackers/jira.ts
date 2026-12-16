import { call } from './shared'
import { type Tracker, TrackerError, type TrackerPlace } from './types'

const PROJECT = /^[A-Z][A-Z0-9_]{0,19}$/

/** Only Jira Cloud sites: a fixed host keeps a typed address from reaching inside the network. */
export function jiraSite(input: string | undefined): string {
  const value = (input ?? '').trim().replace(/\/+$/, '')
  const url = /^https?:\/\//.test(value) ? value : `https://${value}`
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    // handled below
  }
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/.test(host))
    throw new TrackerError('Give the Jira Cloud address, as https://acme.atlassian.net.')
  return `https://${host}`
}

function auth({ email }: TrackerPlace, token: string) {
  if (!email || !email.includes('@'))
    throw new TrackerError('Give the e-mail of the Atlassian account the token belongs to.')
  return { authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` }
}

/** Markdown-ish text as Atlassian Document Format: one paragraph per block, links kept as text. */
export function adf(text: string) {
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
  return {
    type: 'doc',
    version: 1,
    content: blocks.map((block) =>
      block.startsWith('```')
        ? {
            type: 'codeBlock',
            content: [{ type: 'text', text: block.replace(/^```\w*\n?|\n?```$/g, '') || ' ' }],
          }
        : {
            type: 'paragraph',
            content: block
              .split('\n')
              .flatMap((line, i) => [
                ...(i > 0 ? [{ type: 'hardBreak' }] : []),
                ...(line ? [{ type: 'text', text: line }] : []),
              ]),
          },
    ),
  }
}

/** Jira Cloud: an API token of an account that can create issues in the project. */
export const jira: Tracker = {
  id: 'jira',
  name: 'Jira',
  placeWord: { en: 'Project key', 'pt-BR': 'Chave do projeto' },
  placeExample: 'SHOP',
  tokenHelp: {
    en: 'At id.atlassian.com › Security › API tokens › Create API token. Use an account that can create issues in the project; the token acts as that account.',
    'pt-BR':
      'Em id.atlassian.com › Security › API tokens › Create API token. Use uma conta que crie issues no projeto; o token age como essa conta.',
  },

  async check(place, token, ctx) {
    const site = jiraSite(place.site)
    if (!PROJECT.test(place.place)) throw new TrackerError('Give the project key, as SHOP.')
    const project = await call(ctx, `${site}/rest/api/3/project/${place.place}`, {
      headers: auth(place, token),
    })
    const types = ((project.issueTypes ?? []) as { name?: string }[])
      .map((t) => t.name ?? '')
      .filter(Boolean)
    const wanted = place.issueType || 'Bug'
    if (types.length > 0 && !types.some((t) => t.toLowerCase() === wanted.toLowerCase()))
      throw new TrackerError(
        `The project has no issue type ${wanted}. It has: ${types.join(', ')}.`,
      )
    return `${String(project.name ?? place.place)} (${place.place})`
  },

  async open(place, token, issue, ctx) {
    const site = jiraSite(place.site)
    if (!PROJECT.test(place.place)) throw new TrackerError('Give the project key, as SHOP.')
    const made = await call(ctx, `${site}/rest/api/3/issue`, {
      method: 'POST',
      headers: auth(place, token),
      body: {
        fields: {
          project: { key: place.place },
          summary: issue.title.slice(0, 250),
          issuetype: { name: place.issueType || 'Bug' },
          description: adf(issue.body),
        },
      },
    })
    const key = String(made.key)
    return { id: String(made.id), key, url: `${site}/browse/${key}` }
  },
}
