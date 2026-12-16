import type { IntegrationContext } from '../types'
import { call } from './shared'
import { type Tracker, TrackerError } from './types'

const KEY = /^[A-Za-z0-9]{1,10}$/

async function graphql(
  ctx: IntegrationContext,
  token: string,
  query: string,
  variables: Record<string, unknown>,
) {
  const json = await call(ctx, 'https://api.linear.app/graphql', {
    method: 'POST',
    headers: { authorization: token },
    body: { query, variables },
  })
  const errors = json.errors as { message?: string }[] | undefined
  if (errors?.length) throw new TrackerError(errors[0]?.message ?? 'Linear refused it.')
  return (json.data ?? {}) as Record<string, unknown>
}

async function team(ctx: IntegrationContext, token: string, key: string) {
  if (!KEY.test(key)) throw new TrackerError('Give the team key, as in ENG-123: ENG.')
  const data = await graphql(
    ctx,
    token,
    'query Teams($key: String!) { teams(filter: { key: { eqIgnoreCase: $key } }) { nodes { id key name } } }',
    { key },
  )
  const nodes = ((data.teams as { nodes?: unknown[] } | undefined)?.nodes ?? []) as {
    id: string
    key: string
    name: string
  }[]
  const found = nodes[0]
  if (!found) throw new TrackerError(`No team with the key ${key}, or the key cannot see it.`)
  return found
}

/** Linear: a personal API key; issues go to one team. */
export const linear: Tracker = {
  id: 'linear',
  name: 'Linear',
  placeWord: { en: 'Team key', 'pt-BR': 'Chave do time' },
  placeExample: 'ENG',
  tokenHelp: {
    en: 'In Linear, Settings › Account › Security & access › Personal API keys › New API key. Give it Read and Create issues, for the team issues go to.',
    'pt-BR':
      'No Linear, Settings › Account › Security & access › Personal API keys › New API key. Dê só Read e Create issues, para o time onde as issues vão.',
  },

  async check({ place }, token, ctx) {
    const found = await team(ctx, token, place)
    return `${found.name} (${found.key})`
  },

  async open({ place }, token, issue, ctx) {
    const found = await team(ctx, token, place)
    const data = await graphql(
      ctx,
      token,
      'mutation Open($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }',
      { input: { teamId: found.id, title: issue.title, description: issue.body } },
    )
    const made = (data.issueCreate as { issue?: { id: string; identifier: string; url: string } })
      ?.issue
    if (!made) throw new TrackerError('Linear did not create the issue.')
    return { id: made.id, key: made.identifier, url: made.url }
  },
}
