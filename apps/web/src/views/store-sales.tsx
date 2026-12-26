import type { StoreVendor } from '@octadash/db'
import { CircleCheckIcon, ClockIcon, TriangleAlertIcon } from 'lucide-react'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { AddVendorDialog, RemoveVendorDialog } from '@/components/store-vendor-forms'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * "Sales" of an App Store Connect account: the vendor numbers whose sales
 * reports Octadash reads into Money, how each reads, and the way to add or
 * remove one.
 */
export async function StoreSales({
  connection,
  vendors,
  manager,
}: {
  connection: string
  vendors: StoreVendor[]
  manager: boolean
}) {
  const [t, tc, format] = await Promise.all([
    getTranslations('stores.sales'),
    getTranslations('common'),
    getFormatter(),
  ])
  const now = new Date()
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="inline-flex items-center gap-1 font-semibold">
            {t('title')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </h2>
        </CardTitle>
        {manager && (
          <CardAction>
            <AddVendorDialog
              connection={connection}
              labels={{
                add: t('add'),
                title: t('addTitle'),
                body: t('addBody'),
                open: t('open'),
                number: t('number'),
                hint: t('numberHint'),
                submit: t('submit'),
                cancel: tc('cancel'),
              }}
            />
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {vendors.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul aria-label={t('listLabel')} className="flex flex-col divide-y divide-border">
            {vendors.map((v) => (
              <li
                key={v.number}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-2 text-sm"
              >
                <span className="font-mono">{v.number}</span>
                <span className="flex min-w-0 flex-1 items-start gap-1.5">
                  {v.error ? (
                    <>
                      <TriangleAlertIcon
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-error"
                      />
                      <span>
                        <span className="font-medium text-error">{t('failing')}</span>
                        <span className="block wrap-anywhere text-xs text-muted-foreground">
                          {v.error}
                        </span>
                      </span>
                    </>
                  ) : v.readAt ? (
                    <>
                      <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
                      {t('read', { time: format.relativeTime(v.readAt, now) })}
                    </>
                  ) : (
                    <>
                      <ClockIcon
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                      {t('waiting')}
                    </>
                  )}
                </span>
                {manager && (
                  <RemoveVendorDialog
                    connection={connection}
                    number={v.number}
                    labels={{
                      trigger: t('remove'),
                      label: t('removeLabel', { number: v.number }),
                      title: t('removeTitle', { number: v.number }),
                      body: t('removeBody'),
                      cancel: tc('cancel'),
                      confirm: t('removeConfirm'),
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
