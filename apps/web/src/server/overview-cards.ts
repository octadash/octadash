import { getOverviewCards } from '@octadash/db'
import { cache } from 'react'
import { cleanCards, type OverviewCard } from '@/lib/overview-cards'
import { services } from './context'
import { requireOrg } from './session'

/** The cards the signed-in person chose for the Overview, or null for every card. */
export const loadOverviewCards = cache(async (): Promise<OverviewCard[] | null> => {
  const { org, user } = await requireOrg()
  return cleanCards(await getOverviewCards(services().db, org.id, user.id))
})
