import { getGroupBySlug, getProjectBySlug, listProjects } from '@octadash/db'
import { getTranslations } from 'next-intl/server'
import { digitsOf } from '@/lib/money'
import { services } from '@/server/context'
import { APP_CALLS, APP_USAGE } from '@/server/costs'
import { sees, signedInOrg } from '@/server/session'
import { loadExpenseMonth } from '@/views/expenses'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function csvCell(value: string | number) {
  const text = String(value)
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** Minor units as a plain decimal ("1234.50"), never rounded, for spreadsheets. */
function decimal(minor: number, digits: number) {
  return digits === 0 ? String(Math.round(minor)) : (minor / 10 ** digits).toFixed(digits)
}

/**
 * "Export CSV" on the Expenses page: the month shown, for the same scope
 * (`all`, `g:<group>` or `p:<product>`), one line per row of the page.
 */
export async function GET(request: Request) {
  const signed = await signedInOrg('costs')
  if (signed instanceof Response) return signed
  const { org, access } = signed
  const { db } = services()
  const url = new URL(request.url)
  const scope = url.searchParams.get('scope') ?? 'all'
  let projectIds: string[] | null = null
  if (scope.startsWith('g:')) {
    const group = await getGroupBySlug(db, org.id, scope.slice(2))
    if (!group) return new Response(null, { status: 404 })
    projectIds = group.project_ids.filter((id) => sees(access, id))
  } else if (scope.startsWith('p:')) {
    const project = await getProjectBySlug(db, org.id, scope.slice(2))
    if (!project || !sees(access, project.id)) return new Response(null, { status: 404 })
    projectIds = [project.id]
  } else if (access !== null) {
    // A member who sees only some products gets only theirs, never the organization's.
    projectIds = (await listProjects(db, org.id)).map((p) => p.id).filter((id) => sees(access, id))
  }
  if (projectIds !== null && projectIds.length === 0) return new Response(null, { status: 404 })

  const [month, t] = await Promise.all([
    loadExpenseMonth(org.id, projectIds, url.searchParams.get('month')),
    getTranslations('expenses'),
  ])
  const own = month.settings.currency
  const ownDigits = digitsOf(own)
  const lines: (string | number)[][] = [
    [
      t('csv.date'),
      t('csv.description'),
      t('csv.vendor'),
      t('csv.category'),
      t('csv.tag'),
      t('csv.origin'),
      t('csv.how'),
      t('csv.owner'),
      t('csv.amount', { currency: own }),
      t('csv.charge'),
      t('csv.currency'),
    ],
  ]
  for (const row of month.manual) {
    const e = row.expense
    const ignored = e.owner === 'ignore'
    lines.push([
      row.day,
      e.description,
      e.vendor,
      t(`category.${e.category}`),
      e.tag,
      t('origin.manual'),
      row.how,
      month.ownerOf(e),
      ignored || e.category === 'tax' ? '' : decimal(row.part, ownDigits),
      decimal(row.charge, digitsOf(e.currency)),
      e.currency,
    ])
  }
  for (const p of month.others) {
    const app = p.provider === APP_CALLS || p.provider === APP_USAGE
    lines.push([
      month.chosen,
      p.provider === APP_CALLS ? t('appCalls') : p.label || p.name,
      '',
      '',
      '',
      app ? t('origin.app') : t('origin.integration'),
      app ? t('how.reported') : t(`how.read.${p.every}`),
      t(`split.${p.split}`),
      decimal(p.amount, ownDigits),
      '',
      own,
    ])
  }
  const body = `﻿${lines.map((l) => l.map(csvCell).join(',')).join('\n')}\n`
  return new Response(body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="octadash-expenses-${month.chosen}.csv"`,
      'cache-control': 'no-store',
    },
  })
}
