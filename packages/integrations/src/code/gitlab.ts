import { CodeHostError, type HostRepo, lockfilePaths } from './github'

/**
 * GitLab (gitlab.com or a self-managed one), read only, for vulnerable
 * dependencies. A personal, group or project access token with the
 * `read_api` scope lists the projects and reads their files; nothing else.
 */

type Fetch = typeof fetch

export const GITLAB_URL = 'https://gitlab.com'
const MAX_REPOS = 1000
/** Pages of 100 entries read from one repository's file tree. */
const MAX_TREE_PAGES = 30

export interface GitLabAuth {
  token: string
  /** The GitLab address, without /api; gitlab.com when empty. */
  baseUrl?: string | null
}

const base = (auth: GitLabAuth) => `${(auth.baseUrl || GITLAB_URL).replace(/\/+$/, '')}/api/v4`

async function call(
  doFetch: Fetch,
  auth: GitLabAuth,
  path: string,
): Promise<{ body: unknown; next: string | null }> {
  const response = await doFetch(`${base(auth)}${path}`, {
    headers: { 'private-token': auth.token, accept: 'application/json', 'user-agent': 'Octadash' },
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 401)
    throw new CodeHostError('GitLab refused the token: it was revoked or it expired.')
  if (response.status === 403 || response.status === 429)
    throw new CodeHostError(
      `GitLab answered ${response.status}: the token lacks the read_api scope, or the rate limit was hit.`,
    )
  if (!response.ok)
    throw new CodeHostError(`GitLab answered ${response.status} for ${path.split('?')[0]}.`)
  return { body: await response.json(), next: response.headers.get('x-next-page') || null }
}

const project = (fullName: string) => encodeURIComponent(fullName)

/** Who the token is: the account's username (a bot for group and project tokens). */
export async function gitlabWhoAmI(auth: GitLabAuth, doFetch: Fetch = fetch): Promise<string> {
  const { body } = await call(doFetch, auth, '/user')
  return String((body as { username?: string }).username ?? 'GitLab')
}

/** Every project the token is a member of, archived and empty ones left out. */
export async function gitlabRepos(auth: GitLabAuth, doFetch: Fetch = fetch): Promise<HostRepo[]> {
  const repos: HostRepo[] = []
  for (let page = 1; repos.length < MAX_REPOS; page++) {
    const { body, next } = await call(
      doFetch,
      auth,
      `/projects?membership=true&archived=false&simple=true&per_page=100&page=${page}&order_by=id&sort=asc`,
    )
    for (const p of body as {
      path_with_namespace: string
      default_branch?: string | null
      visibility?: string
    }[])
      if (p.default_branch)
        repos.push({
          fullName: p.path_with_namespace,
          defaultBranch: p.default_branch,
          private: p.visibility !== 'public',
        })
    if (!next) break
  }
  return repos
}

/** The lockfiles of a project's default branch. */
export async function gitlabLockfiles(
  auth: GitLabAuth,
  repo: { fullName: string; defaultBranch: string },
  doFetch: Fetch = fetch,
): Promise<string[]> {
  const files: { path: string }[] = []
  for (let page = 1; page <= MAX_TREE_PAGES; page++) {
    const { body, next } = await call(
      doFetch,
      auth,
      `/projects/${project(repo.fullName)}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(repo.defaultBranch)}`,
    )
    for (const e of body as { path: string; type: string }[])
      if (e.type === 'blob') files.push({ path: e.path })
    if (!next) break
  }
  return lockfilePaths(files)
}

/** One file's text on the default branch. */
export async function gitlabFile(
  auth: GitLabAuth,
  repo: { fullName: string; defaultBranch: string },
  path: string,
  doFetch: Fetch = fetch,
): Promise<string> {
  const response = await doFetch(
    `${base(auth)}/projects/${project(repo.fullName)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(repo.defaultBranch)}`,
    {
      headers: { 'private-token': auth.token, 'user-agent': 'Octadash' },
      signal: AbortSignal.timeout(30_000),
    },
  )
  if (!response.ok) throw new CodeHostError(`GitLab answered ${response.status} for ${path}.`)
  return response.text()
}
