import { connectionByToken, markConnection, noteDeployTarget, saveDeploy } from '@octadash/db'
import { DeployHookBodyError, deployPlatform } from '@octadash/integrations'
import { services } from '@/server/context'
import { deploySecret } from '@/server/deploys'

/** A webhook body larger than this is not a deploy; GitHub caps its own at 25 MB. */
const MAX_BODY = 5 * 1024 * 1024

/**
 * Deploy webhooks: /hooks/deploys/<github|vercel>/<token>. The token finds
 * the organization's connection; the platform's signature, checked with the
 * connection's secret, proves it came from there. Each deploy is kept with
 * what the platform said and moves as later webhooks arrive; the repository
 * or project it names is listed so a person gives it its product. Events
 * that are not deploys (a push someone ticked too) are answered and not
 * kept: the setup asks only for deploy events.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ platform: string; token: string }> },
) {
  const { platform: id, token } = await params
  const platform = deployPlatform(id)
  if (!platform || !/^[a-f0-9]{32,64}$/.test(token)) return new Response(null, { status: 404 })
  const { db } = services()
  const connection = await connectionByToken(db, platform.id, token)
  if (!connection) return new Response(null, { status: 404 })

  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 })
  const received = new Date()
  const body = await request.text()
  if (body.length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 })
  const secret = deploySecret(connection)
  if (!secret) {
    return Response.json(
      { error: `paste ${platform.name}'s webhook secret in Octadash first` },
      { status: 401 },
    )
  }
  const input = { body, headers: request.headers, received }
  if (!platform.verify(input, secret))
    return Response.json({ error: 'bad signature' }, { status: 401 })

  try {
    const result = platform.parse(input)
    if (result.kind === 'other') {
      await markConnection(db, connection.id, { status: 'ok', webhookAt: received })
      return Response.json({ received: true, kept: false, event: result.event }, { status: 202 })
    }
    const target = result.target
    const projectId = target
      ? await noteDeployTarget(db, {
          orgId: connection.org_id,
          connectionId: connection.id,
          target: target.id,
          name: target.name,
          link: target.link,
        })
      : null
    if (result.kind === 'deploy' && target) {
      const { deploy } = result
      await saveDeploy(db, {
        orgId: connection.org_id,
        projectId,
        connectionId: connection.id,
        source: platform.id,
        target: target.id,
        key: deploy.key,
        environment: deploy.environment,
        status: deploy.status,
        version: deploy.version,
        commit: deploy.commit,
        message: deploy.message,
        ref: deploy.ref,
        author: deploy.author,
        url: deploy.url,
        startedAt: deploy.startedAt,
        finishedAt: deploy.finishedAt,
        data: { event: result.event, body: JSON.parse(bodyJson(body, request.headers)) },
      })
    }
    await markConnection(db, connection.id, {
      status: 'ok',
      lastError: null,
      webhookAt: received,
    })
    return Response.json({ received: true })
  } catch (err) {
    if (err instanceof DeployHookBodyError)
      return Response.json({ error: 'expected the platform JSON' }, { status: 400 })
    console.error('deploy webhook failed', {
      platform: platform.id,
      connection: connection.id,
      err,
    })
    return Response.json({ error: 'could not store it; send it again' }, { status: 500 })
  }
}

/** The JSON text of the body, also when GitHub sent it as a form. */
function bodyJson(body: string, headers: Headers): string {
  if ((headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded'))
    return new URLSearchParams(body).get('payload') ?? '{}'
  return body
}
