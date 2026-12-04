'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { createContext, type ReactNode, useContext, useState } from 'react'
import { cn } from '@/lib/utils'
import { useNavigation } from './navigation-progress'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'

const CloseContext = createContext<((options?: { refresh?: boolean }) => void) | null>(null)

/**
 * Closes the `UrlDialog` a form lives in, at once, as after a save; `null`
 * outside one.
 */
export function useUrlDialogClose() {
  return useContext(CloseContext)
}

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
  const { navigate } = useNavigation()
  const pathname = usePathname()
  const params = useSearchParams()
  // Closes at once; the page under it shows loading until the server answers.
  const [open, setOpen] = useState(true)
  const close = (options?: { refresh?: boolean }) => {
    const next = new URLSearchParams(params.toString())
    next.delete('dialog')
    const query = next.toString()
    setOpen(false)
    navigate(query ? `${pathname}?${query}` : pathname, {
      replace: true,
      scroll: false,
      refresh: options?.refresh,
    })
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        className={cn('max-h-[90svh] overflow-y-auto', wide ? 'sm:max-w-3xl' : 'sm:max-w-xl')}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <CloseContext.Provider value={close}>{children}</CloseContext.Provider>
      </DialogContent>
    </Dialog>
  )
}
