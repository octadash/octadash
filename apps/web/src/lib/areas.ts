import type { AreaId } from '@octadash/db'
import {
  ActivityIcon,
  ClipboardCheckIcon,
  GlobeIcon,
  LayoutGridIcon,
  type LucideIcon,
  MailIcon,
  ReceiptIcon,
  ScaleIcon,
  SearchCheckIcon,
  ShieldCheckIcon,
  SirenIcon,
  TerminalIcon,
  TriangleAlertIcon,
  UsersIcon,
  WalletIcon,
} from 'lucide-react'

/**
 * The areas in menu order, with their icons. Kept here (not imported from
 * @octadash/db at runtime) because client components use it; a test keeps the
 * list equal to the database's.
 */
export const AREA_ITEMS = [
  { id: 'uptime', icon: ActivityIcon },
  { id: 'traffic', icon: GlobeIcon },
  { id: 'usage', icon: UsersIcon },
  { id: 'errors', icon: TriangleAlertIcon },
  { id: 'money', icon: WalletIcon },
  { id: 'costs', icon: ReceiptIcon },
  { id: 'logs', icon: TerminalIcon },
] as const satisfies readonly { id: AreaId; icon: LucideIcon }[]

export const OverviewIcon = LayoutGridIcon

/**
 * Result: revenue less fees, tax and costs, product by product. Not an area a
 * product turns on: it reads Money and Costs. In the menu right after Costs.
 */
export const RESULT_ITEM = { id: 'result', icon: ScaleIcon, after: 'costs' } as const

/**
 * Security: what the daily checks find on the sites, APIs and domains Uptime
 * watches. Not an area a product turns on: it reads the monitors. In the menu
 * right after Uptime.
 */
export const SECURITY_ITEM = { id: 'security', icon: ShieldCheckIcon, after: 'uptime' } as const

/**
 * SEO: what the daily checks find on the pages Uptime watches (robots.txt,
 * sitemap, noindex, canonical, title, previews, structured data, broken
 * links), and visits from search. Not an area a product turns on: it reads
 * the page monitors. In the menu right after Traffic.
 */
export const SEO_ITEM = { id: 'seo', icon: SearchCheckIcon, after: 'traffic' } as const

/**
 * Incidents: every emergency and signal, opened by a check or by a person,
 * with how fast someone took it (MTTA) and how long it lasted (MTTR). Not an
 * area a product turns on. In the menu right after Uptime, before Security.
 */
export const INCIDENTS_ITEM = { id: 'incidents', icon: SirenIcon, after: 'uptime' } as const

/**
 * E-mail: what the e-mail provider (Resend, Postmark, Amazon SES) says about
 * the messages a product sends: delivered, bounced, marked as spam. Not an
 * area a product turns on: it reads the e-mail connections. In the menu right
 * after Product usage.
 */
export const EMAIL_ITEM = { id: 'email', icon: MailIcon, after: 'usage' } as const

/**
 * Data quality: whether what the products send can be trusted (coverage,
 * delays, duplicates, test data, properties gone, what was left out). Not an
 * area a product turns on: it reads every kind of data. In the menu after Logs.
 */
export const QUALITY_ITEM = { id: 'quality', icon: ClipboardCheckIcon, after: 'logs' } as const

/** Menu items that follow an area instead of being one, in menu order. */
export const EXTRA_ITEMS = [
  INCIDENTS_ITEM,
  SECURITY_ITEM,
  SEO_ITEM,
  EMAIL_ITEM,
  RESULT_ITEM,
  QUALITY_ITEM,
] as const

const AREA_IDS: readonly string[] = [
  ...AREA_ITEMS.map((item) => item.id),
  ...EXTRA_ITEMS.map((item) => item.id),
]

/**
 * Where the visitor is: one product (`/p/<slug>`), one group of products
 * (`/g/<slug>`) or every product (`/all`). A group and "all" show the same
 * pages, filtered.
 */
export interface Scope {
  kind: 'all' | 'group' | 'product'
  base: string
  slug: string | null
}

export function scopeOf(pathname: string): Scope {
  const match = /^\/(p|g)\/([^/]+)/.exec(pathname)
  if (match?.[2]) {
    return {
      kind: match[1] === 'p' ? 'product' : 'group',
      base: `/${match[1]}/${match[2]}`,
      slug: decodeURIComponent(match[2]),
    }
  }
  return { kind: 'all', base: '/all', slug: null }
}

/** The area open in the path, if any, so switching products keeps it. */
export function areaOf(pathname: string): string | null {
  const nested = pathname.startsWith('/p/') || pathname.startsWith('/g/')
  const segment = pathname.split('/').filter(Boolean)[nested ? 2 : 1]
  return segment && AREA_IDS.includes(segment) ? segment : null
}
