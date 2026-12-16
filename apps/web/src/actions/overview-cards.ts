'use server'

import { setOverviewCards } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { cleanCards } from '@/lib/overview-cards'
import { services } from '@/server/context'
import { requireTwoStepDone } from '@/server/session'

/**
 * Saves the cards the signed-in person wants at the top of the Overview, in
 * order; null goes back to every card. Only this person's view changes.
 */
export async function saveOverviewCardsAction(cards: string[] | null) {
  const { org, user } = await requireTwoStepDone()
  await setOverviewCards(services().db, org.id, user.id, cards === null ? null : cleanCards(cards))
  revalidatePath('/', 'layout')
}
