import {
  getSource,
  listProjects,
  listSources,
  type TokenResource,
  type TokenScopes,
} from '@octadash/db'
import { z } from 'zod'
import type { McpTool } from '@/lib/mcp'
import { services } from './context'

/**
 * What every tool call knows: the organization the token belongs to, the
 * person it acts for (who made it or approved the app) and what it may touch.
 */
export interface McpContext {
  orgId: string
  userId: string
  scopes: TokenScopes
  /** The token or AI app making the call, for the audit log. */
  tokenId?: string
  /** Where the call came in: the MCP server or the REST API. */
  via?: 'mcp' | 'api'
}

/** A tool with the scopes it needs: a token sees it only when it has them all. */
export type Tool = McpTool<McpContext> & {
  needs: [TokenResource, 'read' | 'write' | 'delete'][]
}

export type Project = Awaited<ReturnType<typeof listProjects>>[number]

export const product = z
  .string()
  .optional()
  .describe('Product slug or name, from list_products. Leave out for every product.')

/** One product, named: for tools that change something. */
export const oneProductInput = z
  .string()
  .describe('Product slug or name, from list_products or create_product.')

export async function productsOf(orgId: string, chosen: string | undefined) {
  const all = await listProjects(services().db, orgId)
  if (!chosen) return { all, scope: all }
  const wanted = chosen.trim().toLowerCase()
  const found = all.find((p) => p.slug === wanted || p.name.toLowerCase() === wanted)
  if (!found) {
    throw new Error(
      `No product "${chosen}". Products: ${all.map((p) => p.slug).join(', ') || 'none yet'}.`,
    )
  }
  return { all, scope: [found] }
}

/** One product by slug or name, or an error that lists them. */
export async function oneProduct(orgId: string, chosen: string) {
  const { scope } = await productsOf(orgId, chosen || undefined)
  const [project] = scope
  if (!project || scope.length !== 1)
    throw new Error('Name one product: its slug or name, from list_products.')
  return project
}

/** One source of a product by id or name, or an error that lists them. */
export async function oneSource(orgId: string, productName: string, chosen: string) {
  const project = await oneProduct(orgId, productName)
  const { db } = services()
  const sources = await listSources(db, orgId, project.id)
  const wanted = chosen.trim().toLowerCase()
  const found = sources.find((s) => s.id === wanted || s.name.toLowerCase() === wanted)
  if (!found) {
    throw new Error(
      `No source "${chosen}" in ${project.slug}. Sources: ${sources.map((s) => s.name).join(', ') || 'none yet'}.`,
    )
  }
  const source = await getSource(db, orgId, found.id)
  if (!source) throw new Error(`No source "${chosen}" in ${project.slug}.`)
  return { project, source }
}

export const slugOf = (all: Project[], id: string) => all.find((p) => p.id === id)?.slug ?? id
export const panelUrl = (url: string) => url.replace(/\/+$/, '')

/** A short answer for tools that change something: what was done and where to see it. */
export const done = (what: string, extra: Record<string, unknown> = {}) => ({
  done: what,
  ...extra,
})
