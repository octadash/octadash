import { CircleCheckIcon, TriangleAlertIcon } from 'lucide-react'
import { getTranslations } from 'next-intl/server'

/**
 * What happened to the webhook Octadash added in the gateway on its own,
 * right after connecting (`?webhook=created` or `?webhook=failed&why=`).
 */
export async function WebhookNotice({
  search,
  gateway,
}: {
  search: Record<string, string | string[] | undefined>
  gateway: string
}) {
  const t = await getTranslations('moneySetup')
  const state = search.webhook
  if (state !== 'created' && state !== 'failed') return null
  const why = typeof search.why === 'string' ? search.why.slice(0, 200) : ''
  return state === 'created' ? (
    <p role="status" className="flex gap-2 rounded-lg border border-ok/40 bg-ok/10 p-3 text-sm">
      <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
      {t('webhookCreated', { gateway })}
    </p>
  ) : (
    <p role="alert" className="flex gap-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      {t('webhookFailedAfter', { gateway, message: why })}
    </p>
  )
}
