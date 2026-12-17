import { Readable } from 'node:stream'
import { OCTADASH_VERSION } from '@octadash/core'
import {
  AUDIT_ITEMS,
  allows,
  EXPORT_FORMATS,
  EXPORT_KINDS,
  type ExportFormat,
  type ExportKind,
  exportAudit,
  exportRows,
  findApiToken,
  isAuditItem,
  isExportKind,
  isOrgManager,
  listProjects,
  opensArea,
  recordAudit,
} from '@octadash/db'
import { z } from 'zod'
import { openApiFor, queryArguments, readsOnly } from '@/lib/rest'
import { warn } from '@/server/audit'
import { services } from '@/server/context'
import { MCP_TOOLS, toolsFor } from '@/server/mcp-tools'
import { CORS, issuer } from '@/server/oauth'
import { canManage, limitsOf, listMemberships, sees } from '@/server/session'
import { slaCsv, slaReport } from '@/server/sla'
import { mustTurnOnTwoStep } from '@/server/two-step'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, ...headers } })

const unauthorized = () =>
  json(
    {
      error:
        'Send a token made in Settings > AI apps (Manual token) as Authorization: Bearer oct_...',
    },
    401,
    { 'www-authenticate': 'Bearer' },
  )

/**
 * Who is calling: a token (it acts for whoever made it, and stops when they
 * leave or stop managing, as on the MCP server) or, for exports from the
 * panel, the signed-in person in their organization.
 */
async function caller(request: Request, { session }: { session: boolean }) {
  const header = request.headers.get('authorization') ?? ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const { db, auth } = services()
  if (token) {
    const found = await findApiToken(db, token)
    if (
      !found?.createdBy ||
      !(await isOrgManager(db, found.orgId, found.createdBy)) ||
      (await mustTurnOnTwoStep(found.orgId, found.createdBy))
    )
      return null
    return {
      orgId: found.orgId,
      userId: found.createdBy,
      scopes: found.scopes,
      token: true,
      tokenId: found.tokenId,
      access: null,
      areas: null,
    }
  }
  if (!session) return null
  const viewer = await auth.api.getSession({ headers: request.headers })
  if (!viewer) return null
  const orgs = await listMemberships(viewer.user.id)
  const org = orgs.find((o) => o.id === viewer.session.activeOrganizationId) ?? orgs[0]
  if (!org || (await mustTurnOnTwoStep(org.id, viewer.user.id))) return null
  // Members export what they see in the panel: their products and their areas.
  const { access, areas } = await limitsOf(org.id, viewer.user.id, org.role)
  return {
    orgId: org.id,
    userId: viewer.user.id,
    scopes: null,
    token: false,
    tokenId: null,
    role: org.role,
    access,
    areas,
  }
}

/** The panel area of each kind of data an export reads. */
const AREA_OF_RESOURCE: Record<string, string> = {
  usage: 'usage',
  traffic: 'traffic',
  errors: 'errors',
  logs: 'logs',
  monitors: 'uptime',
  costs: 'costs',
  money: 'money',
}

/** Whether a person's areas open one kind of the data export (null areas open all). */
export function exportOpens(areas: readonly string[] | null, kind: ExportKind): boolean {
  return EXPORT_KINDS[kind].needs.some((resource) =>
    opensArea(areas, AREA_OF_RESOURCE[resource] ?? resource),
  )
}

/** `GET /api/v1`: the OpenAPI description of every tool. */
export function serveOpenApi() {
  return json(openApiFor(MCP_TOOLS, { version: OCTADASH_VERSION, serverUrl: issuer() }))
}

/** `GET|POST /api/v1/<tool>`: one MCP tool, answered as plain JSON. */
export async function serveTool(request: Request, name: string) {
  const tool = MCP_TOOLS.find((t) => t.name === name)
  if (!tool) return json({ error: `Unknown tool: ${name}. The list is at /api/v1.` }, 404)
  if (request.method === 'GET' && !readsOnly(tool)) {
    return json({ error: `${name} changes something: use POST.` }, 405, { allow: 'POST' })
  }
  const who = await caller(request, { session: false })
  if (!who?.scopes) return unauthorized()
  if (!toolsFor(who.scopes).includes(tool)) {
    return json({ error: `This token's permissions do not include ${name}.` }, 403)
  }

  let args: unknown
  if (request.method === 'GET') {
    args = queryArguments(new URL(request.url).searchParams)
  } else {
    const text = await request.text()
    try {
      args = text.trim() ? JSON.parse(text) : {}
    } catch {
      return json({ error: 'The body is not valid JSON.' }, 400)
    }
  }
  const parsed = tool.input.safeParse(args)
  if (!parsed.success) {
    return json({ error: 'Invalid arguments', details: z.treeifyError(parsed.error) }, 400)
  }
  try {
    const result = await tool.run(parsed.data as Record<string, unknown>, {
      orgId: who.orgId,
      userId: who.userId,
      scopes: who.scopes,
      tokenId: who.tokenId ?? undefined,
      via: 'api',
    })
    return json(result ?? null)
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 422)
  }
}

const DAY = 86_400_000

/** When a date has no time, `to` covers that whole day. */
function parseDate(value: string | null, endOfDay: boolean): Date | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(date.getTime() + DAY) : date
}

/**
 * `GET /api/v1/export/<kind>?product=&from=&to=&format=`: raw rows of one
 * kind for one period, streamed as CSV or one JSON object per line, so a
 * year of events never sits in memory. A token needs read access to the
 * area; a signed-in member can export everything (the panel's download).
 */
export async function serveExport(request: Request, kind: string) {
  if (kind === 'audit') return serveAuditExport(request)
  if (kind === 'sla') return serveSlaExport(request)
  if (!isExportKind(kind)) {
    return json(
      { error: `Unknown kind: ${kind}. Kinds: ${Object.keys(EXPORT_KINDS).join(', ')}.` },
      404,
    )
  }
  const who = await caller(request, { session: true })
  if (!who) return unauthorized()
  const { needs } = EXPORT_KINDS[kind]
  if (who.scopes && !needs.some((resource) => allows(who.scopes, resource, 'read'))) {
    return json({ error: `This token needs read access to ${needs.join(' or ')}.` }, 403)
  }
  if (!exportOpens(who.areas, kind)) {
    return json({ error: `Your access in this organization leaves out ${kind}.` }, 403)
  }

  const params = new URL(request.url).searchParams
  const format = (params.get('format') ?? 'csv') as ExportFormat
  if (!EXPORT_FORMATS.includes(format)) {
    return json({ error: `format is ${EXPORT_FORMATS.join(' or ')}.` }, 400)
  }
  const now = Date.now()
  const to = parseDate(params.get('to'), true) ?? new Date(now)
  const from = parseDate(params.get('from'), false) ?? new Date(to.getTime() - 7 * DAY)
  if (params.get('from') && !parseDate(params.get('from'), false)) {
    return json({ error: 'from is a date: 2026-12-01 or 2026-12-01T10:00:00Z.' }, 400)
  }
  if (params.get('to') && !parseDate(params.get('to'), true)) {
    return json({ error: 'to is a date: 2026-12-31 or 2026-12-31T23:59:59Z.' }, 400)
  }
  if (from >= to) return json({ error: 'from must come before to.' }, 400)

  const { db, clickhouse } = services()
  const products = (await listProjects(db, who.orgId)).filter((p) => sees(who.access, p.id))
  const chosen = params
    .getAll('product')
    .flatMap((p) => p.split(','))
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  const scoped = chosen.map((c) => products.find((p) => p.slug === c || p.name.toLowerCase() === c))
  if (scoped.some((p) => !p)) {
    return json(
      {
        error: `Unknown product. Products: ${products.map((p) => p.slug).join(', ') || 'none yet'}.`,
      },
      400,
    )
  }

  await recordAudit(db, {
    orgId: who.orgId,
    actorId: who.userId,
    via: who.token ? 'api' : 'panel',
    tokenId: who.tokenId,
    action: 'export_data',
    targetName: kind,
    projectId: scoped.length === 1 ? (scoped[0]?.id ?? null) : null,
    detail: { kind, format, from, to, products: chosen },
  }).catch((err: unknown) => warn('export_data', err))
  const stream = await exportRows(clickhouse, {
    orgId: who.orgId,
    kind,
    products: products.map((p) => ({ id: p.id, slug: p.slug })),
    projectIds: chosen.length
      ? scoped.map((p) => p?.id ?? '')
      : who.access === null
        ? null
        : products.map((p) => p.id),
    from,
    to,
    format,
  })
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const name = `octadash-${kind}-${day(from)}-${day(new Date(to.getTime() - 1))}.${format === 'csv' ? 'csv' : 'ndjson'}`
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      ...CORS,
      'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
}

/** The period of an export from its query: the last 7 days when none is given. */
function periodOf(params: URLSearchParams) {
  const to = parseDate(params.get('to'), true) ?? new Date()
  const from = parseDate(params.get('from'), false) ?? new Date(to.getTime() - 7 * DAY)
  if (params.get('from') && !parseDate(params.get('from'), false)) return null
  if (params.get('to') && !parseDate(params.get('to'), true)) return null
  return from < to ? { from, to } : null
}

/**
 * `GET /api/v1/export/audit?from=&to=&item=&who=&product=&format=`: the audit
 * log, oldest first, for owners and admins (in the panel) or a token that
 * reads settings. Downloading it is itself a line in the log.
 */
/** The monthly service levels (service_levels) as CSV: a row per product and per monitor. */
async function serveSlaExport(request: Request) {
  const who = await caller(request, { session: true })
  if (!who) return unauthorized()
  if (who.scopes && !allows(who.scopes, 'monitors', 'read')) {
    return json({ error: 'This token needs read access to monitors.' }, 403)
  }
  if (!opensArea(who.areas, 'uptime')) {
    return json({ error: 'Your access in this organization leaves out Uptime.' }, 403)
  }
  const params = new URL(request.url).searchParams
  const month = params.get('month')
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return json({ error: 'month is a calendar month: 2026-11.' }, 400)
  }
  const { db } = services()
  const products = (await listProjects(db, who.orgId)).filter((p) => sees(who.access, p.id))
  const chosen = params
    .getAll('product')
    .flatMap((p) => p.split(','))
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  const scoped = chosen.map((c) => products.find((p) => p.slug === c || p.name.toLowerCase() === c))
  if (scoped.some((p) => !p)) {
    return json(
      { error: `Unknown product. Products: ${products.map((p) => p.slug).join(', ')}.` },
      400,
    )
  }
  const ids = scoped.length > 0 ? scoped.map((p) => p?.id as string) : products.map((p) => p.id)
  const report = await slaReport(who.orgId, ids, month)
  await recordAudit(db, {
    orgId: who.orgId,
    actorId: who.userId,
    via: who.token ? 'api' : 'panel',
    tokenId: who.tokenId,
    action: 'export_data',
    targetName: 'sla',
    projectId: scoped.length === 1 ? (scoped[0]?.id ?? null) : null,
    detail: { kind: 'sla', month: report.month, products: chosen },
  }).catch((err: unknown) => warn('export_data', err))
  return new Response(slaCsv(report), {
    headers: {
      ...CORS,
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="octadash-sla-${report.month}.csv"`,
      'cache-control': 'no-store',
    },
  })
}

async function serveAuditExport(request: Request) {
  const who = await caller(request, { session: true })
  if (!who) return unauthorized()
  if (who.scopes && !allows(who.scopes, 'settings', 'read')) {
    return json({ error: 'This token needs read access to settings.' }, 403)
  }
  if (who.access !== null || (!who.token && !canManage(who.role ?? ''))) {
    return json({ error: 'Only owners and admins read the audit log.' }, 403)
  }
  const params = new URL(request.url).searchParams
  const format = (params.get('format') ?? 'csv') as ExportFormat
  if (!EXPORT_FORMATS.includes(format)) {
    return json({ error: `format is ${EXPORT_FORMATS.join(' or ')}.` }, 400)
  }
  const period = periodOf(params)
  if (!period) return json({ error: 'from and to are dates, from before to.' }, 400)
  const item = params.get('item')
  if (item && !isAuditItem(item)) {
    return json({ error: `item is one of ${AUDIT_ITEMS.join(', ')}.` }, 400)
  }
  const { db } = services()
  const products = await listProjects(db, who.orgId)
  const chosen = params.get('product')?.trim().toLowerCase()
  const product = chosen
    ? products.find((p) => p.slug === chosen || p.name.toLowerCase() === chosen)
    : undefined
  if (chosen && !product) return json({ error: `Unknown product: ${chosen}.` }, 400)
  const actor = params.get('who')?.trim() || null
  if (actor && !/^[0-9a-f-]{36}$/i.test(actor)) return json({ error: 'who is a person id.' }, 400)
  const filter = {
    item: item && isAuditItem(item) ? item : null,
    actorId: actor,
    projectId: product?.id ?? null,
    from: period.from,
    to: period.to,
  }
  await recordAudit(db, {
    orgId: who.orgId,
    actorId: who.userId,
    via: who.token ? 'api' : 'panel',
    tokenId: who.tokenId,
    action: 'export_audit',
    targetName: 'audit',
    detail: { format, ...filter },
  }).catch((err: unknown) => warn('export_audit', err))
  const stream = exportAudit(db, who.orgId, filter, {
    format,
    products: products.map((p) => ({ id: p.id, slug: p.slug })),
  })
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const name = `octadash-audit-${day(period.from)}-${day(new Date(period.to.getTime() - 1))}.${format}`
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      ...CORS,
      'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
}
