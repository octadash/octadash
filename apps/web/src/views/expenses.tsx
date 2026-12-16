import {
  type Expense,
  expenseCharges,
  getOrganizationSettings,
  listCards,
  listExpenses,
} from '@octadash/db'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CreditCardIcon,
  DownloadIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
} from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { CardsForm } from '@/components/cards-form'
import { ExpenseForm } from '@/components/expense-form'
import { ExpenseReceipt } from '@/components/expense-receipt'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { UrlDialog } from '@/components/url-dialog'
import { expenseTouches, monthSpan, shiftMonth } from '@/lib/expenses'
import { formatMoney } from '@/lib/money'
import { dayIn } from '@/lib/period'
import { services } from '@/server/context'
import { APP_CALLS, APP_USAGE, EXPENSES, loadCosts } from '@/server/costs'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/** A file's size as people read it: "820 kB", "2.4 MB". */
function sizeOf(bytes: number, locale: string) {
  const mb = bytes >= 1024 * 1024
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: mb ? 'megabyte' : 'kilobyte',
    unitDisplay: 'short',
    maximumFractionDigits: mb ? 1 : 0,
  }).format(mb ? bytes / (1024 * 1024) : Math.max(1, Math.round(bytes / 1024)))
}

/** `?dialog=` of the Expenses page: a new expense, one to edit, or the cards. */
export type ExpenseDialog = 'expense' | 'cards' | `expense:${string}`

export function parseExpenseDialog(value: unknown): ExpenseDialog | null {
  if (value === 'expense' || value === 'cards') return value
  return typeof value === 'string' && /^expense:[0-9a-f-]{36}$/.test(value)
    ? (value as ExpenseDialog)
    : null
}

/** The CSV's scope for a page path: "p:<slug>", "g:<slug>" or "all". */
function scopeOf(path: string) {
  const [, kind, slug] = path.split('/')
  return kind === 'p' || kind === 'g' ? `${kind}:${slug}` : 'all'
}

/** Previous and next month, as links that keep the rest of the address. */
export async function MonthNav({
  path,
  month,
  current,
  query = {},
}: {
  path: string
  month: string
  /** The current month: no "next" past it. */
  current: string
  query?: Record<string, string>
}) {
  const [t, locale] = await Promise.all([getTranslations('expenses'), getLocale()])
  const href = (m: string) => {
    const params = new URLSearchParams(query)
    if (m !== current) params.set('month', m)
    const q = params.toString()
    return q ? `${path}?${q}` : path
  }
  const label = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-15T12:00:00Z`))
  const next = shiftMonth(month, 1)
  return (
    <nav aria-label={t('monthNav')} className="flex items-center gap-1">
      <Button asChild variant="ghost" size="icon-sm">
        <Link href={href(shiftMonth(month, -1))} aria-label={t('previousMonth')}>
          <ChevronLeftIcon aria-hidden />
        </Link>
      </Button>
      <span className="min-w-36 text-center text-sm font-medium" aria-live="polite">
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </span>
      {next <= current ? (
        <Button asChild variant="ghost" size="icon-sm">
          <Link href={href(next)} aria-label={t('nextMonth')}>
            <ChevronRightIcon aria-hidden />
          </Link>
        </Button>
      ) : (
        <span className="size-7" />
      )}
    </nav>
  )
}

/**
 * One month of expenses for a scope, as the Expenses page and its CSV show
 * them: the ones typed in with a charge or bought in the month, and one row
 * per integration or app report.
 */
export async function loadExpenseMonth(
  orgId: string,
  projectIds: string[] | null,
  month: string | null,
) {
  const { db } = services()
  const [settings, projects, expenses, t, locale] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listExpenses(db, orgId),
    getTranslations('expenses'),
    getLocale(),
  ])
  const today = dayIn(new Date(), settings.timeZone)
  const current = today.slice(0, 7)
  const chosen = month && /^\d{4}-\d{2}$/.test(month) && month <= current ? month : current
  const span = monthSpan(chosen)
  const data = await loadCosts(
    orgId,
    projectIds,
    { period: { id: 'custom', from: span.from, to: span.to } },
    new Date(),
    { lite: true },
  )
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? t('deletedProduct')
  const dateOf = (day: string) =>
    new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(
      new Date(`${day}T12:00:00Z`),
    )
  const partOf = new Map(data.expenseParts.map((p) => [p.expenseId, p.amount]))

  const ownerOf = (e: Expense) => {
    if (e.owner === 'product' || e.owner === 'products') {
      const names = e.shares.map((s) =>
        e.split === 'percent' && e.owner === 'products' && s.percent !== null
          ? `${nameOf(s.projectId)} ${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(s.percent)}%`
          : nameOf(s.projectId),
      )
      const rest =
        e.owner === 'products' && e.split === 'percent'
          ? 100 - e.shares.reduce((n, s) => n + (s.percent ?? 0), 0)
          : 0
      return [
        ...names,
        ...(rest > 0.0001
          ? [
              `${t('owner.general')} ${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(rest)}%`,
            ]
          : []),
      ].join(' · ')
    }
    return t(`owner.${e.owner}`)
  }

  // The expenses typed in with a charge this month, or bought this month.
  const manual = expenses
    .filter((e) => expenseTouches(e, projectIds))
    .flatMap((e) => {
      const charges = expenseCharges(e, 'paid', span.from, span.to)
      const bought = e.boughtOn >= span.from && e.boughtOn <= span.to
      if (charges.length === 0 && !bought) return []
      const charge = charges[0]
      const how =
        e.category === 'tax' && e.kind !== 'recurring'
          ? t('how.tax')
          : e.kind === 'once'
            ? t('how.once')
            : e.kind === 'installments'
              ? charge
                ? t('how.installment', { n: charge.number, of: e.installments })
                : t('how.installmentsLater', {
                    of: e.installments,
                    date: dateOf(e.firstPaymentOn),
                  })
              : charge
                ? t(`how.recurring.${e.every}`, { n: charge.number })
                : t('how.recurringLater', { date: dateOf(e.firstPaymentOn) })
      return [
        {
          expense: e,
          day: charge?.day ?? e.boughtOn,
          how: e.coversMonths ? `${how} · ${t('how.covers', { months: e.coversMonths })}` : how,
          charge: charge?.amount ?? 0,
          part: partOf.get(e.id) ?? 0,
        },
      ]
    })
    .sort((a, b) => b.day.localeCompare(a.day))

  // What integrations and the app brought in the month, one row per source.
  const others = data.byProvider.filter((p) => p.provider !== EXPENSES && p.amount !== 0)
  const total =
    manual.reduce((n, r) => n + (r.expense.category === 'tax' ? 0 : r.part), 0) +
    others.reduce((n, p) => n + p.amount, 0)
  return {
    settings,
    projects,
    expenses,
    today,
    current,
    chosen,
    general: data.general,
    manual,
    others,
    total,
    ownerOf,
    dateOf,
  }
}

/**
 * Expenses: everything that cost something in the month, with where it came
 * from (typed in, an integration, the app) and how it is paid. The ones typed
 * in open in a dialog to edit.
 */
export async function ExpensesView({
  orgId,
  projectIds,
  path,
  month,
  dialog,
  product,
  group,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/costs/expenses", "/g/<slug>/costs/expenses", "/p/<slug>/costs/expenses". */
  path: string
  month: string | null
  dialog: ExpenseDialog | null
  product?: { id: string; name: string; slug: string }
  group?: string
}) {
  const [{ org }, month_, t, locale] = await Promise.all([
    requireOrg(),
    loadExpenseMonth(orgId, projectIds, month),
    getTranslations('expenses'),
    getLocale(),
  ])
  const { settings, projects, expenses, today, current, chosen, manual, others, total } = month_
  const { ownerOf, dateOf } = month_
  const manager = canManage(org.role)
  const money = (minor: number, currency = settings.currency) =>
    formatMoney(minor, currency, locale)
  const scoped = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const cards = manager ? await listCards(services().db, orgId) : []
  const editing =
    dialog && dialog !== 'expense' && dialog !== 'cards'
      ? expenses.find((e) => e.id === dialog.slice('expense:'.length))
      : undefined
  const intro = product
    ? t('introOne', { product: product.name })
    : group
      ? t('introGroup', { group })
      : t('intro')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <Link
            href={path.replace(/\/expenses$/, '')}
            className="text-sm text-muted-foreground hover:underline"
          >
            {t('back')}
          </Link>
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{intro}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MonthNav path={path} month={chosen} current={current} />
          <Button asChild variant="outline" size="sm">
            <a
              href={`/api/expenses?${new URLSearchParams({ scope: scopeOf(path), month: chosen })}`}
              download
            >
              <DownloadIcon data-icon="inline-start" aria-hidden />
              {t('exportCsv')}
            </a>
          </Button>
          {manager && (
            <Button asChild variant="outline" size="sm">
              <Link
                href={`${path}?${new URLSearchParams({ ...(chosen !== current ? { month: chosen } : {}), dialog: 'cards' })}`}
                scroll={false}
              >
                <CreditCardIcon data-icon="inline-start" aria-hidden />
                {t('cards.button')}
              </Link>
            </Button>
          )}
          {manager && (
            <Button asChild size="sm">
              <Link
                href={`${path}?${new URLSearchParams({ ...(chosen !== current ? { month: chosen } : {}), dialog: 'expense' })}`}
                scroll={false}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                {t('new')}
              </Link>
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>
            <h2 className="flex items-center gap-1 text-base font-semibold">
              {t('listTitle')}
              <InfoTip label={t('infoLabel')} title={t('listTitle')}>
                {t('listInfo')}
              </InfoTip>
            </h2>
          </CardTitle>
          <p className="text-sm">
            {t('total')}{' '}
            <span className="font-display font-semibold tabular-nums">{money(total)}</span>
          </p>
        </CardHeader>
        <CardContent>
          {manual.length === 0 && others.length === 0 ? (
            <div className="flex flex-col items-start gap-2 py-4">
              <p className="text-sm">{t('empty')}</p>
              <p className="text-sm text-muted-foreground">{t('emptyHint')}</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('col.date')}</TableHead>
                  <TableHead>{t('col.description')}</TableHead>
                  <TableHead>{t('col.origin')}</TableHead>
                  <TableHead>{t('col.how')}</TableHead>
                  <TableHead>{t('col.owner')}</TableHead>
                  <TableHead className="text-right">{t('col.amount')}</TableHead>
                  {manager && (
                    <TableHead>
                      <span className="sr-only">{t('col.actions')}</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {manual.map((row) => {
                  const e = row.expense
                  const ignored = e.owner === 'ignore'
                  return (
                    <TableRow key={e.id}>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {dateOf(row.day)}
                      </TableCell>
                      <TableCell className="min-w-40 whitespace-normal">
                        <span className="flex flex-col">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            {e.description}
                            {e.receipt && (
                              <a
                                href={`/api/expenses/${e.id}/receipt`}
                                download
                                className="text-muted-foreground hover:text-foreground"
                                aria-label={t('receipt.listLabel', { name: e.description })}
                                title={e.receipt.name}
                              >
                                <PaperclipIcon aria-hidden className="size-3.5" />
                              </a>
                            )}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {[e.vendor, t(`category.${e.category}`), e.tag]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{t('origin.manual')}</Badge>
                      </TableCell>
                      <TableCell className="min-w-32 text-sm whitespace-normal">
                        {row.how}
                      </TableCell>
                      <TableCell className="min-w-32 text-sm whitespace-normal">
                        {ownerOf(e)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {ignored ? (
                          <span className="flex flex-col items-end">
                            <span className="text-muted-foreground line-through">
                              {money(row.charge, e.currency)}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {t('ignoredNote')}
                            </span>
                          </span>
                        ) : (
                          <span className="flex flex-col items-end">
                            <span className="font-medium">
                              {row.charge === 0 ? (
                                <span className="text-muted-foreground">
                                  <span aria-hidden>–</span>
                                  <span className="sr-only">{t('noCharge')}</span>
                                </span>
                              ) : (
                                money(row.part)
                              )}
                            </span>
                            {row.charge !== 0 &&
                              (e.currency !== settings.currency || projectIds !== null) && (
                                <span className="text-xs text-muted-foreground">
                                  {t('ofCharge', { amount: money(row.charge, e.currency) })}
                                </span>
                              )}
                            {e.category === 'tax' && (
                              <span className="text-xs text-muted-foreground">{t('taxNote')}</span>
                            )}
                          </span>
                        )}
                      </TableCell>
                      {manager && (
                        <TableCell>
                          <Button asChild variant="ghost" size="icon-sm">
                            <Link
                              href={`${path}?${new URLSearchParams({ ...(chosen !== current ? { month: chosen } : {}), dialog: `expense:${e.id}` })}`}
                              scroll={false}
                              aria-label={t('edit', { name: e.description })}
                            >
                              <PencilIcon aria-hidden />
                            </Link>
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
                {others.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="text-muted-foreground">{t('wholeMonth')}</TableCell>
                    <TableCell className="font-medium">
                      {p.provider === APP_CALLS ? t('appCalls') : p.label || p.name}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {p.provider === APP_CALLS || p.provider === APP_USAGE
                          ? t('origin.app')
                          : t('origin.integration')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.provider === APP_CALLS || p.provider === APP_USAGE
                        ? t('how.reported')
                        : t(`how.read.${p.every}`)}
                    </TableCell>
                    <TableCell className="text-sm">{t(`split.${p.split}`)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {money(p.amount)}
                    </TableCell>
                    {manager && <TableCell />}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {month_.general !== 0 && projectIds === null && (
        <p className="text-sm text-muted-foreground">
          {t('generalNote', { amount: money(month_.general) })}
        </p>
      )}

      {dialog === 'cards' && manager && (
        <UrlDialog title={t('cards.title')} description={t('cards.intro')}>
          <CardsForm cards={cards} />
        </UrlDialog>
      )}

      {dialog && manager && (dialog === 'expense' || editing) && (
        <UrlDialog title={editing ? t('editTitle') : t('newTitle')} description={t('dialogIntro')}>
          <ExpenseForm
            expense={editing}
            products={(product ? projects : scoped.length > 0 ? scoped : projects).map((p) => ({
              id: p.id,
              name: p.name,
            }))}
            currency={settings.currency}
            today={today}
            product={product ? { id: product.id, name: product.name } : undefined}
            cards={cards}
          />
          {editing && (
            <ExpenseReceipt
              expenseId={editing.id}
              receipt={
                editing.receipt
                  ? { name: editing.receipt.name, size: sizeOf(editing.receipt.bytes, locale) }
                  : null
              }
              storage={services().files !== undefined}
              labels={{
                title: t('receipt.title'),
                info: t('receipt.info'),
                download: t('receipt.download'),
                remove: t('receipt.remove'),
                attach: t('receipt.attach'),
                replace: t('receipt.replace'),
                file: t('receipt.file'),
                noStorage: t('receipt.noStorage'),
                errors: {
                  notFound: t('receipt.errors.notFound'),
                  type: t('receipt.errors.type'),
                  size: t('receipt.errors.size'),
                  empty: t('receipt.errors.empty'),
                  noStorage: t('receipt.errors.noStorage'),
                  failed: t('receipt.errors.failed'),
                },
              }}
            />
          )}
        </UrlDialog>
      )}
    </div>
  )
}
