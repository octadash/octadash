import { createHash } from 'node:crypto'

/**
 * The person behind an id the app sent (a user id, an e-mail, PostHog's
 * distinct_id), hashed with the product: the same id counts as the same person
 * on phone and laptop, but the stored value says nothing about who it is and
 * differs between products. The ingest stores it; deleting a person's data
 * computes it again from the id the app uses.
 */
export function personId(projectId: string, id: string): string {
  if (!id) return ''
  return createHash('sha256').update(`${projectId}|person|${id}`).digest('hex').slice(0, 32)
}
