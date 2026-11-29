import {
  type ConnectionRow,
  type CostShareInput,
  type CostSplit,
  connectionSpendByTag,
  deleteConnection,
  deleteConnectionData,
  deleteMoneyEvents,
  getConnection,
  getOrganizationSettings,
  listConnectionProjects,
  listConnections,
  listCostShares,
  listFixedCosts,
  listProjects,
  recordCostSplit,
  replaceCostShares,
  setProjectArea,
} from '@octadash/db'
import {
  type CostProvider,
  type CostTag,
  costProvider,
  type MoneyGateway,
  moneyGateway,
  tagOwner,
} from '@octadash/integrations'
import { costPeriod } from '@/lib/costs'
import { services } from './context'
import { connectionTags } from './cost-tags'

/**
 * Accounts: every connection of the organization (a provider read with a
 * key, a fixed bill, a payment gateway), seen from the account itself. One
 * account serves many products; each product takes its part. The same parts
 * are set from the account's page (every row at once) and from a product's
 * Costs page (that product's rows), so both always show the same thing.
 */

export type AccountGroup = 'costs' | 'fixed' | 'money'

/** Which group an account belongs to; null for a connection no screen shows. */
export function accountGroup(integration: string): AccountGroup | null {
  if (integration === 'fixed') return 'fixed'
  if (costProvider(integration)) return 'costs'
  if (moneyGateway(integration)) return 'money'
  return null
}

/** "OpenAI · Main account", or the provider's name alone when the account kept it. */
export function accountLabel(c: Pick<ConnectionRow, 'integration' | 'name'>): string {
  const kind = costProvider(c.integration) ?? moneyGateway(c.integration)
  return kind && c.name !== kind.name ? `${kind.name} · ${c.name}` : c.name
}

/** Amounts in each currency the provider billed in, minor units with fractions. */
export type Amounts = { amount: number; currency: string }[]

function add(list: Amounts, amount: number, currency: string) {
  const found = list.find((a) => a.currency === currency)
  if (found) found.amount += amount
  else list.push({ amount, currency })
}

const total = (list: Amounts) => list.reduce((n, a) => n + Math.abs(a.amount), 0)

/** "Pagebird API" looks like Pagebird: lower case, no accents, letters and digits only. */
const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

/** The product whose name a tag's name carries, when exactly one does. */
export function suggestProduct(
  tagName: string,
  products: { id: string; name: string }[],
): string | null {
  const name = plain(tagName)
  const hits = products.filter((p) => {
    const product = plain(p.name)
    return product.length >= 3 && name.includes(product)
  })
  return hits.length === 1 ? (hits[0]?.id ?? null) : null
}

export interface AccountSummary {
  id: string
  group: AccountGroup
  /** The account's own name ("Main account"). */
  name: string
  /** "OpenAI", "Stripe"; null for a fixed bill. */
  kind: string | null
  integration: string
  keyHint: string
  status: string
  error: string | null
  syncedAt: Date | null
  products: { id: string; name: string; slug: string }[]
  /** This month's spend no product takes and nobody shares: counted nowhere. */
  unassigned: Amounts
}

/** Every account of the organization, for Settings › Integrations. */
export async function loadAccounts(orgId: string, now = new Date()): Promise<AccountSummary[]> {
  const { db } = services()
  const [settings, connections, shares, links, projects] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listConnections(db, orgId),
    listCostShares(db, orgId),
    listConnectionProjects(db, orgId),
    listProjects(db, orgId),
  ])
  const month = costPeriod({ id: 'month' }, dayIn(now, settings.timeZone))
  const spend = await connectionSpendByTag(db, orgId, month.from, month.to)
  const byId = new Map(projects.map((p) => [p.id, { id: p.id, name: p.name, slug: p.slug }]))
  return connections.flatMap((c) => {
    const group = accountGroup(c.integration)
    if (!group) return []
    const mine = shares.filter((s) => s.connectionId === c.id)
    const served =
      group === 'money'
        ? links.filter((l) => l.connectionId === c.id).map((l) => l.projectId)
        : mine.map((s) => s.projectId)
    const unassigned: Amounts = []
    if (group === 'costs' && !mine.some((s) => s.rest))
      for (const row of spend)
        if (row.connectionId === c.id && !tagOwner(row.tag, mine))
          add(unassigned, row.amount, row.currency)
    const kind = costProvider(c.integration) ?? moneyGateway(c.integration)
    return [
      {
        id: c.id,
        group,
        name: c.name,
        kind: kind?.name ?? null,
        integration: c.integration,
        keyHint: c.key_hint,
        status: group === 'fixed' ? 'ok' : c.status,
        error: c.last_error,
        syncedAt: c.synced_at,
        products: served.flatMap((id) => byId.get(id) ?? []),
        unassigned: unassigned.filter((a) => a.amount !== 0),
      },
    ]
  })
}

export interface AccountRow {
  /** The provider's id for it: a project, a workspace, "project/key". */
  id: string
  name: string
  /** The project a key sits in. */
  parent: string | null
  /** This month: the row and, for a project, the keys under it. */
  spend: Amounts
  /** The product that claims exactly this row. */
  owner: string | null
  /** The product it goes to through its project's claim, when nobody claims it directly. */
  inherited: string | null
  /** The provider no longer lists it (a deleted key or project); kept for its spend. */
  gone: boolean
  /** A product whose name the row's name carries, offered while the row has no product. */
  suggestion: string | null
}

export interface AccountParts {
  connection: ConnectionRow
  group: AccountGroup
  provider: CostProvider | null
  gateway: MoneyGateway | null
  label: string
  products: { id: string; name: string; slug: string }[]
  /** The provider's projects and keys, null when it could not be read now (ids still show). */
  listed: boolean
  rows: AccountRow[]
  /** This month's spend no row's product takes: untagged, or rows with no product. */
  rest: Amounts
  /** The products sharing the rest, with their fixed percent. */
  restProducts: { projectId: string; percent: number | null }[]
  split: 'equal' | 'traffic' | 'percent'
  bill: { amount: number; currency: string; every: 'month' | 'year'; startsOn: string } | null
  /** Money: the products this account serves and how each picks its payments. */
  moneyRules: { projectId: string; mode: string; values: string[] }[]
  month: { from: string; to: string }
}

function dayIn(now: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/**
 * One account's page: every project or key it sees, what each spent this
 * month and which product takes it, and how the rest is shared.
 * `tags` skips reading the provider (tests, the MCP when it already has them).
 */
export async function loadAccountParts(
  orgId: string,
  connectionId: string,
  opts: { now?: Date; tags?: CostTag[] | null } = {},
): Promise<AccountParts | null> {
  const { db } = services()
  const connection = await getConnection(db, orgId, connectionId)
  if (!connection) return null
  const group = accountGroup(connection.integration)
  if (!group) return null
  const [settings, shares, links, projects, fixed] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listCostShares(db, orgId),
    listConnectionProjects(db, orgId),
    listProjects(db, orgId),
    listFixedCosts(db, orgId),
  ])
  const provider = costProvider(connection.integration) ?? null
  const month = costPeriod({ id: 'month' }, dayIn(opts.now ?? new Date(), settings.timeZone))
  const mine = shares.filter((s) => s.connectionId === connectionId)
  const products = projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug }))
  const tags =
    opts.tags !== undefined ? opts.tags : provider ? await connectionTags(connection) : null
  const spend = provider
    ? await connectionSpendByTag(db, orgId, month.from, month.to, connectionId)
    : []
  // Without the provider's list, nothing can be said to be gone from it.
  const rows = buildRows(tags ?? [], spend, mine, products).map((r) =>
    tags === null ? { ...r, gone: false } : r,
  )
  const rest: Amounts = []
  for (const s of spend) if (!tagOwner(s.tag, mine)) add(rest, s.amount, s.currency)
  const bill = fixed.find((f) => f.connectionId === connectionId) ?? null
  return {
    connection,
    group,
    provider,
    gateway: moneyGateway(connection.integration) ?? null,
    label: accountLabel(connection),
    products,
    listed: tags !== null,
    rows,
    rest: rest.filter((a) => a.amount !== 0),
    restProducts: mine
      .filter((s) => s.rest)
      .map((s) => ({ projectId: s.projectId, percent: s.percent })),
    split: connection.split as AccountParts['split'],
    bill: bill
      ? { amount: bill.amount, currency: bill.currency, every: bill.every, startsOn: bill.startsOn }
      : null,
    moneyRules: links
      .filter((l) => l.connectionId === connectionId)
      .map((l) => ({
        projectId: l.projectId,
        mode: l.rule.mode,
        values: 'values' in l.rule ? l.rule.values : [],
      })),
    month: { from: month.from, to: month.to },
  }
}

/**
 * The rows of an account: the provider's list in its order (a project, then
 * its keys), then what it no longer lists but still has spend or a claim.
 * Exported for tests.
 */
export function buildRows(
  tags: CostTag[],
  spend: { tag: string; amount: number; currency: string }[],
  shares: { projectId: string; tags: string[] }[],
  products: { id: string; name: string }[],
): AccountRow[] {
  const listed = new Map(tags.map((t) => [t.id, t]))
  const extra = new Set<string>()
  for (const s of spend) if (s.tag && !listed.has(s.tag) && s.amount !== 0) extra.add(s.tag)
  for (const share of shares) for (const tag of share.tags) if (!listed.has(tag)) extra.add(tag)
  const all: { id: string; name: string; parent: string | null; gone: boolean }[] = []
  const goneChildren = new Map<string, string[]>()
  for (const id of extra) {
    const slash = id.indexOf('/')
    const parent = slash > 0 ? id.slice(0, slash) : null
    if (parent && listed.has(parent)) {
      const list = goneChildren.get(parent) ?? []
      list.push(id)
      goneChildren.set(parent, list)
    }
  }
  for (const tag of tags) {
    all.push({ id: tag.id, name: tag.name, parent: tag.parent ?? null, gone: false })
    // Keys the provider dropped go right after the last listed key of their project.
    const next = tags[tags.indexOf(tag) + 1]
    const projectId = tag.parent ?? tag.id
    if (!next || (next.parent ?? next.id) !== projectId)
      for (const id of goneChildren.get(projectId) ?? [])
        all.push({ id, name: id.slice(projectId.length + 1), parent: projectId, gone: true })
  }
  // In id order, so a key the provider no longer lists comes right after its project.
  for (const id of [...extra].sort()) {
    const slash = id.indexOf('/')
    const parent = slash > 0 ? id.slice(0, slash) : null
    if (parent && listed.has(parent)) continue
    all.push({ id, name: id, parent, gone: true })
  }
  return all.map((row) => {
    const own: Amounts = []
    for (const s of spend)
      if (s.tag === row.id || (row.parent === null && s.tag.startsWith(`${row.id}/`)))
        add(own, s.amount, s.currency)
    const exact = shares.find((s) => s.tags.includes(row.id))
    const through = exact ? undefined : tagOwner(row.id, shares)
    const owner = exact?.projectId ?? null
    return {
      id: row.id,
      name: row.name,
      parent: row.parent,
      spend: own.filter((a) => a.amount !== 0),
      owner,
      inherited: through?.projectId ?? null,
      gone: row.gone,
      suggestion: owner || through ? null : row.gone ? null : suggestProduct(row.name, products),
    }
  })
}

/** Whether any amount is not zero. */
export const spent = (list: Amounts) => total(list) > 0

/**
 * Every product's part of a cost account at once, as the account's page
 * saves it: the split from today on, and Costs marked set up for the products
 * that take a part, or not set up for the ones left with no account at all.
 */
export async function applyAccountParts(
  orgId: string,
  connectionId: string,
  split: CostSplit,
  shares: (CostShareInput & { projectId: string })[],
) {
  const { db } = services()
  const before = await listCostShares(db, orgId)
  await replaceCostShares(db, orgId, connectionId, split, shares)
  await recordCostSplit(db, orgId, connectionId)
  const now = new Set(shares.map((s) => s.projectId))
  for (const id of now) await setProjectArea(db, orgId, id, 'costs', 'set_up')
  for (const s of before)
    if (
      s.connectionId === connectionId &&
      !now.has(s.projectId) &&
      !before.some((o) => o.projectId === s.projectId && o.connectionId !== connectionId)
    )
      await setProjectArea(db, orgId, s.projectId, 'costs', null)
}

/**
 * Removes an account with every cost or payment read from it, for every
 * product it served. Products left with nothing in that area go back to
 * "not set up". Nothing changes at the provider.
 */
export async function removeAccount(orgId: string, connection: ConnectionRow) {
  const { db, clickhouse } = services()
  const area = accountGroup(connection.integration) === 'money' ? 'money' : 'costs'
  const [shares, links] = await Promise.all([
    listCostShares(db, orgId),
    listConnectionProjects(db, orgId),
  ])
  const list = area === 'money' ? links : shares
  const served = list.filter((s) => s.connectionId === connection.id)
  await deleteConnection(db, orgId, connection.id)
  // Payments, subscriptions and kept webhooks live in ClickHouse; costs go with the connection's rows.
  if (area === 'money') {
    await deleteConnectionData(clickhouse, orgId, connection.id)
    await deleteMoneyEvents(clickhouse, orgId, connection.id)
  }
  for (const s of served)
    if (!list.some((o) => o.projectId === s.projectId && o.connectionId !== connection.id))
      await setProjectArea(db, orgId, s.projectId, area, null)
}
