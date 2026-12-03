import type { Db } from './client'

/** The cards one person chose for the Overview, in order, or null without a choice. */
export async function getOverviewCards(
  db: Db,
  orgId: string,
  userId: string,
): Promise<string[] | null> {
  const row = await db
    .selectFrom('overview_cards')
    .select('cards')
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return row?.cards ?? null
}

/** Saves one person's cards, in order; null (or none) goes back to every card. */
export async function setOverviewCards(
  db: Db,
  orgId: string,
  userId: string,
  cards: string[] | null,
  at = new Date(),
): Promise<void> {
  if (!cards || cards.length === 0) {
    await db
      .deleteFrom('overview_cards')
      .where('org_id', '=', orgId)
      .where('user_id', '=', userId)
      .execute()
    return
  }
  await db
    .insertInto('overview_cards')
    .values({ org_id: orgId, user_id: userId, cards, updated_at: at })
    .onConflict((oc) => oc.columns(['org_id', 'user_id']).doUpdateSet({ cards, updated_at: at }))
    .execute()
}
