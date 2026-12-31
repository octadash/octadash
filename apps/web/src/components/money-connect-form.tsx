'use client'

import { CircleCheckIcon, ShieldCheckIcon, TriangleAlertIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useState, useTransition } from 'react'
import { connectMoneyAction, type KeyTest, testMoneyKeyAction } from '@/actions/money'
import { ActionForm } from './action-form'
import { Option } from './choice'
import { CopyField } from './copy-field'
import { Field } from './field'
import { MoneyRuleFields } from './money-rule-fields'
import { SetupGuide } from './setup-guide'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
import { Input } from './ui/input'

export interface GatewayChoice {
  id: 'stripe' | 'asaas' | 'abacatepay' | 'paddle' | 'revenuecat'
  name: string
  keyPlaceholder: string
  /** In the viewer's language. */
  keyHelp: string
  /** Where the key is made and how, in the viewer's language. */
  keyGuide: { url: string; steps: string[] }
  /** Where the webhook is added by hand and how. */
  webhookGuide: { url: string; steps: string[] }
  /** Octadash adds the webhook itself with the key (Asaas, AbacatePay). */
  autoWebhook: boolean
  hasProducts: boolean
  /** One key serves several apps (RevenueCat): By app is the first rule. */
  hasApps: boolean
  /** Payments arrive only by webhook (RevenueCat): nothing to import. */
  webhookOnly: boolean
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-secondary text-sm font-semibold"
      >
        {n}
      </span>
      <section className="flex min-w-0 flex-1 flex-col gap-3 pb-2">
        <h3 className="font-medium">{title}</h3>
        {children}
      </section>
    </li>
  )
}

/**
 * What the gateway's key can do, said before it is pasted. An Asaas key can
 * also charge (Asaas has no read-only keys), so its note is a warning.
 */
function KeyNote({ risky, title, body }: { risky: boolean; title: string; body: string }) {
  const Icon = risky ? TriangleAlertIcon : ShieldCheckIcon
  return (
    <div
      className={
        risky
          ? 'flex gap-3 rounded-lg border border-warn/40 bg-warn/10 p-4 text-sm'
          : 'flex gap-3 rounded-lg border bg-muted/40 p-4 text-sm'
      }
    >
      <Icon className={`mt-0.5 size-4 shrink-0 ${risky ? 'text-warn' : 'text-ok'}`} aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{body}</p>
      </div>
    </div>
  )
}

/**
 * Connect a payment gateway, as closed in the Money canvas: gateway, a
 * read-only key checked before saving, which payments are this product's,
 * the webhook for live updates and the 12-month import. Without a product
 * (from Integrations) the account is the organization's and serves no
 * product yet: its page comes next, where each product gets its rule.
 */
export function MoneyConnectForm({
  slug,
  product,
  gateways,
  token,
  hookToken,
  hooksUrl,
}: {
  /** The product it serves right away; omitted from Integrations. */
  slug?: string
  product?: string
  gateways: GatewayChoice[]
  /** The webhook URL's token, made on the page so the URL can be added before saving. */
  token: string
  /** The token Asaas (access token), AbacatePay (secret) or RevenueCat (authorization header) sends with each webhook. */
  hookToken: string
  /** `${OCTADASH_URL}/hooks`. */
  hooksUrl: string
}) {
  const t = useTranslations('moneySetup')
  const [gatewayId, setGatewayId] = useState<GatewayChoice['id']>('stripe')
  const [key, setKey] = useState('')
  const [test, setTest] = useState<(KeyTest & { key: string; gateway: string }) | null>(null)
  const [testing, startTest] = useTransition()
  const gateway = gateways.find((g) => g.id === gatewayId) ?? (gateways[0] as GatewayChoice)
  const tested = test && test.key === key.trim() && test.gateway === gateway.id ? test : null
  const webhookUrl = `${hooksUrl}/${gateway.id}/${token}`
  const copy = { copyLabel: t('copy'), copiedLabel: t('copied') }
  // Step numbers: the rule is a step only when a product is known.
  const step = slug && product ? [1, 2, 3, 4, 5] : [1, 2, 0, 3, 4]

  return (
    <ActionForm action={connectMoneyAction}>
      {slug && <input type="hidden" name="slug" value={slug} />}
      <input type="hidden" name="token" value={token} />
      <ol className="flex flex-col gap-5">
        <Step n={step[0] as number} title={t('steps.gateway')}>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">{t('steps.gateway')}</legend>
            <div className="flex flex-wrap gap-2">
              {gateways.map((g) => (
                <Option
                  key={g.id}
                  name="gateway"
                  value={g.id}
                  checked={g.id === gateway.id}
                  onChange={() => setGatewayId(g.id)}
                >
                  {g.name}
                </Option>
              ))}
              {['Mercado Pago', 'Hotmart'].map((name) => (
                <Option
                  key={name}
                  name="later"
                  checked={false}
                  disabled
                  badge={t('later')}
                  onChange={() => {}}
                >
                  {name}
                </Option>
              ))}
            </div>
          </fieldset>
          <Field label={t('name')} hint={t('nameHint')}>
            <Input
              name="name"
              maxLength={80}
              placeholder={t('namePlaceholder', { gateway: gateway.name })}
            />
          </Field>
        </Step>

        <Step n={step[1] as number} title={t('steps.key')}>
          <SetupGuide
            url={gateway.keyGuide.url}
            steps={gateway.keyGuide.steps}
            open={t('openGateway', { gateway: gateway.name })}
            title={t('keySteps', { gateway: gateway.name })}
          />
          <KeyNote
            risky={gateway.id === 'asaas'}
            title={t(`keyNote.${gateway.id}.title`)}
            body={t(`keyNote.${gateway.id}.body`)}
          />
          <Field
            label={t('key', { gateway: gateway.name })}
            hint={t('keyHint')}
            info={{
              label: t('keyInfoLabel'),
              title: t('key', { gateway: gateway.name }),
              body: gateway.keyHelp,
            }}
          >
            <Input
              type="password"
              name="key"
              required
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder={gateway.keyPlaceholder}
              className="font-mono"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={!key.trim() || testing}
              onClick={() =>
                startTest(async () => {
                  const keyNow = key.trim()
                  const result = await testMoneyKeyAction({
                    gateway: gateway.id,
                    key: keyNow,
                  })
                  setTest({ ...result, key: keyNow, gateway: gateway.id })
                })
              }
            >
              {testing ? t('testing') : t('test')}
            </Button>
            <p role="status" className="flex min-w-0 items-center gap-1.5 text-sm">
              {tested &&
                (tested.ok ? (
                  <>
                    <CircleCheckIcon className="size-4 shrink-0 text-ok" aria-hidden />
                    <span className="text-ok">
                      {gateway.hasProducts
                        ? t('testOkProducts', { count: tested.products.length })
                        : t('testOk')}
                    </span>
                  </>
                ) : (
                  <>
                    <TriangleAlertIcon className="size-4 shrink-0 text-error" aria-hidden />
                    <span className="text-error">
                      {t('testFailed', { message: tested.message ?? '' })}
                    </span>
                  </>
                ))}
            </p>
          </div>
        </Step>

        {slug && product && (
          <Step n={step[2] as number} title={t('steps.rule', { product })}>
            <MoneyRuleFields
              key={gateway.id}
              gateway={gateway}
              product={product}
              products={tested?.ok && tested.products.length > 0 ? tested.products : null}
              apps={tested?.ok && tested.apps.length > 0 ? tested.apps : null}
            />
          </Step>
        )}

        <Step n={step[3] as number} title={t('steps.webhook')}>
          {gateway.autoWebhook ? (
            <>
              <p className="flex gap-2 text-sm">
                <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
                {t('webhookAuto', { gateway: gateway.name })}
              </p>
              <input type="hidden" name="webhookSecret" value={hookToken} />
              <details className="rounded-lg border border-border px-4 py-2 open:pb-4">
                <summary className="cursor-pointer text-sm font-medium">
                  {t('webhookByHand')}
                </summary>
                <div className="flex flex-col gap-3 pt-3">
                  <SetupGuide
                    url={gateway.webhookGuide.url}
                    steps={gateway.webhookGuide.steps}
                    open={t('openGateway', { gateway: gateway.name })}
                    title={t('webhookSteps', { gateway: gateway.name })}
                  />
                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium">{t('webhookUrl')}</span>
                    <CopyField value={webhookUrl} label={t('webhookUrl')} {...copy} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium">{t('asaasToken')}</span>
                    <CopyField value={hookToken} label={t('asaasToken')} {...copy} />
                  </div>
                </div>
              </details>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{t(`webhook.${gateway.id}`)}</p>
              <SetupGuide
                url={gateway.webhookGuide.url}
                steps={gateway.webhookGuide.steps}
                open={t('openGateway', { gateway: gateway.name })}
                title={t('webhookSteps', { gateway: gateway.name })}
              />
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t('webhookUrl')}</span>
                <CopyField value={webhookUrl} label={t('webhookUrl')} {...copy} />
              </div>
              {gateway.id === 'revenuecat' ? (
                <div className="flex flex-col gap-1.5">
                  <input type="hidden" name="webhookSecret" value={hookToken} />
                  <span className="text-sm font-medium">{t('revenuecatToken')}</span>
                  <CopyField value={hookToken} label={t('revenuecatToken')} {...copy} />
                  <span className="text-xs text-muted-foreground">{t('revenuecatTokenHint')}</span>
                </div>
              ) : (
                <Field label={t('signingSecret')} hint={t(`signingSecretHint.${gateway.id}`)}>
                  <Input
                    type="password"
                    name="webhookSecret"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={gateway.id === 'stripe' ? 'whsec_...' : 'pdl_ntfset_...'}
                    className="font-mono"
                  />
                </Field>
              )}
            </>
          )}
        </Step>

        <Step n={step[4] as number} title={t('steps.history')}>
          <p className="text-sm text-muted-foreground">
            {gateway.webhookOnly
              ? t('historyWebhook', { gateway: gateway.name })
              : slug
                ? t('history')
                : t('historyAccount')}
          </p>
          <SubmitButton className="self-start">
            {slug ? t('connect') : t('connectAccount')}
          </SubmitButton>
        </Step>
      </ol>
    </ActionForm>
  )
}
