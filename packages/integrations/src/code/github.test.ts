import { describe, expect, it } from 'vitest'
import { CodeHostError, githubLockfiles, githubRepos } from './github'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('github code host', () => {
  it('lists the repositories, leaving archived ones out', async () => {
    const asked: string[] = []
    const repos = await githubRepos('t', async (url) => {
      asked.push(String(url))
      return json([
        { full_name: 'acme/shop', default_branch: 'main', private: true },
        { full_name: 'acme/old', default_branch: 'master', archived: true },
      ])
    })
    expect(repos).toEqual([{ fullName: 'acme/shop', defaultBranch: 'main', private: true }])
    expect(asked).toHaveLength(1)
  })

  it('finds lockfiles outside vendored and test folders, shallow ones first', async () => {
    const paths = await githubLockfiles(
      't',
      { fullName: 'acme/shop', defaultBranch: 'main' },
      async () =>
        json({
          tree: [
            { path: 'apps/web/package-lock.json', type: 'blob', size: 10 },
            { path: 'pnpm-lock.yaml', type: 'blob', size: 10 },
            { path: 'node_modules/x/package-lock.json', type: 'blob', size: 10 },
            { path: 'test/fixtures/yarn.lock', type: 'blob', size: 10 },
            { path: 'README.md', type: 'blob', size: 10 },
            { path: 'go.mod', type: 'tree' },
          ],
        }),
    )
    expect(paths).toEqual(['pnpm-lock.yaml', 'apps/web/package-lock.json'])
  })

  it('says when GitHub refused the token', async () => {
    await expect(githubRepos('t', async () => json({}, 401))).rejects.toBeInstanceOf(CodeHostError)
  })
})
