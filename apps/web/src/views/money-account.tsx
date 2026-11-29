import type { ConnectionRow, ConnectionRule } from '@octadash/db'
import { moneyGateway } from '@octadash/integrations'
import { TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { CopyField } from '@/components/copy-field'
import {
  MoneyAddProductForm,
  MoneyKeysForm,
  MoneyRuleForm,
  MoneyWebhookButton,
  StopMoneyDialog,
} from '@/components/money-connection-forms'
import { SetupGuide } from '@/components/setup-guide'
import { WebhookNotice } from '@/components/webhook-notice'
import { guideIn } from '@/server/connection-setup'
import { moneyChoices, withChosenApps } from '@/server/money-choices'

interface Gateway {
  id: string
  name: string
  hasProducts: boolean
  hasApps?: boolean
}

/**
 * A payment account's page, below its name: the webhook it listens on, its
 * keys, and every product it serves with the rule that picks its payments.
 * Each rule is the same one the product's Money page edits, so both pages
 * always show the same thing; a product can be added or stopped here too.
 */
export async function MoneyAccountSection({
  connection,
  gateway,
  rules,
  products,
  manager,
  hooksUrl,
  search,
}: {
  connection: ConnectionRow
  gateway: Gateway
  rules: { projectId: string; mode: string; values: string[] }[]
  products: { id: string; name: string; slug: string }[]
  manager: boolean
  /** `${OCTADASH_URL}/hooks`. */
  hooksUrl: string
  /** The page's search, for the result of the webhook added on connecting. */
  search: Record<string, string | string[] | undefined>
}) {
  const [t, tm, format, locale] = await Promise.all([
    getTranslations('accounts.money'),
    getTranslations('moneySetup'),
    getFormatter(),
    getLocale(),
  ])
  const full = moneyGateway(gateway.id)
  const auto = Boolean(full?.createWebhook)
  const guide = full ? guideIn(full.webhookGuide, locale) : null
  const byId = new Map(products.map((p) => [p.id, p]))
  const served = rules.flatMap((r) => {
    const product = byId.get(r.projectId)
    return product ? [{ ...r, product }] : []
  })
  const free = products.filter((p) => !rules.some((r) => r.projectId === p.id))
  const allTaken = rules.some((r) => r.mode === 'all')
  const webhookUrl = `${hooksUrl}/${gateway.id}/${connection.webhook_token}`
  // The apps of a RevenueCat account, read with its key, for By app and to name them.
  const apps = gateway.hasApps && manager ? (await moneyChoices(connection)).apps : null
  const appNames = new Map((apps ?? []).map((a) => [a.id, a.name]))
  const shown = (r: { mode: string; values: string[] }) =>
    r.mode === 'apps' ? r.values.map((v) => appNames.get(v) ?? v) : r.values

  return (
    <div className="flex flex-col gap-6">
      <WebhookNotice search={search} gateway={gateway.name} />
      <section
        aria-labelledby="money-products"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
      >
        <div className="flex flex-col gap-1">
          <h2 id="money-products" className="font-semibold">
            {t('title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('body')}</p>
        </div>
        {served.length === 0 ? (
          <p
            role="status"
            className="flex gap-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm"
          >
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
            {t('none')}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {served.map((r) => (
              <li key={r.projectId} className="flex flex-col gap-2 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <Link
                    href={`/p/${r.product.slug}/money`}
                    className="font-medium text-brand underline-offset-4 hover:underline"
                  >
                    {r.product.name}
                  </Link>
                  <span className="text-sm text-muted-foreground">
                    {t(`rule.${r.mode}`, { count: r.values.length })}
                    {r.values.length > 0 && r.values.length <= 3 && (
                      <>
                        {': '}
                        <span className={r.mode === 'apps' ? 'text-xs' : 'font-mono text-xs'}>
                          {format.list(shown(r), { type: 'conjunction' })}
                        </span>
                      </>
                    )}
                  </span>
                </div>
                {manager && (
                  <div className="flex flex-wrap items-start gap-2">
                    <details className="min-w-0 flex-1 rounded-lg border border-border px-4 py-2 open:pb-4">
                      <summary className="cursor-pointer text-sm font-medium">
                        {t('changeRule', { product: r.product.name })}
                      </summary>
                      <div className="pt-3">
                        <MoneyRuleForm
                          of={{ project: r.projectId }}
                          connectionId={connection.id}
                          gateway={gateway}
                          product={r.product.name}
                          rule={
                            (r.mode === 'all'
                              ? { mode: 'all' }
                              : { mode: r.mode, values: r.values }) as ConnectionRule
                          }
                          apps={withChosenApps(apps, r.mode === 'apps' ? r.values : [])}
                        />
                      </div>
                    </details>
                    <StopMoneyDialog
                      of={{ project: r.projectId }}
                      connectionId={connection.id}
                      name={connection.name}
                      product={r.product.name}
                      others={served.length - 1}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && free.length > 0 && (
          <details
            className="rounded-lg border border-border px-4 py-2 open:pb-4"
            open={served.length === 0}
          >
            <summary className="cursor-pointer text-sm font-medium">{t('add')}</summary>
            <div className="pt-3">
              <MoneyAddProductForm
                key={free.map((p) => p.id).join(',')}
                connectionId={connection.id}
                gateway={gateway}
                products={free.map((p) => ({ id: p.id, name: p.name }))}
                allTaken={allTaken}
                apps={apps}
              />
            </div>
          </details>
        )}
        {manager && products.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('noProductsYet')}</p>
        )}
      </section>

      <section
        aria-labelledby="money-webhook"
        className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
      >
        <h2 id="money-webhook" className="font-semibold">
          {tm('steps.webhook')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {connection.webhook_at
            ? tm('state.webhookAt', {
                time: format.relativeTime(connection.webhook_at, new Date()),
              })
            : full?.webhookOnly
              ? tm('state.noWebhookOnly', { gateway: gateway.name })
              : tm('state.noWebhook')}
        </p>
        {auto && <p className="text-sm">{tm('webhookAutoAccount', { gateway: gateway.name })}</p>}
        {auto && manager && (
          <MoneyWebhookButton connectionId={connection.id} gateway={gateway.name} />
        )}
        {!auto && guide && (
          <SetupGuide
            url={guide.url}
            steps={guide.steps}
            open={tm('openGateway', { gateway: gateway.name })}
            title={tm('webhookSteps', { gateway: gateway.name })}
          />
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{tm('webhookUrl')}</span>
          <CopyField
            value={webhookUrl}
            label={tm('webhookUrl')}
            copyLabel={tm('copy')}
            copiedLabel={tm('copied')}
          />
        </div>
        {manager && (
          <details className="rounded-lg border border-border px-4 py-2 open:pb-4">
            <summary className="cursor-pointer text-sm font-medium">{tm('updateKeys')}</summary>
            <div className="pt-3">
              <MoneyKeysForm connectionId={connection.id} gateway={gateway} />
            </div>
          </details>
        )}
      </section>
    </div>
  )
}
