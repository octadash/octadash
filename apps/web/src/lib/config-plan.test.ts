import { describe, expect, it } from 'vitest'
import { type CurrentState, dailyCron, describeChange, planConfig } from './config-plan'

const state = (): CurrentState => ({
  products: [
    {
      name: 'Pagebird',
      slug: 'pagebird',
      slo: null,
      monitors: [
        {
          name: 'Site',
          kind: 'site',
          url: 'https://pagebird.example',
          interval: 60,
          timeout: 10,
        },
        { name: 'Nightly backup', kind: 'heartbeat', cron: '0 3 * * *', grace: 1800 },
        { name: 'Old API', kind: 'health', url: 'https://old.pagebird.example/health' },
      ],
      rules: {
        monitor_down: { level: 'emergency', params: {}, channels: [], overridden: false },
        error_spike: {
          level: 'signal',
          params: { times: 5 },
          channels: ['Ops'],
          overridden: true,
        },
      },
    },
  ],
  rules: {
    monitor_down: { level: 'emergency', params: {}, channels: [] },
    error_spike: { level: 'signal', params: { times: 3 }, channels: [] },
  },
  channels: [{ name: 'Ops', kind: 'slack', enabled: true, language: 'en' }],
})

describe('planConfig', () => {
  it('changes nothing when the file says what already exists', () => {
    const plan = planConfig(
      {
        version: 1,
        products: [
          {
            name: 'pagebird',
            monitors: [
              // A trailing slash and a daily_at written as a time are the same thing.
              {
                name: 'site',
                kind: 'site',
                url: 'https://pagebird.example/',
                interval: 60,
                // 0 is "no slow line", which the server keeps as none.
                slow_ms: 0,
              },
              { name: 'Nightly backup', kind: 'heartbeat', daily_at: '03:00' },
              { name: 'Old API', kind: 'health', keyword: '' },
            ],
            rules: { error_spike: { level: 'signal', channels: ['ops'] } },
          },
        ],
        channels: [{ name: 'Ops', enabled: true }],
      },
      state(),
      { prune: true },
    )
    expect(plan).toEqual({ changes: [], errors: [] })
  })

  it('creates what is missing and updates only the fields the file gives', () => {
    const plan = planConfig(
      {
        version: 1,
        products: [
          {
            name: 'Pagebird',
            slo: 99.9,
            monitors: [
              { name: 'Site', kind: 'site', interval: 30, keyword: 'Pagebird' },
              {
                name: 'API',
                kind: 'health',
                url: 'https://api.pagebird.example/health',
                slo: 99.95,
              },
            ],
          },
          { name: 'Lumen', monitors: [{ name: 'Site', kind: 'site', url: 'lumen.example' }] },
        ],
        rules: { error_spike: { params: { times: 4 }, channels: ['Ops'] } },
      },
      state(),
    )
    expect(plan.errors).toEqual([])
    expect(plan.changes.map(describeChange)).toEqual([
      '~ update rule error_spike: params.times 3 → 4, channels every channel → Ops',
      '~ update product Pagebird: slo none → 99.9',
      '~ update monitor Site (Pagebird): interval 60 → 30, keyword none → "Pagebird"',
      '+ create monitor API (Pagebird)',
      '+ create product Lumen',
      '+ create monitor Site (Lumen)',
    ])
    const api = plan.changes.find((c) => c.name === 'API')
    expect(api?.calls).toEqual([
      {
        tool: 'create_monitor',
        args: {
          product: 'Pagebird',
          name: 'API',
          kind: 'health',
          url: 'https://api.pagebird.example/health',
        },
      },
      { tool: 'set_slo', args: { product: 'Pagebird', monitor: 'API', target: 99.95 } },
    ])
    const site = plan.changes.find((c) => c.item === 'monitor' && c.name === 'Site')
    expect(site?.calls).toEqual([
      {
        tool: 'update_monitor',
        args: { product: 'Pagebird', monitor: 'Site', interval: 30, keyword: 'Pagebird' },
      },
    ])
  })

  it('deletes and resets only with prune, and only in the products the file names', () => {
    const doc = {
      version: 1 as const,
      products: [
        {
          name: 'Pagebird',
          monitors: [
            { name: 'Site', kind: 'site' },
            { name: 'Nightly backup', kind: 'heartbeat' },
          ],
          rules: {},
        },
      ],
    }
    expect(planConfig(doc, state()).changes).toEqual([])
    const pruned = planConfig(doc, state(), { prune: true })
    expect(pruned.changes.map(describeChange)).toEqual([
      '- delete monitor Old API (Pagebird)',
      '↺ reset rule error_spike (Pagebird)',
    ])
    expect(pruned.changes[1]?.calls[0]).toEqual({
      tool: 'set_alert_rule',
      args: { kind: 'error_spike', product: 'Pagebird', reset: true },
    })
    // A product without a monitors list leaves its monitors alone, even with prune.
    expect(
      planConfig({ version: 1, products: [{ name: 'Pagebird' }] }, state(), { prune: true })
        .changes,
    ).toEqual([])
  })

  it('stops on what it cannot do: a missing channel, a new kind, a name twice', () => {
    const plan = planConfig(
      {
        version: 1,
        products: [
          {
            name: 'Pagebird',
            monitors: [
              { name: 'Site', kind: 'health' },
              { name: 'API', kind: 'site' },
              { name: 'api', kind: 'site' },
            ],
            rules: { monitor_down: { channels: ['Pager'] } },
          },
        ],
        channels: [{ name: 'Email' }, { name: 'Ops', kind: 'telegram' }],
      },
      state(),
    )
    expect(plan.errors).toEqual([
      'No channel "Email". Make it in the panel (Octadash settings > Alert channels); its secrets stay out of the file.',
      'Channel "Ops" is slack, not telegram.',
      'Pagebird: monitor "api" is in the file twice.',
      'Pagebird: monitor "Site" is site, not health. A monitor keeps its kind: give the new one another name, and delete the old one in the panel or with prune.',
      'Pagebird: rule monitor_down: no channel "Pager". Make it in the panel (Octadash settings > Alert channels); its secrets stay out of the file.',
    ])
  })

  it('moves heartbeats between a schedule and an interval, and pauses', () => {
    const plan = planConfig(
      {
        version: 1,
        products: [
          {
            name: 'Pagebird',
            monitors: [
              { name: 'Nightly backup', kind: 'heartbeat', interval: 3600, paused: true },
              { name: 'Old API', kind: 'health', paused: false },
            ],
          },
        ],
        channels: [{ name: 'Ops', enabled: false, language: 'pt-BR' }],
      },
      state(),
    )
    expect(plan.changes.map((c) => c.calls)).toEqual([
      [{ tool: 'update_channel', args: { channel: 'Ops', enabled: false, language: 'pt-BR' } }],
      [
        {
          tool: 'update_monitor',
          args: {
            product: 'Pagebird',
            monitor: 'Nightly backup',
            every_interval: true,
            interval: 3600,
            paused: true,
          },
        },
      ],
    ])
  })

  it('reads daily_at as the cron the server keeps', () => {
    expect(dailyCron('03:00')).toBe('0 3 * * *')
    expect(dailyCron('23:45')).toBe('45 23 * * *')
    expect(dailyCron('24:00')).toBeNull()
  })
})
