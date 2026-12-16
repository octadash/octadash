import { Readable } from 'node:stream'
import { OCTADASH_VERSION } from '@octadash/core'
import {
  allows,
  EXPORT_FORMATS,
  EXPORT_KINDS,
  type ExportFormat,
  exportRows,
  findApiToken,
  isExportKind,
  isOrgManager,
  listProjects,
} from '@octadash/db'
import { z } from 'zod'
import { openApiFor, queryArguments, readsOnly } from '@/lib/rest'
import { services } from '@/server/context'
import { MCP_TOOLS, toolsFor } from '@/server/mcp-tools'
import { CORS, issuer } from '@/server/oauth'
import { accessOf, listMemberships, sees } from '@/server/session'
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
      access: null,
    }
  }
  if (!session) return null
  const viewer = await auth.api.getSession({ headers: request.headers })
  if (!viewer) return null
  const orgs = await listMemberships(viewer.user.id)
  const org = orgs.find((o) => o.id === viewer.session.activeOrganizationId) ?? orgs[0]
  if (!org || (await mustTurnOnTwoStep(org.id, viewer.user.id))) return null
  // Members see every area in the panel already: they can export all of it,
  // within the products they see.
  return {
    orgId: org.id,
    userId: viewer.user.id,
    scopes: null,
    token: false,
    access: await accessOf(org.id, viewer.user.id, org.role),
  }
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
