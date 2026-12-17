import type { ReactNode } from 'react'
import { requireArea } from '@/server/session'

/** Opens for everyone whose limit includes this area (see Settings › Members). */
export default async function Layout({ children }: { children: ReactNode }) {
  await requireArea('security')
  return children
}
