import { hmacMatches, obj, parseBody, str, when } from './shared'
import type { DeployHookResult, DeployHookStatus, DeployPlatform } from './types'

/**
 * GitHub, by webhook on a repository or a whole organization: deployment
 * statuses (what GitHub Actions environments, Vercel, Netlify, Render and
 * others report to GitHub) and published releases. Signed with
 * `X-Hub-Signature-256`, an HMAC-SHA256 of the body with the secret
 * Octadash made.
 */

const STATES: Record<string, DeployHookStatus> = {
  queued: 'queued',
  pending: 'queued',
  waiting: 'queued',
  in_progress: 'running',
  success: 'finished',
  failure: 'failed',
  error: 'failed',
}

/** The body as JSON, also when the webhook was set to send a form (payload=...). */
function json(body: string, headers: Headers) {
  const type = headers.get('content-type') ?? ''
  if (type.includes('application/x-www-form-urlencoded')) {
    return parseBody(new URLSearchParams(body).get('payload') ?? '')
  }
  return parseBody(body)
}

export const github: DeployPlatform = {
  id: 'github',
  name: 'GitHub',
  secretBy: 'octadash',
  targetWord: { en: 'repository', 'pt-BR': 'repositório' },
  guide: {
    url: 'https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks',
    steps: [
      {
        en: 'In GitHub, open the repository (or your organization, to cover every repository) › Settings › Webhooks › Add webhook.',
        'pt-BR':
          'No GitHub, abra o repositório (ou a sua organização, para cobrir todos os repositórios) › Settings › Webhooks › Add webhook.',
      },
      {
        en: 'Paste the payload URL and the secret below. Content type: application/json.',
        'pt-BR': 'Cole a payload URL e o secret abaixo. Content type: application/json.',
      },
      {
        en: 'Choose "Let me select individual events", tick Deployment statuses and Releases, and save.',
        'pt-BR':
          'Escolha "Let me select individual events", marque Deployment statuses e Releases, e salve.',
      },
    ],
  },

  verify({ body, headers }, secret) {
    const given = headers.get('x-hub-signature-256') ?? ''
    return given.startsWith('sha256=') && hmacMatches('sha256', secret, body, given.slice(7))
  },

  parse({ body, headers, received }): DeployHookResult {
    const event = headers.get('x-github-event') ?? ''
    const payload = json(body, headers)
    const repo = obj(payload.repository)
    const target = str(repo.full_name)
      ? { id: str(repo.full_name), name: str(repo.full_name), link: str(repo.html_url) || null }
      : null
    if (event === 'ping') return { kind: 'target', target, event }
    if (!target) return { kind: 'other', event }

    if (event === 'deployment' || event === 'deployment_status') {
      const deployment = obj(payload.deployment)
      const status = obj(payload.deployment_status)
      const state = event === 'deployment' ? 'queued' : str(status.state)
      const mapped = STATES[state]
      // "inactive" only says a newer deploy replaced it: nothing moved.
      if (!mapped || !str(deployment.id)) return { kind: 'other', event }
      const started = when(deployment.created_at, received)
      const ended = mapped === 'finished' || mapped === 'failed'
      return {
        kind: 'deploy',
        event,
        target,
        deploy: {
          key: `${target.id}#deployment:${str(deployment.id)}`,
          environment: str(status.environment) || str(deployment.environment),
          status: mapped,
          version: '',
          commit: str(deployment.sha),
          message: str(deployment.description) || str(status.description),
          ref: str(deployment.ref),
          author: str(obj(deployment.creator).login),
          url: str(status.target_url) || str(status.log_url) || str(status.environment_url) || null,
          startedAt: started,
          finishedAt: ended ? when(status.created_at, received) : null,
        },
      }
    }

    if (event === 'release') {
      const release = obj(payload.release)
      if (str(payload.action) !== 'published' || release.draft === true || !str(release.id))
        return { kind: 'other', event }
      const at = when(release.published_at, received)
      return {
        kind: 'deploy',
        event,
        target,
        deploy: {
          key: `${target.id}#release:${str(release.id)}`,
          environment: release.prerelease === true ? 'prerelease' : 'release',
          status: 'finished',
          version: str(release.tag_name),
          commit: '',
          message: str(release.name) || str(release.tag_name),
          ref: str(release.target_commitish),
          author: str(obj(release.author).login),
          url: str(release.html_url) || null,
          startedAt: at,
          finishedAt: at,
        },
      }
    }
    return { kind: 'other', event }
  },
}
