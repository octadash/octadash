import { describe, expect, it } from 'vitest'
import { adf, githubIssues, jira, jiraSite, linear, TrackerError } from '.'

interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

function fake(answers: { status?: number; json: unknown }[]) {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    })
    const answer = answers.shift() ?? { status: 500, json: {} }
    return new Response(JSON.stringify(answer.json), { status: answer.status ?? 200 })
  }) as unknown as typeof globalThis.fetch
  return { ctx: { fetch }, seen }
}

const issue = {
  title: 'TypeError in checkout',
  body: 'Seen 12 times.\n\n```\nat pay (cart.ts:10)\n```',
}

describe('GitHub Issues', () => {
  it('opens an issue in the repository with the token', async () => {
    const { ctx, seen } = fake([
      { json: { id: 9, number: 42, html_url: 'https://github.com/acme/shop/issues/42' } },
    ])
    const made = await githubIssues.open({ place: 'acme/shop' }, 'tok', issue, ctx)
    expect(made).toEqual({ id: '9', key: '#42', url: 'https://github.com/acme/shop/issues/42' })
    expect(seen[0]?.url).toBe('https://api.github.com/repos/acme/shop/issues')
    expect(seen[0]?.headers.authorization).toBe('Bearer tok')
    expect(seen[0]?.body).toEqual({ title: issue.title, body: issue.body })
  })

  it('refuses a repository that is not owner/name before calling', async () => {
    const { ctx, seen } = fake([])
    await expect(githubIssues.check({ place: 'shop' }, 'tok', ctx)).rejects.toThrow(TrackerError)
    expect(seen).toHaveLength(0)
  })

  it('says what a refused token means', async () => {
    const { ctx } = fake([{ status: 403, json: { message: 'Resource not accessible' } }])
    await expect(githubIssues.open({ place: 'acme/shop' }, 'tok', issue, ctx)).rejects.toThrow(
      'write access',
    )
  })
})

describe('Linear', () => {
  it('finds the team by key and opens the issue there', async () => {
    const { ctx, seen } = fake([
      { json: { data: { teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Engineering' }] } } } },
      {
        json: {
          data: {
            issueCreate: {
              success: true,
              issue: { id: 'i1', identifier: 'ENG-7', url: 'https://linear.app/acme/issue/ENG-7' },
            },
          },
        },
      },
    ])
    const made = await linear.open({ place: 'eng' }, 'lin_key', issue, ctx)
    expect(made.key).toBe('ENG-7')
    expect(seen[0]?.headers.authorization).toBe('lin_key')
    expect(
      (seen[1]?.body as { variables: { input: unknown } } | undefined)?.variables.input,
    ).toEqual({
      teamId: 't1',
      title: issue.title,
      description: issue.body,
    })
  })

  it('says when no team has the key', async () => {
    const { ctx } = fake([{ json: { data: { teams: { nodes: [] } } } }])
    await expect(linear.check({ place: 'NOPE' }, 'k', ctx)).rejects.toThrow('No team')
  })
})

describe('Jira', () => {
  it('takes only Jira Cloud addresses', () => {
    expect(jiraSite('acme.atlassian.net/')).toBe('https://acme.atlassian.net')
    expect(() => jiraSite('https://10.0.0.5')).toThrow(TrackerError)
    expect(() => jiraSite('https://acme.atlassian.net.evil.com')).toThrow(TrackerError)
  })

  it('opens the issue with basic auth and the description as a document', async () => {
    const { ctx, seen } = fake([{ json: { id: '100', key: 'SHOP-3' } }])
    const place = { place: 'SHOP', site: 'https://acme.atlassian.net', email: 'dev@example.com' }
    const made = await jira.open(place, 'tok', issue, ctx)
    expect(made).toEqual({
      id: '100',
      key: 'SHOP-3',
      url: 'https://acme.atlassian.net/browse/SHOP-3',
    })
    expect(seen[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from('dev@example.com:tok').toString('base64')}`,
    )
    const fields = (seen[0]?.body as { fields: Record<string, unknown> } | undefined)?.fields ?? {}
    expect(fields.issuetype).toEqual({ name: 'Bug' })
    expect(fields.description).toEqual(adf(issue.body))
  })

  it('names the issue types a project has when the chosen one is missing', async () => {
    const { ctx } = fake([
      { json: { name: 'Shop', issueTypes: [{ name: 'Task' }, { name: 'Epic' }] } },
    ])
    await expect(
      jira.check(
        { place: 'SHOP', site: 'acme.atlassian.net', email: 'dev@example.com' },
        'tok',
        ctx,
      ),
    ).rejects.toThrow('Task, Epic')
  })

  it('keeps code blocks as code in the document', () => {
    const doc = adf(issue.body)
    expect(doc.content[1]).toEqual({
      type: 'codeBlock',
      content: [{ type: 'text', text: 'at pay (cart.ts:10)' }],
    })
  })
})
