'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import type { ComponentProps } from 'react'
import { withPeriod } from '@/lib/carry'

/** A link to another page with a period (a product, an area) that keeps the one chosen here. */
export function PeriodLink({
  href,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  return <Link href={withPeriod(href, useSearchParams())} {...props} />
}
