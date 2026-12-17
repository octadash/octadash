import { sql } from 'kysely'
import type { Db } from './client'
import type { DkimSelectorBy, DkimStatus } from './schema'

/**
 * Senders of the e-mail connections (a domain, a Postmark server and
 * stream), each with its product and what is known of its DKIM record. The
 * events are in ClickHouse (`clickhouse/email.ts`); a product's e-mail is
 * the events of the senders that belong to it, so giving a sender its
 * product moves its whole history with it.
 */

const clip = (text: string, max: number) => text.slice(0, max)

/** "https://www.shop.example/app" → "shop.example". */
function hostOf(url: string | null): string {
  if (!url) return ''
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** The product whose address is the sender's domain or under it (mail.shop.example ↔ shop.example). */
export function productForDomain(
  domain: string,
  products: { id: string; url: string | null }[],
): string | null {
  const d = domain.toLowerCase()
  if (!d.includes('.')) return null
  const matches = products.filter((p) => {
    const host = hostOf(p.url)
    return host !== '' && (host === d || host.endsWith(`.${d}`) || d.endsWith(`.${host}`))
  })
  return matches.length === 1 ? (matches[0]?.id ?? null) : null
}

/**
 * Lists a sender the first time it shows up (a domain that matches exactly
 * one product's address gets that product) and notes when it was last seen.
 * Returns its product, or null while nobody gave it one.
 */
export async function noteEmailSender(
  db: Db,
  input: {
    orgId: string
    connectionId: string
    sender: string
    name: string
    /** A domain (Resend, SES), so a product can be found by address. */
    domain?: string
    /** The provider's fixed selector (Resend) or one seen in the e-mail's headers (SES). */
    dkim?: { selector: string; by: 'provider' | 'seen' } | null
  },
): Promise<string | null> {
  const existing = await db
    .selectFrom('email_sender')
    .select(['project_id', 'dkim_selector', 'dkim_selector_by'])
    .where('connection_id', '=', input.connectionId)
    .where('sender', '=', clip(input.sender, 300))
    .executeTakeFirst()
  if (existing) {
    const learn =
      input.dkim &&
      existing.dkim_selector_by !== 'person' &&
      existing.dkim_selector !== input.dkim.selector
    await db
      .updateTable('email_sender')
      .set({
        seen_at: sql`now()`,
        ...(learn && input.dkim
          ? {
              dkim_selector: clip(input.dkim.selector, 100),
              dkim_selector_by: input.dkim.by,
              dkim_status: null,
              dkim_checked_at: null,
            }
          : {}),
      })
      .where('connection_id', '=', input.connectionId)
      .where('sender', '=', clip(input.sender, 300))
      .execute()
    return existing.project_id
  }
  const products = input.domain
    ? await db
        .selectFrom('project')
        .select(['id', 'url'])
        .where('org_id', '=', input.orgId)
        .execute()
    : []
  const projectId = input.domain ? productForDomain(input.domain, products) : null
  const row = await db
    .insertInto('email_sender')
    .values({
      connection_id: input.connectionId,
      sender: clip(input.sender, 300),
      org_id: input.orgId,
      project_id: projectId,
      name: clip(input.name, 300) || clip(input.sender, 300),
      dkim_selector: input.dkim ? clip(input.dkim.selector, 100) : null,
      dkim_selector_by: input.dkim?.by ?? 'none',
    })
    .onConflict((oc) =>
      oc.columns(['connection_id', 'sender']).doUpdateSet({ seen_at: sql`now()` }),
    )
    .returning(['project_id'])
    .executeTakeFirstOrThrow()
  return row.project_id
}

export interface EmailSenderRow {
  connectionId: string
  sender: string
  name: string
  projectId: string | null
  dkimSelector: string | null
  dkimSelectorBy: DkimSelectorBy
  dkimStatus: DkimStatus | null
  dkimDetail: string
  dkimCheckedAt: Date | null
  seenAt: Date
}

function toRow(r: {
  connection_id: string
  sender: string
  name: string
  project_id: string | null
  dkim_selector: string | null
  dkim_selector_by: DkimSelectorBy
  dkim_status: DkimStatus | null
  dkim_detail: string
  dkim_checked_at: Date | null
  seen_at: Date
}): EmailSenderRow {
  return {
    connectionId: r.connection_id,
    sender: r.sender,
    name: r.name,
    projectId: r.project_id,
    dkimSelector: r.dkim_selector,
    dkimSelectorBy: r.dkim_selector_by,
    dkimStatus: r.dkim_status,
    dkimDetail: r.dkim_detail,
    dkimCheckedAt: r.dkim_checked_at,
    seenAt: r.seen_at,
  }
}

const COLUMNS = [
  'connection_id',
  'sender',
  'name',
  'project_id',
  'dkim_selector',
  'dkim_selector_by',
  'dkim_status',
  'dkim_detail',
  'dkim_checked_at',
  'seen_at',
] as const

/** The senders of the organization, or of some connections, newest first. */
export async function listEmailSenders(
  db: Db,
  orgId: string,
  filter: { connectionIds?: string[]; projectIds?: string[] } = {},
): Promise<EmailSenderRow[]> {
  let query = db.selectFrom('email_sender').select(COLUMNS).where('org_id', '=', orgId)
  if (filter.connectionIds) {
    if (filter.connectionIds.length === 0) return []
    query = query.where('connection_id', 'in', filter.connectionIds)
  }
  if (filter.projectIds) {
    if (filter.projectIds.length === 0) return []
    query = query.where('project_id', 'in', filter.projectIds)
  }
  const rows = await query.orderBy('seen_at', 'desc').execute()
  return rows.map(toRow)
}

/** "This is <product>'s" (null: nobody's). False when the sender is not on the connection. */
export async function setEmailSenderProduct(
  db: Db,
  orgId: string,
  connectionId: string,
  sender: string,
  projectId: string | null,
): Promise<boolean> {
  const result = await db
    .updateTable('email_sender')
    .set({ project_id: projectId })
    .where('org_id', '=', orgId)
    .where('connection_id', '=', connectionId)
    .where('sender', '=', sender)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

/** The DKIM selector a person typed (null: back to what the provider or the headers say). */
export async function setEmailSenderSelector(
  db: Db,
  orgId: string,
  connectionId: string,
  sender: string,
  selector: string | null,
): Promise<boolean> {
  const result = await db
    .updateTable('email_sender')
    .set(
      selector
        ? { dkim_selector: clip(selector, 100), dkim_selector_by: 'person' }
        : { dkim_selector: null, dkim_selector_by: 'none' },
    )
    .set({ dkim_status: null, dkim_checked_at: null, dkim_detail: '' })
    .where('org_id', '=', orgId)
    .where('connection_id', '=', connectionId)
    .where('sender', '=', sender)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

/** Senders whose DKIM record is due a check: with a selector, a domain, not checked in `everyMs`. */
export async function emailSendersToCheck(db: Db, now: Date, everyMs: number) {
  return db
    .selectFrom('email_sender')
    .innerJoin('connection', 'connection.id', 'email_sender.connection_id')
    .select([
      'email_sender.org_id',
      'email_sender.project_id',
      'email_sender.connection_id',
      'email_sender.sender',
      'email_sender.name',
      'email_sender.dkim_selector',
      'email_sender.dkim_status',
      'connection.integration',
    ])
    .where('email_sender.dkim_selector', 'is not', null)
    .where((eb) =>
      eb.or([
        eb('email_sender.dkim_checked_at', 'is', null),
        eb('email_sender.dkim_checked_at', '<', new Date(now.getTime() - everyMs)),
      ]),
    )
    .execute()
}

export async function saveDkimCheck(
  db: Db,
  connectionId: string,
  sender: string,
  check: { status: DkimStatus; detail: string; at: Date },
) {
  await db
    .updateTable('email_sender')
    .set({
      dkim_status: check.status,
      dkim_detail: clip(check.detail, 300),
      dkim_checked_at: check.at,
    })
    .where('connection_id', '=', connectionId)
    .where('sender', '=', sender)
    .execute()
}
