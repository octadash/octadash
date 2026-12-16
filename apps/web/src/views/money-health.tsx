import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { MoneyHealth } from '@/lib/money-health'
import { cn } from '@/lib/utils'
import type { MoneyData } from '@/server/money'

/** Reasons the panel words itself; any other shows as the gateway wrote it. */
const KNOWN_REASONS = new Set([
  'card_declined',
  'generic_decline',
  'insufficient_funds',
  'expired_card',
  'incorrect_cvc',
  'incorrect_number',
  'processing_error',
  'do_not_honor',
  'fraudulent',
  'lost_card',
  'stolen_card',
  'authentication_required',
  'billing_issue',
  'declined',
  'past_due',
  'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
  'other',
  '',
])

/**
 * What goes wrong with the money: charges open, late and refused (with the
 * reasons), refunds and chargebacks, and how many trials turned into a paid
 * subscription. Amounts in the organization's currency.
 */
export async function MoneyHealthCards({
  health: h,
  money,
  locale,
  timeZone,
}: {
  health: MoneyHealth
  money: (minor: number) => string
  locale: string
  timeZone: string
}) {
  const t = await getTranslations('moneyArea.health')
  const number = (n: number) => new Intl.NumberFormat(locale).format(n)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`
  const since = (date: Date | null) =>
    date
      ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone }).format(date)
      : ''
  const reason = (code: string) =>
    KNOWN_REASONS.has(code) ? t(`reasons.${code || 'none'}`) : code.replaceAll('_', ' ')
  /** "2 charges" over the amount, so long amounts do not squeeze the labels. */
  const charges = (s: { count: number; amount: number }) => (
    <>
      {t('charges', { count: s.count, n: number(s.count) })}
      <span className="block text-xs text-muted-foreground">{money(s.amount)}</span>
    </>
  )

  const problems = h.pending.count + h.overdue.count + h.declined.count
  const disputes = h.chargebacks.open.count + h.chargebacks.won.count + h.chargebacks.lost.count

  return (
    <section
      aria-label={t('label')}
      className={cn('grid gap-6', h.trials ? 'lg:grid-cols-3' : 'lg:grid-cols-2')}
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            <h2 className="text-base font-semibold">{t('problems.title')}</h2>
            <InfoTip label={t('problems.infoLabel')} title={t('problems.title')}>
              {t('problems.info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {problems === 0 ? (
            <p className="text-sm text-muted-foreground">{t('problems.empty')}</p>
          ) : (
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
              {h.overdue.count > 0 && (
                <div className="contents">
                  <dt>
                    {t('problems.overdue')}
                    <span className="block text-xs text-muted-foreground">
                      {t('problems.oldest', { date: since(h.overdue.oldest) })}
                    </span>
                  </dt>
                  <dd className="text-right tabular-nums text-warn">{charges(h.overdue)}</dd>
                </div>
              )}
              {h.pending.count > 0 && (
                <div className="contents">
                  <dt>{t('problems.pending')}</dt>
                  <dd className="text-right tabular-nums">{charges(h.pending)}</dd>
                </div>
              )}
              {h.declined.count > 0 && (
                <>
                  <div className="contents">
                    <dt className="font-medium">{t('problems.declined')}</dt>
                    <dd className="text-right font-medium tabular-nums text-error">
                      {charges(h.declined)}
                    </dd>
                  </div>
                  {h.declined.reasons.map((r) => (
                    <div key={r.reason} className="contents">
                      <dt className="pl-3 text-muted-foreground">{reason(r.reason)}</dt>
                      <dd className="text-right text-muted-foreground tabular-nums">
                        {number(r.count)}
                      </dd>
                    </div>
                  ))}
                </>
              )}
            </dl>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            <h2 className="text-base font-semibold">{t('refunds.title')}</h2>
            <InfoTip label={t('refunds.infoLabel')} title={t('refunds.title')}>
              {t('refunds.info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {h.refunds.count === 0 && disputes === 0 ? (
            <p className="text-sm text-muted-foreground">{t('refunds.empty')}</p>
          ) : (
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
              <div className="contents">
                <dt>
                  {t('refunds.refunds')}
                  <span className="block text-xs text-muted-foreground">
                    {t('refunds.rate', { rate: pct(h.refunds.rate) })}
                  </span>
                </dt>
                <dd className="text-right tabular-nums">{charges(h.refunds)}</dd>
              </div>
              <div className="contents">
                <dt>
                  {t('refunds.chargebacks')}
                  <span className="block text-xs text-muted-foreground">
                    {t('refunds.chargebackRate', { rate: pct(h.chargebacks.rate) })}
                  </span>
                </dt>
                <dd className="text-right tabular-nums">{number(disputes)}</dd>
              </div>
              {(['open', 'lost', 'won'] as const).map((state) =>
                h.chargebacks[state].count > 0 ? (
                  <div key={state} className="contents">
                    <dt className="pl-3 text-muted-foreground">{t(`refunds.${state}`)}</dt>
                    <dd
                      className={cn(
                        'text-right tabular-nums',
                        state === 'won' ? 'text-ok' : state === 'lost' ? 'text-error' : 'text-warn',
                      )}
                    >
                      {charges(h.chargebacks[state])}
                    </dd>
                  </div>
                ) : null,
              )}
            </dl>
          )}
        </CardContent>
      </Card>

      {h.trials && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1">
              <h2 className="text-base font-semibold">{t('trials.title')}</h2>
              <InfoTip label={t('trials.infoLabel')} title={t('trials.title')}>
                {t('trials.info')}
              </InfoTip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-display text-2xl font-semibold tabular-nums">{pct(h.trials.rate)}</p>
            <p className="mb-3 text-sm text-muted-foreground">
              {h.trials.ended > 0
                ? t('trials.converted', {
                    converted: number(h.trials.converted),
                    ended: number(h.trials.ended),
                  })
                : t('trials.noneEnded')}
            </p>
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
              <div className="contents">
                <dt>{t('trials.started')}</dt>
                <dd className="text-right tabular-nums">{number(h.trials.started)}</dd>
              </div>
              <div className="contents">
                <dt>{t('trials.inTrial')}</dt>
                <dd className="text-right tabular-nums">{number(h.trials.inTrial)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      )}
    </section>
  )
}

/**
 * Reconciliation between the gateway and the product: customers who paid for
 * the first time and that the product has not named since. Teaches how to
 * turn it on when no product names its customers.
 */
export async function UnseenPaymentsCard({
  unseen,
  money,
  locale,
  timeZone,
  several,
  gateways,
}: {
  unseen: MoneyData['unseen']
  money: (minor: number, currency: string) => string
  locale: string
  timeZone: string
  several: boolean
  gateways: Record<string, string>
}) {
  const t = await getTranslations('moneyArea.health.unseen')
  const day = (date: Date) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone }).format(date)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {unseen.watching === 0 ? (
          <p className="text-sm text-muted-foreground">{t('off')}</p>
        ) : unseen.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              {t('intro', { count: unseen.items.length })}
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('paidOn')}</TableHead>
                  {several && <TableHead>{t('product')}</TableHead>}
                  <TableHead>{t('charge')}</TableHead>
                  <TableHead className="text-right">{t('amount')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unseen.items.map((p) => (
                  <TableRow key={`${p.gateway}:${p.id}`}>
                    <TableCell className="whitespace-nowrap">{day(p.at)}</TableCell>
                    {several && <TableCell>{p.product.name}</TableCell>}
                    <TableCell>
                      <span className="text-muted-foreground">
                        {gateways[p.gateway] ?? p.gateway}
                      </span>{' '}
                      <code className="text-xs">{p.id}</code>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(p.amount, p.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  )
}
