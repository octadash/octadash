import { describe, expect, it } from 'vitest'
import { incidentKindOf } from './alerts'

describe('incidentKindOf', () => {
  it('opens a provider outage for status monitors', () => {
    expect(incidentKindOf('status')).toBe('provider_down')
    expect(incidentKindOf('heartbeat')).toBe('heartbeat_missed')
    expect(incidentKindOf('site')).toBe('monitor_down')
    expect(incidentKindOf('udp')).toBe('monitor_down')
  })
})
