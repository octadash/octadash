import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  emailSendersToCheck,
  listEmailSenders,
  noteEmailSender,
  productForDomain,
  saveDkimCheck,
  setEmailSenderProduct,
  setEmailSenderSelector,
} from './email'
import { migrateToLatest } from './migrate'
import { createConnection } from './money'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000e4411'

describe('productForDomain', () => {
  const products = [
    { id: 'shop', url: 'https://www.shop.example/app' },
    { id: 'blog', url: 'blog.example' },
    { id: 'none', url: null },
  ]
  it('matches the domain, a subdomain or the parent, and only one product', () => {
    expect(productForDomain('shop.example', products)).toBe('shop')
    expect(productForDomain('mail.shop.example', products)).toBe('shop')
    expect(productForDomain('blog.example', products)).toBe('blog')
    expect(productForDomain('other.example', products)).toBeNull()
    expect(productForDomain('example', products)).toBeNull()
    expect(
      productForDomain('shop.example', [...products, { id: 'twin', url: 'https://shop.example' }]),
    ).toBeNull()
  })
})

describe.skipIf(!url)('e-mail senders (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  let connection = ''
  const clean = async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
    const p = await createProject(db, org, { name: 'Shop' })
    // The address is written by the product settings, not through this table's type.
    await sql`UPDATE project SET url = 'https://shop.example' WHERE id = ${p.id}`.execute(db)
    shop = p.id
    connection = randomUUID()
    await createConnection(db, org, connection, {
      integration: 'resend',
      name: 'Resend',
      secrets: '{}',
      keyHint: '',
      webhookToken: 'a'.repeat(32),
    })
  })

  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('lists a sender once, with the product its domain matches', async () => {
    const first = await noteEmailSender(db, {
      orgId: org,
      connectionId: connection,
      sender: 'mail.shop.example',
      name: 'mail.shop.example',
      domain: 'mail.shop.example',
      dkim: { selector: 'resend', by: 'provider' },
    })
    expect(first).toBe(shop)
    const unknown = await noteEmailSender(db, {
      orgId: org,
      connectionId: connection,
      sender: 'news.example',
      name: 'news.example',
      domain: 'news.example',
    })
    expect(unknown).toBeNull()
    const senders = await listEmailSenders(db, org)
    expect(senders.map((s) => [s.sender, s.projectId, s.dkimSelector])).toEqual(
      expect.arrayContaining([
        ['mail.shop.example', shop, 'resend'],
        ['news.example', null, null],
      ]),
    )
  })

  it('gives a sender its product and keeps a selector a person typed', async () => {
    expect(await setEmailSenderProduct(db, org, connection, 'news.example', shop)).toBe(true)
    expect(await setEmailSenderProduct(db, org, connection, 'nope.example', shop)).toBe(false)
    expect(await listEmailSenders(db, org, { projectIds: [shop] })).toHaveLength(2)

    await setEmailSenderSelector(db, org, connection, 'news.example', 's1')
    // A selector seen later in the headers does not replace the person's.
    await noteEmailSender(db, {
      orgId: org,
      connectionId: connection,
      sender: 'news.example',
      name: 'news.example',
      dkim: { selector: 'seen1', by: 'seen' },
    })
    const news = (await listEmailSenders(db, org)).find((s) => s.sender === 'news.example')
    expect(news).toMatchObject({ dkimSelector: 's1', dkimSelectorBy: 'person' })
  })

  it('checks each selector again once a day', async () => {
    const now = new Date()
    const due = await emailSendersToCheck(db, now, 86_400_000)
    expect(
      due
        .filter((d) => d.org_id === org)
        .map((d) => d.sender)
        .sort(),
    ).toEqual(['mail.shop.example', 'news.example'])
    await saveDkimCheck(db, connection, 'news.example', {
      status: 'ok',
      detail: '2048 bits',
      at: now,
    })
    const after = await emailSendersToCheck(db, now, 86_400_000)
    expect(after.filter((d) => d.org_id === org).map((d) => d.sender)).toEqual([
      'mail.shop.example',
    ])
  })
})
