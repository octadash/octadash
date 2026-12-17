import { createHmac, createSign, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { emailProvider, recipientOf } from './index'
import { snsSignedText } from './ses'
import type { EmailProvider } from './types'

const received = new Date('2026-12-16T10:00:00Z')

describe('Resend', () => {
  const provider = emailProvider('resend') as EmailProvider
  const secret = `whsec_${Buffer.from('a-test-secret-of-some-length').toString('base64')}`
  const body = JSON.stringify({
    type: 'email.bounced',
    created_at: '2026-12-16T09:59:00.000Z',
    data: {
      email_id: 'e-1',
      from: 'Shop <no-reply@shop.example>',
      to: ['someone@mail.example'],
      subject: 'Welcome, someone@mail.example',
      bounce: { message: 'Mailbox someone@mail.example does not exist', type: 'Permanent' },
      tags: { user_id: '123', category: 'welcome' },
    },
  })
  const sign = (id: string, ts: number) => {
    const key = Buffer.from(secret.slice(6), 'base64')
    const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')
    return new Headers({
      'svix-id': id,
      'svix-timestamp': String(ts),
      'svix-signature': `v1,${sig}`,
    })
  }

  it('checks the Svix signature and its time', async () => {
    const ts = Math.floor(received.getTime() / 1000)
    const deps = { fetch }
    expect(
      await provider.verify({ body, headers: sign('msg_1', ts), received }, secret, deps),
    ).toBe(true)
    expect(
      await provider.verify(
        { body: `${body} `, headers: sign('msg_1', ts), received },
        secret,
        deps,
      ),
    ).toBe(false)
    expect(
      await provider.verify({ body, headers: sign('msg_1', ts - 3600), received }, secret, deps),
    ).toBe(false)
    expect(await provider.verify({ body, headers: sign('msg_1', ts), received }, '', deps)).toBe(
      false,
    )
  })

  it('reads a bounce without keeping the address', () => {
    const result = provider.parse({ body, headers: new Headers({ 'svix-id': 'msg_1' }), received })
    expect(result.kind).toBe('events')
    if (result.kind !== 'events') return
    const [event] = result.events
    expect(event).toMatchObject({
      type: 'bounced',
      bounce: 'hard',
      sender: { id: 'shop.example' },
      from: 'no-reply@shop.example',
      tag: 'welcome',
      subject: 'Welcome, [email]',
      detail: 'Mailbox [email] does not exist',
    })
    expect(event?.recipient).toBe('someone@mail.example')
    const kept = recipientOf(event?.recipient ?? '', 'org-1')
    expect(kept.domain).toBe('mail.example')
    expect(kept.hash).toHaveLength(32)
    expect(kept.hash).not.toBe(recipientOf('someone@mail.example', 'org-2').hash)
  })

  it('leaves out what is not about e-mails sent', () => {
    const other = JSON.stringify({ type: 'contact.created', data: {} })
    expect(provider.parse({ body: other, headers: new Headers(), received }).kind).toBe('other')
  })
})

describe('Postmark', () => {
  const provider = emailProvider('postmark') as EmailProvider
  const auth = (pass: string) =>
    new Headers({ authorization: `Basic ${Buffer.from(`octadash:${pass}`).toString('base64')}` })

  it('checks the basic auth password Octadash made', async () => {
    const deps = { fetch }
    expect(
      await provider.verify(
        { body: '{}', headers: auth('p4ss-word'), received },
        'p4ss-word',
        deps,
      ),
    ).toBe(true)
    expect(
      await provider.verify({ body: '{}', headers: auth('other'), received }, 'p4ss-word', deps),
    ).toBe(false)
    expect(
      await provider.verify({ body: '{}', headers: new Headers(), received }, 'p4ss-word', deps),
    ).toBe(false)
  })

  it('reads deliveries, bounces and complaints by server and stream', () => {
    const delivery = provider.parse({
      body: JSON.stringify({
        RecordType: 'Delivery',
        ServerID: 23,
        MessageStream: 'outbound',
        MessageID: 'm-1',
        Recipient: 'a@mail.example',
        Tag: 'password-reset',
        DeliveredAt: '2026-12-16T09:00:00Z',
      }),
      headers: new Headers(),
      received,
    })
    expect(delivery.kind === 'events' && delivery.events[0]).toMatchObject({
      type: 'delivered',
      sender: { id: '23/outbound', name: 'Server 23 · outbound' },
      tag: 'password-reset',
    })
    const bounce = provider.parse({
      body: JSON.stringify({
        RecordType: 'Bounce',
        ID: 42,
        Type: 'SoftBounce',
        ServerID: 23,
        MessageID: 'm-2',
        Email: 'b@mail.example',
        From: 'no-reply@shop.example',
        Description: 'Mailbox full',
        BouncedAt: '2026-12-16T09:01:00Z',
      }),
      headers: new Headers(),
      received,
    })
    expect(bounce.kind === 'events' && bounce.events[0]).toMatchObject({
      type: 'bounced',
      bounce: 'soft',
      recipient: 'b@mail.example',
      detail: 'Mailbox full',
    })
    const auto = provider.parse({
      body: JSON.stringify({ RecordType: 'Bounce', Type: 'AutoResponder', ServerID: 23 }),
      headers: new Headers(),
      received,
    })
    expect(auto.kind).toBe('other')
  })
})

describe('Amazon SES through SNS', () => {
  const provider = emailProvider('ses') as EmailProvider
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const certUrl = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-x.pem'
  const fakeFetch = (async (url: string) =>
    url === certUrl ? new Response(pem) : new Response('', { status: 404 })) as typeof fetch
  const signed = (message: Record<string, unknown>) => ({
    ...message,
    SignatureVersion: '2',
    SigningCertURL: certUrl,
    Signature: createSign('RSA-SHA256').update(snsSignedText(message)).sign(privateKey, 'base64'),
  })
  const sesEvent = {
    eventType: 'Bounce',
    mail: {
      timestamp: '2026-12-16T09:00:00Z',
      source: 'Shop <no-reply@shop.example>',
      messageId: 'ses-1',
      destination: ['x@mail.example'],
      commonHeaders: { subject: 'Your code' },
      tags: { 'ses:configuration-set': ['main'], category: ['login-code'] },
      headers: [
        { name: 'DKIM-Signature', value: 'v=1; a=rsa-sha256; d=shop.example; s=abc123; h=From' },
        { name: 'DKIM-Signature', value: 'v=1; d=amazonses.com; s=xyz' },
      ],
    },
    bounce: {
      bounceType: 'Permanent',
      bounceSubType: 'General',
      bouncedRecipients: [
        { emailAddress: 'x@mail.example', diagnosticCode: 'smtp; 550 unknown user' },
      ],
      timestamp: '2026-12-16T09:00:05Z',
    },
  }
  const notification = signed({
    Type: 'Notification',
    MessageId: 'sns-1',
    TopicArn: 'arn:aws:sns:us-east-1:1:octadash',
    Message: JSON.stringify(sesEvent),
    Timestamp: '2026-12-16T09:00:06Z',
  })

  it('checks the Amazon signature and the pinned topic', async () => {
    const body = JSON.stringify(notification)
    const deps = { fetch: fakeFetch }
    expect(await provider.verify({ body, headers: new Headers(), received }, '', deps)).toBe(true)
    expect(
      await provider.verify(
        { body, headers: new Headers(), received },
        'arn:aws:sns:us-east-1:1:octadash',
        deps,
      ),
    ).toBe(true)
    expect(
      await provider.verify(
        { body, headers: new Headers(), received },
        'arn:aws:sns:us-east-1:1:other',
        deps,
      ),
    ).toBe(false)
    const forged = JSON.stringify({ ...notification, Message: '{}' })
    expect(
      await provider.verify({ body: forged, headers: new Headers(), received }, '', deps),
    ).toBe(false)
    const elsewhere = JSON.stringify({
      ...notification,
      SigningCertURL: 'https://evil.example/x.pem',
    })
    expect(
      await provider.verify({ body: elsewhere, headers: new Headers(), received }, '', deps),
    ).toBe(false)
  })

  it('reads the event, its tag and the DKIM selector', () => {
    const result = provider.parse({
      body: JSON.stringify(notification),
      headers: new Headers(),
      received,
    })
    expect(result.kind).toBe('events')
    if (result.kind !== 'events') return
    expect(result.events[0]).toMatchObject({
      type: 'bounced',
      bounce: 'hard',
      sender: { id: 'shop.example' },
      tag: 'login-code',
      detail: 'General · smtp; 550 unknown user',
      at: new Date('2026-12-16T09:00:05Z'),
    })
    expect(result.dkim).toEqual([{ domain: 'shop.example', selector: 'abc123' }])
  })

  it('asks to confirm a subscription only at an Amazon address', () => {
    const confirm = (url: string) =>
      provider.parse({
        body: JSON.stringify({
          Type: 'SubscriptionConfirmation',
          SubscribeURL: url,
          TopicArn: 't',
        }),
        headers: new Headers(),
        received,
      })
    expect(confirm('https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription').kind).toBe(
      'confirm',
    )
    expect(confirm('https://evil.example/confirm').kind).toBe('other')
  })
})
