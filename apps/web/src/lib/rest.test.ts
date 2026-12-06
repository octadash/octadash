import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { McpTool } from './mcp'
import { openApiFor, queryArguments, readsOnly } from './rest'

describe('queryArguments', () => {
  it('reads numbers, booleans and lists, and keeps slugs as text', () => {
    const args = queryArguments(
      new URLSearchParams('product=123abc&days=7&open=true&ids=["a","b"]&name=7 days'),
    )
    expect(args).toEqual({
      product: '123abc',
      days: 7,
      open: true,
      ids: ['a', 'b'],
      name: '7 days',
    })
  })

  it('turns a repeated key into a list', () => {
    expect(queryArguments(new URLSearchParams('product=a&product=b'))).toEqual({
      product: ['a', 'b'],
    })
  })

  it('keeps broken JSON as text', () => {
    expect(queryArguments(new URLSearchParams('q=[oops'))).toEqual({ q: '[oops' })
  })
})

const tool = (name: string, extra: Partial<McpTool<unknown>> = {}): McpTool<unknown> => ({
  name,
  title: name,
  description: `${name} does it`,
  input: z.object({ product: z.string().optional().describe('Product slug'), days: z.number() }),
  run: async () => null,
  ...extra,
})

describe('openApiFor', () => {
  it('gives every tool a POST and the read-only ones a GET', () => {
    const doc = openApiFor([tool('traffic'), tool('delete_product', { deletes: true })], {
      version: '1.0.0',
      serverUrl: 'https://panel.example.com',
    })
    const paths = doc.paths as Record<string, Record<string, { parameters?: unknown[] }>>
    expect(Object.keys(paths)).toEqual(['/api/v1/traffic', '/api/v1/delete_product'])
    expect(Object.keys(paths['/api/v1/traffic'] ?? {})).toEqual(['post', 'get'])
    expect(Object.keys(paths['/api/v1/delete_product'] ?? {})).toEqual(['post'])
    expect(paths['/api/v1/traffic']?.get?.parameters).toEqual([
      expect.objectContaining({ name: 'product', in: 'query', required: false }),
      expect.objectContaining({ name: 'days', in: 'query', required: true }),
    ])
    expect(doc.servers).toEqual([{ url: 'https://panel.example.com' }])
  })

  it('treats writes and deletes as not read-only', () => {
    expect(readsOnly({})).toBe(true)
    expect(readsOnly({ writes: true })).toBe(false)
    expect(readsOnly({ deletes: true })).toBe(false)
  })
})
