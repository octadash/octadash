import { describe, expect, it } from 'vitest'
import { bitbucketWhoAmI } from './bitbucket'
import { CodeHostError } from './github'
import { codeHostClient } from './hosts'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

/** A host that answers by URL; records each request. */
function host(answer: (url: string) => Response) {
  const asked: { url: string; headers: Record<string, string> }[] = []
  const doFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    asked.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
    return answer(url)
  }) as typeof fetch
  return { client: codeHostClient(doFetch), asked }
}

const repo = { fullName: 'acme/shop', defaultBranch: 'main' }

describe('gitlab', () => {
  const auth = { kind: 'gitlab' as const, token: 'glpat-x' }

  it('lists member projects page by page, leaving empty ones out', async () => {
    const { client, asked } = host((url) =>
      url.includes('page=1&')
        ? json(
            [
              { path_with_namespace: 'acme/shop', default_branch: 'main', visibility: 'private' },
              { path_with_namespace: 'acme/empty', default_branch: null },
            ],
            200,
            { 'x-next-page': '2' },
          )
        : json([
            { path_with_namespace: 'acme/site', default_branch: 'trunk', visibility: 'public' },
          ]),
    )
    expect(await client.repos(auth)).toEqual([
      { fullName: 'acme/shop', defaultBranch: 'main', private: true },
      { fullName: 'acme/site', defaultBranch: 'trunk', private: false },
    ])
    expect(asked[0]?.url).toMatch(/^https:\/\/gitlab\.com\/api\/v4\/projects\?membership=true/)
    expect(asked[0]?.headers['private-token']).toBe('glpat-x')
  })

  it('reads a self-managed GitLab at its own address', async () => {
    const { client, asked } = host(() => json([]))
    await client.repos({ ...auth, baseUrl: 'https://git.example.com/' })
    expect(asked[0]?.url).toMatch(/^https:\/\/git\.example\.com\/api\/v4\/projects/)
  })

  it('finds lockfiles in the tree and reads one raw', async () => {
    const { client, asked } = host((url) =>
      url.includes('/repository/tree')
        ? json([
            { path: 'apps/api/Gemfile.lock', type: 'blob' },
            { path: 'package-lock.json', type: 'blob' },
            { path: 'vendor/x/go.mod', type: 'blob' },
            { path: 'apps', type: 'tree' },
          ])
        : new Response('lock text'),
    )
    expect(await client.lockfiles(auth, repo)).toEqual([
      'package-lock.json',
      'apps/api/Gemfile.lock',
    ])
    expect(await client.file(auth, repo, 'apps/api/Gemfile.lock')).toBe('lock text')
    expect(asked[0]?.url).toContain('/projects/acme%2Fshop/repository/tree?recursive=true')
    expect(asked[1]?.url).toContain('/repository/files/apps%2Fapi%2FGemfile.lock/raw?ref=main')
  })

  it('says when GitLab refused the token', async () => {
    const { client } = host(() => json({}, 401))
    await expect(client.repos(auth)).rejects.toBeInstanceOf(CodeHostError)
  })
})

describe('bitbucket', () => {
  const auth = { kind: 'bitbucket' as const, token: 'ATATT-x' }

  it('follows Bitbucket pages, and only Bitbucket pages', async () => {
    const { client, asked } = host((url) =>
      url.includes('page=2')
        ? json({
            values: [{ full_name: 'acme/site', is_private: false, mainbranch: { name: 'trunk' } }],
            next: 'https://evil.example.com/steal',
          })
        : json({
            values: [
              { full_name: 'acme/shop', is_private: true, mainbranch: { name: 'main' } },
              { full_name: 'acme/empty', mainbranch: null },
            ],
            next: 'https://api.bitbucket.org/2.0/repositories?role=member&page=2',
          }),
    )
    expect(await client.repos(auth)).toEqual([
      { fullName: 'acme/shop', defaultBranch: 'main', private: true },
      { fullName: 'acme/site', defaultBranch: 'trunk', private: false },
    ])
    expect(asked).toHaveLength(2)
    expect(asked[0]?.headers.authorization).toBe('Bearer ATATT-x')
  })

  it('finds lockfiles in the source listing', async () => {
    const { client, asked } = host(() =>
      json({
        values: [
          { type: 'commit_file', path: 'composer.lock', size: 10 },
          { type: 'commit_directory', path: 'src' },
          { type: 'commit_file', path: 'node_modules/a/yarn.lock', size: 10 },
        ],
      }),
    )
    expect(await client.lockfiles(auth, repo)).toEqual(['composer.lock'])
    expect(asked[0]?.url).toBe(
      'https://api.bitbucket.org/2.0/repositories/acme/shop/src/main/?max_depth=5&pagelen=100',
    )
  })

  it('names an access token after its first workspace', async () => {
    const doFetch = (async (input: string | URL) =>
      String(input).endsWith('/user')
        ? json({}, 403)
        : json({
            values: [{ full_name: 'acme/shop', mainbranch: { name: 'main' } }],
          })) as typeof fetch
    expect(await bitbucketWhoAmI('t', doFetch)).toBe('acme')
  })
})
