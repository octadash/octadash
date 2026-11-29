'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'

/**
 * A dialog opened by the address (`?dialog=add`), so a link, a redirect or
 * the MCP's panel link can open it, and Back closes it. The page renders it
 * only while it is open; closing drops the parameter.
 */
export function UrlDialog({
  title,
  description,
  wide,
  children,
}: {
  title: string
  description?: ReactNode
  /** For long content: the code to copy, a table of keys. */
  wide?: boolean
  children: ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const close = () => {
    const next = new URLSearchParams(params.toString())
    next.delete('dialog')
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className={cn('max-h-[90svh] overflow-y-auto', wide ? 'sm:max-w-3xl' : 'sm:max-w-xl')}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}
