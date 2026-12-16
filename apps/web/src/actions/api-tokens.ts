'use server'

import {
  cleanScopes,
  createApiToken,
  isEmptyScopes,
  revokeApiToken,
  type TokenScopes,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'

/**
 * A new token with what it may touch, resource by resource. It comes back
 * once, to copy; only its hash is kept. A token that may touch nothing is
 * refused.
 */
export async function createApiTokenAction(
  name: string,
  scopes: TokenScopes,
): Promise<{ token: string }> {
  const { org, user } = await requireManager()
  const clean = cleanScopes(scopes)
  if (isEmptyScopes(clean)) throw new Error('A token needs at least one item it can read.')
  const token = await createApiToken(services().db, org.id, user.id, name, clean)
  await audit('create_api_token', { name }, { scopes: clean })
  revalidatePath('/settings/api-tokens')
  return { token }
}

/** Stops a token at once: the next call with it gets 401. */
export async function revokeApiTokenAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  const row = /^[0-9a-f-]{36}$/i.test(id)
    ? await services()
        .db.selectFrom('api_token')
        .select(['name'])
        .where('org_id', '=', org.id)
        .where('id', '=', id)
        .executeTakeFirst()
    : undefined
  await revokeApiToken(services().db, org.id, id)
  if (row) await audit('revoke_api_token', { id, name: row.name })
  revalidatePath('/settings/api-tokens')
  return { done: true }
}
