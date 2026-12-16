import { call } from './shared'
import { type Tracker, TrackerError } from './types'

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
})

/** GitHub Issues: a fine-grained token with Issues read and write on the repository. */
export const githubIssues: Tracker = {
  id: 'github_issues',
  name: 'GitHub Issues',
  placeWord: { en: 'Repository', 'pt-BR': 'Repositório' },
  placeExample: 'acme/shop',
  tokenHelp: {
    en: 'In GitHub, Settings › Developer settings › Fine-grained tokens › Generate new token. Pick only this repository and give it Issues: Read and write. Nothing else.',
    'pt-BR':
      'No GitHub, Settings › Developer settings › Fine-grained tokens › Generate new token. Escolha só este repositório e dê Issues: Read and write. Nada mais.',
  },

  async check({ place }, token, ctx) {
    if (!REPO.test(place)) throw new TrackerError('Give the repository as owner/name.')
    const repo = await call(ctx, `https://api.github.com/repos/${place}`, {
      headers: headers(token),
    })
    if (repo.has_issues === false) throw new TrackerError('Issues are off on this repository.')
    return String(repo.full_name ?? place)
  },

  async open({ place }, token, issue, ctx) {
    if (!REPO.test(place)) throw new TrackerError('Give the repository as owner/name.')
    const made = await call(ctx, `https://api.github.com/repos/${place}/issues`, {
      method: 'POST',
      headers: headers(token),
      body: { title: issue.title, body: issue.body },
    })
    return { id: String(made.id), key: `#${made.number}`, url: String(made.html_url) }
  },
}
