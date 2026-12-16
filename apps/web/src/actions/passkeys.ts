'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'

const idSchema = z.object({ id: z.string().min(1) })

/** Removes one of your passkeys. Better Auth refuses a passkey that is someone else's. */
export async function deletePasskeyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  await requireOrg()
  const parsed = idSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  try {
    await services().auth.api.deletePasskey({
      body: { id: parsed.data.id },
      headers: await headers(),
    })
  } catch {
    return { error: t('generic') }
  }
  await audit('delete_passkey', { id: parsed.data.id })
  revalidatePath('/settings/profile')
  return { done: true }
}
