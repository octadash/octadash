'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

/** A public status page reads itself again every minute while it is open. Renders nothing. */
export function StatusRefresh({ everyMs = 60_000 }: { everyMs?: number }) {
  const router = useRouter()
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh()
    }, everyMs)
    return () => clearInterval(timer)
  }, [router, everyMs])
  return null
}
