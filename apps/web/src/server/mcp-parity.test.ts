import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PANEL_ACTIONS } from './mcp-parity'
import { MCP_TOOLS } from './mcp-tools'

const ACTIONS_DIR = join(__dirname, '..', 'actions')

/** Every server action the panel exports, by name. */
function panelActions() {
  const names: string[] = []
  for (const file of readdirSync(ACTIONS_DIR)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
    const source = readFileSync(join(ACTIONS_DIR, file), 'utf8')
    if (!/^'use server'/m.test(source)) continue
    for (const match of source.matchAll(/^export async function (\w+)/gm))
      names.push(match[1] as string)
  }
  return names.sort()
}

describe('MCP parity with the panel', () => {
  const actions = panelActions()
  const tools = new Set(MCP_TOOLS.map((t) => t.name))

  it('finds the actions', () => {
    expect(actions.length).toBeGreaterThan(100)
  })

  it('says how the MCP does every action of the panel', () => {
    const missing = actions.filter((name) => !(name in PANEL_ACTIONS))
    expect(missing, 'add each to src/server/mcp-parity.ts: tools, { panel } or { none }').toEqual(
      [],
    )
  })

  it('names only actions that exist', () => {
    const gone = Object.keys(PANEL_ACTIONS).filter((name) => !actions.includes(name))
    expect(gone).toEqual([])
  })

  it('names only tools that exist, with a reason when there is none', () => {
    for (const [action, parity] of Object.entries(PANEL_ACTIONS)) {
      if (Array.isArray(parity)) {
        expect(parity.length, action).toBeGreaterThan(0)
        for (const tool of parity) expect(tools.has(tool), `${action} → ${tool}`).toBe(true)
      } else {
        const reason = 'panel' in parity ? parity.panel : (parity as { none: string }).none
        expect(reason.length, action).toBeGreaterThan(10)
      }
    }
  })

  it('has panel_page for what only the panel takes', () => {
    expect(tools.has('panel_page')).toBe(true)
  })
})
