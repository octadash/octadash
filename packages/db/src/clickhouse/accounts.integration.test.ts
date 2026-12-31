import { afterAll, describe, expect, it } from 'vitest'
import {
  accountActivity,
  accountDetail,
  accountLastSeen,
  groupNames,
  issueAccounts,
} from './accounts'
import { createClickHouse } from './client'
import { type ErrorRow, insertErrors, releaseIssueIds, releaseStats } from './errors'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { insertReceived } from './received'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004c2'

describe.skipIf(!url)('accounts (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    for (const table of ['events', 'errors', 'received'])
      await client
        .command({ query: `DELETE FROM ${table} WHERE org_id = '${org}'` })
        .catch(() => {})
    await client.close()
  })

  it('reads what each account did and what broke for it', async () => {
    const project = crypto.randomUUID()
    const issue = crypto.randomUUID()
    const from = new Date('2026-12-01T00:00:00Z')
    const to = new Date('2026-12-03T00:00:00Z')
    const at = (hours: number) => toClickHouseTime(new Date(from.getTime() + hours * 3_600_000))
    const event = (
      hours: number,
      name: string,
      properties: Record<string, unknown>,
      over: Partial<EventRow> = {},
    ): EventRow => ({
      org_id: org,
      project_id: project,
      source_id: NO_SOURCE,
      uuid: crypto.randomUUID(),
      timestamp: at(hours),
      received_at: at(hours),
      event: name,
      distinct_id: `person-${hours % 2}`,
      session_id: '',
      properties: JSON.stringify(properties),
      ...over,
    })
    await insertEvents(client, [
      event(1, 'report_created', { $customer: 'acme' }),
      event(2, 'report_created', { $customer: 'acme' }),
      event(30, 'report_shared', { $customer: 'acme' }),
      event(3, 'report_created', { $customer: 'globex' }),
      event(4, 'report_created', {}),
      // Not counted: a bot, and an event outside the period.
      event(5, 'report_created', { $customer: 'acme' }, { is_bot: 1 }),
      event(60, 'report_created', { $customer: 'acme' }),
    ])
    const error = (hours: number, tags: Record<string, string>, release = ''): ErrorRow => ({
      org_id: org,
      project_id: project,
      source_id: NO_SOURCE,
      issue_id: issue,
      event_id: crypto.randomUUID().replaceAll('-', ''),
      fingerprint: 'f',
      timestamp: at(hours),
      received_at: at(hours),
      type: 'TypeError',
      value: 'x is undefined',
      level: 'error',
      handled: 0,
      platform: 'javascript',
      sdk: '',
      release,
      environment: '',
      culprit: '',
      url: '',
      path: '',
      browser: '',
      os: '',
      country: '',
      person: '',
      exception: '[]',
      breadcrumbs: '[]',
      tags: JSON.stringify(tags),
      trace_id: '',
    })
    await insertErrors(client, [
      error(6, { customer: 'globex' }, '1.0.0'),
      error(7, { 'octadash.customer': 'globex' }, '1.1.0'),
      error(8, { 'octadash.customer': 'initech' }, '1.1.0'),
      error(9, {}),
    ])
    await insertReceived(client, [
      {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        kind: 'posthog.$groupidentify',
        timestamp: at(1),
        received_at: at(1),
        payload: JSON.stringify({
          meta: {},
          body: {
            event: '$groupidentify',
            properties: {
              $group_type: 'company',
              $group_key: 'acme',
              $group_set: { name: 'Acme' },
            },
          },
        }),
        encoding: 'json',
        bytes: 100,
        masked: 0,
        // The dates here are fixed: kept long enough for the rows to outlive them.
        retention_days: 3650,
      },
    ])
    const scope = { orgId: org, projectIds: [project], from, to, timeZone: 'UTC' }

    const accounts = await accountActivity(client, scope)
    expect(accounts.map((a) => [a.account, a.events, a.people, a.errors, a.issues])).toEqual([
      ['acme', 3, 2, 0, 0],
      ['globex', 1, 1, 2, 1],
      ['initech', 0, 0, 1, 1],
    ])
    expect(accounts[0]?.lastSeen?.toISOString()).toBe('2026-12-02T06:00:00.000Z')

    const last = await accountLastSeen(client, { ...scope, to: new Date('2026-12-04T00:00:00Z') })
    expect(last.get(`${project}:acme`)?.toISOString()).toBe('2026-12-03T12:00:00.000Z')

    expect(await groupNames(client, scope)).toEqual(new Map([[`${project}:acme`, 'Acme']]))

    const acme = await accountDetail(client, scope, 'acme')
    expect(acme.days).toEqual([
      { day: '2026-12-01', events: 2, people: 2, errors: 0 },
      { day: '2026-12-02', events: 1, people: 1, errors: 0 },
    ])
    expect(acme.people).toBe(2)
    expect(acme.events.map((e) => [e.event, e.count])).toEqual([
      ['report_created', 2],
      ['report_shared', 1],
    ])
    const globex = await accountDetail(client, scope, 'globex')
    expect(globex.issues.map((i) => [i.issueId, i.count])).toEqual([[issue, 2]])
    expect(globex.days.find((d) => d.day === '2026-12-01')?.errors).toBe(2)

    const hit = await issueAccounts(client, scope)
    expect(hit.map((h) => [h.account, h.events])).toEqual([
      ['globex', 2],
      ['initech', 1],
    ])
    expect(await issueAccounts(client, scope, [crypto.randomUUID()])).toEqual([])

    const releases = await releaseStats(client, scope)
    expect(releases.map((r) => [r.release, r.events, r.issues])).toEqual([
      ['1.1.0', 2, 1],
      ['1.0.0', 1, 1],
    ])
    expect(releases[0]?.firstSeen.toISOString()).toBe('2026-12-01T07:00:00.000Z')
    expect(await releaseIssueIds(client, scope, '1.1.0')).toEqual(new Set([issue]))
    expect(await releaseIssueIds(client, scope, '2.0.0')).toEqual(new Set())
  })
})
