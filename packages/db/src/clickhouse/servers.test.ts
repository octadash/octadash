import { describe, expect, it } from 'vitest'
import { buildServers, HOST_METRICS, hoursUntilFull } from './servers'

const row = (over: Partial<Parameters<typeof buildServers>[0][number]>) => ({
  host: 'web-1',
  project: 'p1',
  name: HOST_METRICS.cpu,
  state: '',
  cpu: '',
  mountpoint: '',
  device: '',
  value: 0,
  at: '2026-12-16 10:00:00.000',
  ...over,
})

describe('buildServers', () => {
  it('puts each server together from its series', () => {
    const [server] = buildServers(
      [
        row({ cpu: 'cpu0', state: 'idle', value: 0.8 }),
        row({ cpu: 'cpu1', state: 'idle', value: 0.6 }),
        row({ cpu: 'cpu0', state: 'user', value: 0.15 }),
        row({ name: HOST_METRICS.load, value: 1.5 }),
        row({ name: HOST_METRICS.memory, state: 'used', value: 0.5 }),
        row({ name: HOST_METRICS.memoryBytes, state: 'used', value: 2e9 }),
        row({ name: HOST_METRICS.memoryBytes, state: 'free', value: 1e9 }),
        row({ name: HOST_METRICS.memoryBytes, state: 'cached', value: 1e9 }),
        row({ name: HOST_METRICS.disk, mountpoint: '/', device: '/dev/sda1', value: 0.75 }),
        row({ name: HOST_METRICS.diskBytes, mountpoint: '/', state: 'used', value: 75e9 }),
        row({ name: HOST_METRICS.diskBytes, mountpoint: '/', state: 'free', value: 25e9 }),
        row({ name: HOST_METRICS.diskBytes, mountpoint: '/data', state: 'used', value: 10e9 }),
        row({ name: HOST_METRICS.diskBytes, mountpoint: '/data', state: 'free', value: 90e9 }),
      ],
      [
        { host: 'web-1', direction: 'receive', device: 'eth0', bytes: 6000, ms: 60_000 },
        { host: 'web-1', direction: 'transmit', device: 'eth0', bytes: 12000, ms: 60_000 },
        // A reboot reset the counter: nothing counted.
        { host: 'web-1', direction: 'receive', device: 'eth1', bytes: -500, ms: 60_000 },
      ],
    )
    expect(server).toMatchObject({
      host: 'web-1',
      projectId: 'p1',
      load: 1.5,
      memory: 50,
      memoryUsedBytes: 2e9,
      memoryTotalBytes: 4e9,
      networkIn: 100,
      networkOut: 200,
    })
    expect(server?.cpu).toBeCloseTo(30)
    expect(server?.disks).toEqual([
      { mountpoint: '/', device: '/dev/sda1', percent: 75, sizeBytes: 100e9, usedBytes: 75e9 },
      { mountpoint: '/data', device: '', percent: 10, sizeBytes: 100e9, usedBytes: 10e9 },
    ])
  })
})

describe('hoursUntilFull', () => {
  it('draws the line to 100% only for a disk that fills with enough history', () => {
    expect(hoursUntilFull({ current: 0.9, perHour: 0.01, points: 24 })).toBeCloseTo(10)
    expect(hoursUntilFull({ current: 0.9, perHour: -0.01, points: 24 })).toBeNull()
    expect(hoursUntilFull({ current: 0.9, perHour: 0.01, points: 3 })).toBeNull()
    expect(hoursUntilFull({ current: 1.02, perHour: 0.01, points: 24 })).toBe(0)
  })
})
