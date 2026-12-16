import { CodeHostError, type HostRepo, lockfilePaths } from './github'

/**
 * Bitbucket Cloud, read only, for vulnerable dependencies. An API token (or
 * a workspace, project or repository access token) with the
 * `read:repository:bitbucket` scope, sent as a Bearer token; app passwords
 * stopped working in June 2026.
 */

type Fetch = typeof fetch

const API = 'https://api.bitbucket.org/2.0'
const MAX_REPOS = 1000
/** Folders deep a repository's files are listed. */
const MAX_DEPTH = 5
/** Pages of the file listing read from one repository. */
const MAX_SRC_PAGES = 30

async function call(doFetch: Fetch, token: string, url: string): Promise<unknown> {
  const response = await doFetch(url.startsWith('https://') ? url : `${API}${url}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 401)
    throw new CodeHostError('Bitbucket refused the token: it was revoked or it expired.')
  if (response.status === 403 || response.status === 429)
    throw new CodeHostError(
      `Bitbucket answered ${response.status}: the token lacks read:repository:bitbucket, or the rate limit was hit.`,
    )
  if (!response.ok)
    throw new CodeHostError(`Bitbucket answered ${response.status} for ${url.split('?')[0]}.`)
  return response.json()
}

/** Only Bitbucket's own pages are followed, so a `next` link never sends the token elsewhere. */
const sameApi = (next: unknown): string | null =>
  typeof next === 'string' && next.startsWith(`${API}/`) ? next : null

interface Page<T> {
  values?: T[]
  next?: string
}

/**
 * Every repository the token reaches. The connection is named after the
 * account, or after the first workspace for an access token (which is no
 * person).
 */
export async function bitbucketRepos(token: string, doFetch: Fetch = fetch): Promise<HostRepo[]> {
  const repos: HostRepo[] = []
  let url: string | null = '/repositories?role=member&pagelen=100&sort=full_name'
  while (url && repos.length < MAX_REPOS) {
    const page = (await call(doFetch, token, url)) as Page<{
      full_name: string
      is_private?: boolean
      mainbranch?: { name?: string } | null
    }>
    for (const r of page.values ?? [])
      if (r.mainbranch?.name)
        repos.push({
          fullName: r.full_name,
          defaultBranch: r.mainbranch.name,
          private: r.is_private !== false,
        })
    url = sameApi(page.next)
  }
  return repos
}

/** A name for the connection: the account's nickname, or the first workspace's slug. */
export async function bitbucketWhoAmI(token: string, doFetch: Fetch = fetch): Promise<string> {
  try {
    const user = (await call(doFetch, token, '/user')) as { nickname?: string; username?: string }
    return String(user.nickname ?? user.username ?? 'Bitbucket')
  } catch (err) {
    if (err instanceof CodeHostError && /refused/.test(err.message)) throw err
    // An access token has no user; the repositories it reaches still name it.
    const first = (await bitbucketRepos(token, doFetch))[0]
    return first?.fullName.split('/')[0] ?? 'Bitbucket'
  }
}

/** The lockfiles of a repository's default branch, up to a few folders deep. */
export async function bitbucketLockfiles(
  token: string,
  repo: { fullName: string; defaultBranch: string },
  doFetch: Fetch = fetch,
): Promise<string[]> {
  const files: { path: string; size?: number }[] = []
  let url: string | null =
    `/repositories/${repo.fullName}/src/${encodeURIComponent(repo.defaultBranch)}/?max_depth=${MAX_DEPTH}&pagelen=100`
  for (let page = 0; url && page < MAX_SRC_PAGES; page++) {
    const body = (await call(doFetch, token, url)) as Page<{
      type: string
      path: string
      size?: number
    }>
    for (const e of body.values ?? [])
      if (e.type === 'commit_file') files.push({ path: e.path, size: e.size })
    url = sameApi(body.next)
  }
  return lockfilePaths(files)
}

/** One file's text on the default branch. */
export async function bitbucketFile(
  token: string,
  repo: { fullName: string; defaultBranch: string },
  path: string,
  doFetch: Fetch = fetch,
): Promise<string> {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  const response = await doFetch(
    `${API}/repositories/${repo.fullName}/src/${encodeURIComponent(repo.defaultBranch)}/${encoded}`,
    { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) },
  )
  if (!response.ok) throw new CodeHostError(`Bitbucket answered ${response.status} for ${path}.`)
  return response.text()
}
