import { hmacMatches, obj, parseBody, str, when } from './shared'
import type { DeployHookResult, DeployHookStatus, DeployPlatform } from './types'

/**
 * Vercel, by an account webhook (Pro and Enterprise teams): deployments
 * created, ready, failed, cancelled and promoted. Signed with
 * `x-vercel-signature`, an HMAC-SHA1 of the body with the secret Vercel shows
 * once when the webhook is made. On the Hobby plan, Vercel's GitHub app
 * reports each deploy to GitHub, so the GitHub webhook covers it.
 */

const TYPES: Record<string, DeployHookStatus> = {
  'deployment.created': 'running',
  'deployment.succeeded': 'finished',
  'deployment.ready': 'finished',
  'deployment.promoted': 'finished',
  'deployment.error': 'failed',
  'deployment.canceled': 'cancelled',
  // The event names before Vercel's current ones, still sent to old webhooks.
  deployment: 'running',
  'deployment-ready': 'finished',
  'deployment-error': 'failed',
  'deployment-canceled': 'cancelled',
}

/** The commit facts Vercel keeps for each git provider. */
const META = ['github', 'gitlab', 'bitbucket'] as const

export const vercel: DeployPlatform = {
  id: 'vercel',
  name: 'Vercel',
  secretBy: 'platform',
  targetWord: { en: 'project', 'pt-BR': 'projeto' },
  guide: {
    url: 'https://vercel.com/docs/webhooks',
    steps: [
      {
        en: 'In Vercel, open your team › Settings › Webhooks (Pro and Enterprise teams).',
        'pt-BR': 'Na Vercel, abra o seu time › Settings › Webhooks (times Pro e Enterprise).',
      },
      {
        en: 'Tick Deployment Created, Succeeded, Promoted, Error and Cancelled, choose the projects, paste the endpoint URL below and create it.',
        'pt-BR':
          'Marque Deployment Created, Succeeded, Promoted, Error e Cancelled, escolha os projetos, cole a URL abaixo e crie.',
      },
      {
        en: 'Vercel shows a secret once: paste it here in "Paste Vercel\'s secret".',
        'pt-BR': 'A Vercel mostra um secret uma vez só: cole aqui em "Colar o secret da Vercel".',
      },
    ],
  },

  verify({ body, headers }, secret) {
    return hmacMatches('sha1', secret, body, headers.get('x-vercel-signature') ?? '')
  },

  parse({ body, received }): DeployHookResult {
    const event = parseBody(body)
    const type = str(event.type)
    const status = TYPES[type]
    const payload = obj(event.payload)
    const deployment = obj(payload.deployment)
    const projectId = str(obj(payload.project).id) || str(payload.projectId)
    if (!status || !str(deployment.id) || !projectId) return { kind: 'other', event: type }
    const links = obj(payload.links)
    const meta = obj(deployment.meta)
    const git = META.find((p) => str(meta[`${p}CommitSha`])) ?? 'github'
    const at = when(event.createdAt, received)
    const ended = status !== 'running'
    const environment =
      type === 'deployment.promoted' ? 'production' : str(payload.target) || 'preview'
    return {
      kind: 'deploy',
      event: type,
      target: {
        id: projectId,
        name: str(deployment.name) || projectId,
        link: str(links.project) || null,
      },
      deploy: {
        key: str(deployment.id),
        environment,
        status,
        version: '',
        commit: str(meta[`${git}CommitSha`]),
        message: str(meta[`${git}CommitMessage`]),
        ref: str(meta[`${git}CommitRef`]),
        author: str(meta[`${git}CommitAuthorLogin`]) || str(meta[`${git}CommitAuthorName`]),
        url: str(links.deployment) || null,
        startedAt: at,
        finishedAt: ended ? at : null,
      },
    }
  },
}
