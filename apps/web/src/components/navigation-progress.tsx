'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'
import { navigationTarget, pathOf } from '@/lib/navigation'

/** After this long, a navigation that never changed the address stops showing. */
const GIVE_UP_MS = 20_000
const MARK = 'data-navigating'

interface Navigation {
  /** The address being loaded (path and query), while one is. */
  pendingTo: string | null
  /**
   * Goes to an address the way a link does, and shows it loading. `source` is
   * the control that asked, kept clear while the rest of the page dims.
   */
  navigate: (
    href: string,
    options?: { replace?: boolean; scroll?: boolean; refresh?: boolean; source?: Element | null },
  ) => void
}

const NavigationContext = createContext<Navigation | null>(null)

/**
 * The screen's loading state: a page's period, a tab, a filter, the menu.
 * Outside the panel's frame (TV mode), navigation still works, without it.
 */
export function useNavigation(): Navigation {
  const context = useContext(NavigationContext)
  const router = useRouter()
  return (
    context ?? {
      pendingTo: null,
      navigate: (href, options) => {
        if (options?.replace) router.replace(href, { scroll: options.scroll })
        else router.push(href, { scroll: options?.scroll })
        if (options?.refresh) router.refresh()
      },
    }
  )
}

/** Calls back each time the address (path and query) changes. */
function AddressWatcher({ onChange }: { onChange: () => void }) {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const first = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the address changes
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    onChange()
  }, [pathname, search])
  return null
}

/**
 * The panel's content area. A click that loads another screen (or the same
 * screen with another period, tab or filter) shows at once: a bar on top,
 * the page dimmed except the control that was clicked, `aria-busy`, and a
 * status line for screen readers. It all ends when the new screen arrives.
 */
export function NavigationMain({
  className,
  loadingLabel,
  children,
}: {
  className?: string
  /** "Loading…", read by screen readers. */
  loadingLabel: string
  children: ReactNode
}) {
  const router = useRouter()
  const [pendingTo, setPendingTo] = useState<string | null>(null)
  const [transition, startTransition] = useTransition()
  const marked = useRef<Element | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const stop = useCallback(() => {
    clearTimeout(timer.current)
    marked.current?.removeAttribute(MARK)
    marked.current = null
    setPendingTo(null)
  }, [])

  const start = useCallback(
    (to: string, source: Element | null | undefined) => {
      marked.current?.removeAttribute(MARK)
      marked.current = source ?? null
      marked.current?.setAttribute(MARK, '')
      setPendingTo(to)
      clearTimeout(timer.current)
      timer.current = setTimeout(stop, GIVE_UP_MS)
    },
    [stop],
  )

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[href]')
      if (!(link instanceof HTMLAnchorElement)) return
      const to = navigationTarget(
        {
          href: link.href,
          target: link.getAttribute('target'),
          download: link.hasAttribute('download'),
          button: event.button,
          modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
        },
        window.location.href,
      )
      if (to) start(to, link)
    }
    // Capture: the click is seen even when a handler stops it later.
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [start])

  useEffect(() => () => clearTimeout(timer.current), [])

  const navigate = useCallback<Navigation['navigate']>(
    (href, options) => {
      start(pathOf(href), options?.source)
      startTransition(() => {
        if (options?.replace) router.replace(href, { scroll: options.scroll })
        else router.push(href, { scroll: options?.scroll })
        // After a save: the data under the dialog changed.
        if (options?.refresh) router.refresh()
      })
    },
    [router, start],
  )

  const pending = pendingTo !== null || transition
  const value = useMemo(() => ({ pendingTo, navigate }), [pendingTo, navigate])

  return (
    <NavigationContext.Provider value={value}>
      <Suspense fallback={null}>
        <AddressWatcher onChange={stop} />
      </Suspense>
      <div aria-hidden className="nav-progress" data-active={pending ? '' : undefined} />
      <p role="status" className="sr-only">
        {pending ? loadingLabel : ''}
      </p>
      <main
        className={className}
        aria-busy={pending || undefined}
        data-pending={pending ? '' : undefined}
      >
        {children}
      </main>
    </NavigationContext.Provider>
  )
}
