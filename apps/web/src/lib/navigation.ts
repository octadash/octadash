/**
 * Which clicks start a navigation inside the panel, so the screen can say it
 * is loading. A link to another site, one that opens a new tab, a download, a
 * click with a modifier key, a file from `/api/` and a jump to an anchor of
 * the same page load no screen, and neither does a link to the address
 * already open.
 */
export interface LinkClick {
  /** The link's address, resolved. */
  href: string
  target: string | null
  download: boolean
  button: number
  modified: boolean
}

export function navigationTarget(click: LinkClick, current: string): string | null {
  if (click.button !== 0 || click.modified || click.download) return null
  if (click.target && click.target !== '_self') return null
  let next: URL
  let now: URL
  try {
    now = new URL(current)
    next = new URL(click.href, now)
  } catch {
    return null
  }
  if (next.origin !== now.origin) return null
  if (next.protocol !== 'http:' && next.protocol !== 'https:') return null
  // Files and exports, not screens.
  if (next.pathname.startsWith('/api/')) return null
  const path = `${next.pathname}${next.search}`
  if (path === `${now.pathname}${now.search}`) return null
  return path
}

/** An address as `navigationTarget` gives it: path and query, normalized. */
export function pathOf(href: string): string {
  const url = new URL(href, 'http://panel.invalid')
  return `${url.pathname}${url.search}`
}
