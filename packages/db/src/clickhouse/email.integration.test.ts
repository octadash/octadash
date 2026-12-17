import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import {
  type EmailEventRow,
  emailAccessBySender,
  emailByTag,
  emailProblemDomains,
  emailProblems,
  emailSeries,
  emailTotals,
  emailWindowBySender,
  insertEmailEvents,
} from './email'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000e4401'
const resend = '00000000-0000-4000-8000-0000000e4402'
const postmark = '00000000-0000-4000-8000-0000000e4403'
const T0 = new Date('2026-12-10T10:00:00Z')
const at = (min: number) =>
  new Date(T0.getTime() + min * 60_000).toISOString().replace('T', ' ').replace('Z', '')

describe.skipIf(!chUrl)('e-mail events (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  let n = 0
  const row = (over: Partial<EmailEventRow>): EmailEventRow => ({
    org_id: org,
    connection_id: resend,
    provider: 'resend',
    key: `k${n++}`,
    message_id: `m${n}`,
    type: 'sent',
    at: at(0),
    received_at: at(1),
    sender: 'shop.example',
    from_address: 'no-reply@shop.example',
    recipient_domain: 'mail.example',
    recipient_hash: 'h',
    subject: 'Welcome',
    tag: 'welcome',
    bounce: '',
    detail: '',
    body: '',
    ...over,
  })
  const shop = [{ connectionId: resend, sender: 'shop.example' }]
  const scope = {
    orgId: org,
    senders: shop,
    from: new Date(T0.getTime() - 3600_000),
    to: new Date(T0.getTime() + 86_400_000),
  }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({
      query: `ALTER TABLE email_events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    const rows: EmailEventRow[] = []
    for (let i = 0; i < 10; i++) rows.push(row({ message_id: `w${i}`, type: 'sent', at: at(i) }))
    for (let i = 0; i < 8; i++)
      rows.push(row({ message_id: `w${i}`, type: 'delivered', at: at(i + 1) }))
    rows.push(
      row({
        message_id: 'w8',
        type: 'bounced',
        bounce: 'hard',
        at: at(20),
        detail: 'no such user',
        recipient_domain: 'old.example',
      }),
    )
    rows.push(row({ message_id: 'w9', type: 'complained', at: at(30) }))
    rows.push(row({ message_id: 'r1', type: 'sent', tag: 'password-reset', at: at(40) }))
    rows.push(row({ message_id: 'r1', type: 'delayed', tag: 'password-reset', at: at(41) }))
    rows.push(row({ message_id: 'r1', type: 'delayed', tag: 'password-reset', at: at(51) }))
    // A webhook sent twice: the same key is kept once.
    const twice = row({ key: 'same', message_id: 'w0', type: 'opened', at: at(60) })
    rows.push(twice, { ...twice, received_at: at(70) })
    // Another sender and a Postmark server are not this product's.
    rows.push(row({ sender: 'blog.example', type: 'bounced', bounce: 'hard' }))
    rows.push(
      row({
        connection_id: postmark,
        provider: 'postmark',
        sender: '23/outbound',
        type: 'delivered',
      }),
    )
    rows.push(
      row({
        connection_id: postmark,
        provider: 'postmark',
        sender: '23/outbound',
        type: 'bounced',
        bounce: 'soft',
      }),
    )
    await insertEmailEvents(client, rows)
  })

  afterAll(async () => {
    await client.command({
      query: `ALTER TABLE email_events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    await client.close()
  })

  it('counts a product by its senders', async () => {
    const totals = await emailTotals(client, scope)
    expect(totals).toMatchObject({
      sent: 11,
      delivered: 8,
      bounced: 1,
      hardBounced: 1,
      complained: 1,
      delayed: 1,
      opened: 1,
      base: 11,
    })
  })

  it('has no sends for Postmark and divides by deliveries and bounces', async () => {
    const totals = await emailTotals(client, {
      ...scope,
      senders: [{ connectionId: postmark, sender: '23/outbound' }],
    })
    expect(totals.sent).toBeNull()
    expect(totals.base).toBe(2)
    expect(totals.bounced).toBe(1)
  })

  it('splits by kind of e-mail, problems and where they bounce', async () => {
    const tags = await emailByTag(client, scope)
    expect(tags.map((t) => [t.tag, t.sent, t.bounced])).toEqual([
      ['welcome', 10, 1],
      ['password-reset', 1, 0],
    ])
    expect(tags[0]?.lastDeliveredAt).toEqual(new Date(T0.getTime() + 8 * 60_000))
    expect(tags[1]?.lastDeliveredAt).toBeNull()
    const problems = await emailProblems(client, scope)
    expect(problems.map((p) => p.type)).toEqual(['complained', 'bounced'])
    expect(await emailProblemDomains(client, scope)).toEqual([
      { domain: 'mail.example', base: 11, problems: 1 },
      { domain: 'old.example', base: 0, problems: 1 },
    ])
    const series = await emailSeries(client, {
      ...scope,
      bucket: 'day',
      timeZone: 'America/Sao_Paulo',
    })
    expect(series.reduce((s, b) => s + b.sent, 0)).toBe(11)
    // Days without e-mail are there too, at zero, so the chart keeps its time scale.
    const hours = await emailSeries(client, { ...scope, bucket: 'hour', timeZone: 'UTC' })
    expect(hours.length).toBeGreaterThanOrEqual(
      Math.floor((scope.to.getTime() - scope.from.getTime()) / 3_600_000),
    )
  })

  it('counts the e-mails that let people in, today and the week before', async () => {
    const pattern = 'welcome|password'
    const now = await emailAccessBySender(client, new Date(T0.getTime() + 2 * 3600_000), pattern)
    expect(now.find((r) => r.orgId === org && r.sender === 'shop.example')).toMatchObject({
      base: 11,
      delivered: 8,
      hardBounced: 1,
      weekDelivered: 0,
    })
    const later = await emailAccessBySender(
      client,
      new Date(T0.getTime() + 3 * 86_400_000),
      pattern,
    )
    expect(later.find((r) => r.orgId === org && r.sender === 'shop.example')).toMatchObject({
      base: 0,
      delivered: 0,
      weekDelivered: 8,
    })
  })

  it('gives the signal its counts per sender', async () => {
    const rows = await emailWindowBySender(client, scope.from, scope.to)
    const shopRow = rows.find((r) => r.orgId === org && r.sender === 'shop.example')
    expect(shopRow).toMatchObject({ base: 11, hardBounced: 1, complained: 1 })
    expect(shopRow?.tags).toEqual(['welcome'])
  })
})
