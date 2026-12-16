/**
 * GitHub, read only, for vulnerable dependencies: which repositories a token
 * reaches, where their lockfiles are, and each lockfile's text. A
 * fine-grained token with Contents: Read on the chosen repositories is all
 * it needs.
 */

type Fetch = typeof fetch

const API = 'https://api.github.com'
/** Repositories read from one token: 10 pages of 100. */
const MAX_REPOS = 1000
/** Lockfiles read in one repository (a monorepo has one per app at most). */
export const MAX_LOCKFILES = 20
/** A lockfile larger than this is skipped. */
const MAX_LOCKFILE_BYTES = 20 * 1024 * 1024

/** The file names read, by ecosystem (OSV's names). */
export const LOCKFILES: Record<string, string> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'npm',
  'yarn.lock': 'npm',
  'requirements.txt': 'PyPI',
  'poetry.lock': 'PyPI',
  'uv.lock': 'PyPI',
  'Pipfile.lock': 'PyPI',
  'Gemfile.lock': 'RubyGems',
  'composer.lock': 'Packagist',
  'Cargo.lock': 'crates.io',
  'go.mod': 'Go',
}

export class CodeHostError extends Error {
  override name = 'CodeHostError'
}

const headers = (token: string, accept = 'application/vnd.github+json') => ({
  authorization: `Bearer ${token}`,
  accept,
  'x-github-api-version': '2022-11-28',
  'user-agent': 'Octadash',
})

async function call(doFetch: Fetch, token: string, path: string): Promise<unknown> {
  const response = await doFetch(`${API}${path}`, {
    headers: headers(token),
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 401)
    throw new CodeHostError('GitHub refused the token: it was revoked or it expired.')
  if (response.status === 403 || response.status === 429) {
    throw new CodeHostError(
      `GitHub answered ${response.status}: the token lacks access, or the rate limit was hit.`,
    )
  }
  if (!response.ok)
    throw new CodeHostError(`GitHub answered ${response.status} for ${path.split('?')[0]}.`)
  return response.json()
}

/** Who the token is: the account's login, to name the connection. */
export async function githubWhoAmI(token: string, doFetch: Fetch = fetch): Promise<string> {
  const user = (await call(doFetch, token, '/user')) as { login?: string }
  return String(user.login ?? 'GitHub')
}

export interface HostRepo {
  fullName: string
  defaultBranch: string
  private: boolean
}

/** Every repository the token reaches (archived ones left out: nothing ships from them). */
export async function githubRepos(token: string, doFetch: Fetch = fetch): Promise<HostRepo[]> {
  const repos: HostRepo[] = []
  for (let page = 1; repos.length < MAX_REPOS; page++) {
    const list = (await call(
      doFetch,
      token,
      `/user/repos?per_page=100&page=${page}&sort=full_name`,
    )) as { full_name: string; default_branch?: string; private?: boolean; archived?: boolean }[]
    for (const r of list)
      if (!r.archived)
        repos.push({
          fullName: r.full_name,
          defaultBranch: r.default_branch ?? 'main',
          private: r.private !== false,
        })
    if (list.length < 100) break
  }
  return repos
}

/** The lockfiles of a repository's default branch, by path, outside vendored folders. */
export async function githubLockfiles(
  token: string,
  repo: { fullName: string; defaultBranch: string },
  doFetch: Fetch = fetch,
): Promise<string[]> {
  const tree = (await call(
    doFetch,
    token,
    `/repos/${repo.fullName}/git/trees/${encodeURIComponent(repo.defaultBranch)}?recursive=1`,
  )) as { tree?: { path: string; type: string; size?: number }[] }
  return lockfilePaths((tree.tree ?? []).filter((e) => e.type === 'blob'))
}

/**
 * The lockfiles among a repository's files: known names, outside vendored
 * folders, not too big, the shallowest first (every code host lists files
 * its own way; this picks the same ones from each).
 */
export function lockfilePaths(files: { path: string; size?: number }[]): string[] {
  return files
    .filter(
      (e) =>
        (e.size ?? 0) <= MAX_LOCKFILE_BYTES &&
        (e.path.split('/').pop() ?? '') in LOCKFILES &&
        !/(^|\/)(node_modules|vendor|\.venv|venv|third_party|testdata|fixtures?)\//.test(e.path),
    )
    .map((e) => e.path)
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, MAX_LOCKFILES)
}

/** One file's text on the default branch. */
export async function githubFile(
  token: string,
  repo: { fullName: string; defaultBranch: string },
  path: string,
  doFetch: Fetch = fetch,
): Promise<string> {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  const response = await doFetch(
    `${API}/repos/${repo.fullName}/contents/${encoded}?ref=${encodeURIComponent(repo.defaultBranch)}`,
    {
      headers: headers(token, 'application/vnd.github.raw+json'),
      signal: AbortSignal.timeout(30_000),
    },
  )
  if (!response.ok) throw new CodeHostError(`GitHub answered ${response.status} for ${path}.`)
  return response.text()
}
