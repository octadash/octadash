'use server'

import { cleanScopes, createCode, isEmptyScopes, recordAudit, type TokenScopes } from '@octadash/db'
import { services } from '@/server/context'
import { backTo, checkAuthorize } from '@/server/oauth'
import { canManage, getViewer, listMemberships } from '@/server/session'

type Answer = { url: string } | { error: 'request' | 'org' | 'scopes' | 'signIn' }

const paramsOf = (query: string) => Object.fromEntries(new URLSearchParams(query))

/**
 * The person approved the app: the request is checked again (the page could
 * be old), the organization must be one they manage, and the code goes back
 * to the app's own address.
 */
export async function approveAppAction(
  query: string,
  orgId: string,
  scopes: TokenScopes,
): Promise<Answer> {
  const viewer = await getViewer()
  if (!viewer) return { error: 'signIn' }
  const check = await checkAuthorize(paramsOf(query))
  if (check.kind !== 'ok') return { error: 'request' }
  const orgs = await listMemberships(viewer.user.id)
  const org = orgs.find((o) => o.id === orgId)
  if (!org || !canManage(org.role)) return { error: 'org' }
  const clean = cleanScopes(scopes)
  if (isEmptyScopes(clean)) return { error: 'scopes' }
  const { request } = check
  const code = await createCode(services().db, {
    clientId: request.client.id,
    orgId: org.id,
    userId: viewer.user.id,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    scopes: clean,
  })
  await recordAudit(services().db, {
    orgId: org.id,
    actorId: viewer.user.id,
    actorName: viewer.user.name || viewer.user.email,
    via: 'panel',
    action: 'approve_app',
    targetId: request.client.id,
    targetName: request.client.name,
    detail: { scopes: clean },
  }).catch(() => {})
  return { url: backTo(request.redirectUri, { code, state: request.state }) }
}

/** The person said no: the app hears access_denied at its own address. */
export async function denyAppAction(query: string): Promise<Answer> {
  const check = await checkAuthorize(paramsOf(query))
  if (check.kind !== 'ok') return { error: 'request' }
  const { request } = check
  return {
    url: backTo(request.redirectUri, {
      error: 'access_denied',
      error_description: 'The person did not approve the connection.',
      state: request.state,
    }),
  }
}
