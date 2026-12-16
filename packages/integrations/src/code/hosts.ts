import { bitbucketFile, bitbucketLockfiles, bitbucketRepos, bitbucketWhoAmI } from './bitbucket'
import { githubFile, githubLockfiles, githubRepos, githubWhoAmI, type HostRepo } from './github'
import { gitlabFile, gitlabLockfiles, gitlabRepos, gitlabWhoAmI } from './gitlab'

/** The code hosts Octadash reads lockfiles from. */
export const CODE_HOST_KINDS = ['github', 'gitlab', 'bitbucket'] as const
export type CodeHostKind = (typeof CODE_HOST_KINDS)[number]

export const isCodeHostKind = (value: string): value is CodeHostKind =>
  (CODE_HOST_KINDS as readonly string[]).includes(value)

/** One connection: its kind, its token and, for a self-managed GitLab, its address. */
export interface HostAuth {
  kind: CodeHostKind
  token: string
  baseUrl?: string | null
}

type Where = { fullName: string; defaultBranch: string }

/** The same four questions, asked of whichever host a connection is. */
export interface CodeHostClient {
  whoAmI(host: HostAuth): Promise<string>
  repos(host: HostAuth): Promise<HostRepo[]>
  lockfiles(host: HostAuth, repo: Where): Promise<string[]>
  file(host: HostAuth, repo: Where, path: string): Promise<string>
}

export function codeHostClient(doFetch: typeof fetch = fetch): CodeHostClient {
  const gitlab = (host: HostAuth) => ({ token: host.token, baseUrl: host.baseUrl })
  return {
    whoAmI: (host) =>
      host.kind === 'gitlab'
        ? gitlabWhoAmI(gitlab(host), doFetch)
        : host.kind === 'bitbucket'
          ? bitbucketWhoAmI(host.token, doFetch)
          : githubWhoAmI(host.token, doFetch),
    repos: (host) =>
      host.kind === 'gitlab'
        ? gitlabRepos(gitlab(host), doFetch)
        : host.kind === 'bitbucket'
          ? bitbucketRepos(host.token, doFetch)
          : githubRepos(host.token, doFetch),
    lockfiles: (host, repo) =>
      host.kind === 'gitlab'
        ? gitlabLockfiles(gitlab(host), repo, doFetch)
        : host.kind === 'bitbucket'
          ? bitbucketLockfiles(host.token, repo, doFetch)
          : githubLockfiles(host.token, repo, doFetch),
    file: (host, repo, path) =>
      host.kind === 'gitlab'
        ? gitlabFile(gitlab(host), repo, path, doFetch)
        : host.kind === 'bitbucket'
          ? bitbucketFile(host.token, repo, path, doFetch)
          : githubFile(host.token, repo, path, doFetch),
  }
}
