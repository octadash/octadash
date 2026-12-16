import { isAuditAction } from '@octadash/db/audit-actions'
import { cleanScopes, TOKEN_PRESETS } from '@octadash/db/token-scopes'
import { describe, expect, it } from 'vitest'
import { MCP_TOOLS, toolsFor } from './mcp-tools'

const names = (list: { name: string }[]) => list.map((t) => t.name)

describe('MCP tools', () => {
  it('have one name each, and every change or delete needs that permission', () => {
    expect(new Set(names(MCP_TOOLS)).size).toBe(MCP_TOOLS.length)
    for (const tool of MCP_TOOLS) {
      if (tool.deletes) expect(tool.needs.some(([, level]) => level === 'delete')).toBe(true)
      if (tool.needs.some(([, level]) => level === 'delete')) expect(tool.deletes).toBe(true)
    }
  })

  it('leave a line in the audit log for every change, under a known item', () => {
    const missing = MCP_TOOLS.filter((t) => (t.writes || t.deletes) && !isAuditAction(t.name))
    expect(names(missing)).toEqual([])
  })

  it('say they write when they need a write scope, so the change reaches the audit log', () => {
    // check_url only reads an address; connect_issue_tracker only answers with the panel page.
    const readsOnly = new Set(['check_url', 'connect_issue_tracker'])
    const silent = MCP_TOOLS.filter(
      (t) =>
        !t.writes &&
        !t.deletes &&
        !readsOnly.has(t.name) &&
        t.needs.some(([, level]) => level === 'write'),
    )
    expect(names(silent)).toEqual([])
  })

  it('show Read only nothing that changes anything', () => {
    const tools = toolsFor(cleanScopes(TOKEN_PRESETS.read))
    expect(tools.some((t) => t.writes || t.deletes)).toBe(false)
    expect(names(tools)).toContain('uptime_status')
    expect(names(tools)).toContain('overview')
    expect(names(tools)).not.toContain('set_overview_cards')
  })

  it('let Setup with AI add products, sources and monitors, and delete nothing', () => {
    const tools = names(toolsFor(cleanScopes(TOKEN_PRESETS.setup)))
    expect(tools).toEqual(
      expect.arrayContaining([
        'create_product',
        'create_source',
        'create_monitor',
        'save_funnel',
        'set_key_event',
      ]),
    )
    expect(tools.some((n) => n.startsWith('delete_'))).toBe(false)
    expect(tools).not.toContain('rotate_key')
  })
})
