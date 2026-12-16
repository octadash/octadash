import { describe, expect, it } from 'vitest'
import { type ContainerUsage, usageOf } from './containers'

const at = new Date('2026-12-16T05:00:00Z')
const u = (cpu: number, memoryBytes: number): ContainerUsage => ({
  cpu,
  memoryBytes,
  memoryLimitBytes: null,
  at,
})

describe('usageOf', () => {
  const usage = new Map([
    ['abcd1234efgh5678-20261216', u(12.5, 100)],
    ['postgres-zxcv0987asdf6543', u(3, 400)],
    ['redis-zxcv0987asdf6543', u(1, 50)],
  ])

  it('matches an app container by its id', () => {
    expect(usageOf(usage, 'abcd1234efgh5678')).toMatchObject({ cpu: 12.5, containers: 1 })
  })

  it('adds up the containers of a service', () => {
    expect(usageOf(usage, 'zxcv0987asdf6543')).toMatchObject({
      cpu: 4,
      memoryBytes: 450,
      containers: 2,
    })
  })

  it('finds nothing for another item or a short id', () => {
    expect(usageOf(usage, 'nothing0nothing0')).toBeNull()
    expect(usageOf(usage, 'abc')).toBeNull()
  })
})
