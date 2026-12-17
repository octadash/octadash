import Link from 'next/link'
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
import { customerHref } from '@/lib/customers'
import type { MoneyState } from '@/lib/money'
import { cn } from '@/lib/utils'
import { loadMoneyCredits, type MoneyCreditsData } from '@/server/money-credits'

/**
 * Credits (credit packs, prepaid usage) the apps report on their events: used
 * and added in the period, what holders have left, who is out or running low,
 * and who spent most. Hidden while no product reports credits; Money's docs
 * say how to send them.
 */
export async function MoneyCreditsCard({
  orgId,
  projectIds,
  state,
  locale,
  several,
  loading,
}: {
  orgId: string
  projectIds: string[] | null
  state: MoneyState
  locale: string
  several: boolean
  /** Already started by the Money page, next to its own reads. */
  loading?: Promise<MoneyCreditsData>
}) {
  const [data, t] = await Promise.all([
    loading ?? loadMoneyCredits(orgId, projectIds, state),
    getTranslations('moneyArea.credits'),
  ])
  if (!data.totals) return null
  const c = data.totals
  const number = (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n)
  const tiles = [
    {
      id: 'used',
      value: number(c.used),
      note: t('spenders', { count: c.spenders, n: number(c.spenders) }),
    },
    { id: 'added', value: number(c.added) },
    {
      id: 'left',
      value: number(c.left),
      note: t('holders', { count: c.holders, n: number(c.holders) }),
    },
    {
      id: 'out',
      value: number(c.out),
      note: t('low', { count: c.low, n: number(c.low) }),
      bad: c.out > 0,
    },
  ] as const

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid gap-4 sm:grid-cols-4">
          {tiles.map((tile) => (
            <div key={tile.id} className="flex flex-col gap-0.5">
              <dt className="text-sm text-muted-foreground">{t(`tiles.${tile.id}`)}</dt>
              <dd
                className={cn(
                  'font-display text-2xl font-semibold tabular-nums',
                  'bad' in tile && tile.bad && 'text-warn',
                )}
              >
                {tile.value}
              </dd>
              {'note' in tile && tile.note && (
                <dd className="text-xs text-muted-foreground">{tile.note}</dd>
              )}
            </div>
          ))}
        </dl>
        {data.holders.length > 0 && (
          <Table scrollLabel={t('top')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('customer')}</TableHead>
                {several && <TableHead>{t('product')}</TableHead>}
                <TableHead className="text-right">{t('used')}</TableHead>
                <TableHead className="text-right">{t('left')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.holders.map((h, i) => (
                <TableRow key={`${h.projectId}:${h.customer || i}`}>
                  <TableCell className="max-w-64 truncate">
                    {h.customer ? (
                      <Link
                        href={customerHref(h.product.slug, h.customer)}
                        className="hover:underline"
                      >
                        {h.customer}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">{t('person')}</span>
                    )}
                  </TableCell>
                  {several && <TableCell>{h.product.name}</TableCell>}
                  <TableCell className="text-right tabular-nums">{number(h.used)}</TableCell>
                  <TableCell
                    className={cn(
                      'text-right tabular-nums',
                      h.left !== null && h.left <= 0 && 'text-warn',
                    )}
                  >
                    {h.left === null ? '–' : number(h.left)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
