import { describe, expect, it } from 'vitest'
import en from '../../messages/en.json'
import pt from '../../messages/pt-BR.json'

function keys(obj: object, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  )
}

/**
 * Lists the screens read with `t.raw(...)` and `.map()`, as paths. A tool that
 * merges the files can turn a list into an object keyed "0", "1"... and the
 * screen then fails to render (it happened once, on 2026-12-16).
 */
function lists(obj: unknown, prefix = ''): string[] {
  if (Array.isArray(obj)) return [prefix]
  if (!obj || typeof obj !== 'object') return []
  return Object.entries(obj).flatMap(([k, v]) => lists(v, prefix ? `${prefix}.${k}` : k))
}

function numberedObjects(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object') return []
  const entries = Object.entries(obj)
  const numbered =
    !Array.isArray(obj) && entries.length > 0 && entries.every(([k], i) => k === String(i))
  return [
    ...(numbered ? [prefix] : []),
    ...entries.flatMap(([k, v]) => numberedObjects(v, prefix ? `${prefix}.${k}` : k)),
  ]
}

describe('messages', () => {
  it('has the same keys in every language', () => {
    expect(keys(pt).sort()).toEqual(keys(en).sort())
  })

  it('keeps lists as lists, in every language', () => {
    expect(numberedObjects(en)).toEqual([])
    expect(numberedObjects(pt)).toEqual([])
    expect(lists(pt).sort()).toEqual(lists(en).sort())
    expect(lists(en)).toContain('areaStart.areas.errors.features')
  })
})
