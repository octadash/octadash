'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireViewer } from '@/server/session'

/**
 * Signs out one of your other sessions (a browser you left signed in). The
 * page sends the session's id; the token, which signs it in, never leaves the
 * server.
 */
export async function signOutSessionAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('settings.profilePage.sessions')
  const viewer = await requireViewer()
  const id = String(formData.get('id') ?? '')
  if (!id || id === viewer.session.id) return { error: t('notThis') }
  const { auth } = services()
  const h = await headers()
  const sessions = await auth.api.listSessions({ headers: h })
  const target = sessions.find((s) => s.id === id)
  if (!target) return { error: t('gone') }
  await auth.api.revokeSession({ body: { token: target.token }, headers: h })
  await audit('sign_out_sessions', {}, { count: 1 })
  revalidatePath('/settings/profile')
  return { done: true }
}

/** Signs out every session but this one. */
export async function signOutOtherSessionsAction(
  _: FormState,
  _form: FormData,
): Promise<FormState> {
  const viewer = await requireViewer()
  const { auth } = services()
  const h = await headers()
  const sessions = await auth.api.listSessions({ headers: h })
  const others = sessions.filter((s) => s.id !== viewer.session.id).length
  await auth.api.revokeOtherSessions({ headers: h })
  await audit('sign_out_sessions', {}, { count: others })
  revalidatePath('/settings/profile')
  return { done: true }
}
