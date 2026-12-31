import { areaOf, scopeOf } from './areas'

/**
 * What goes along when a person moves inside the panel. The period goes
 * everywhere. Switching products (or to a group, or to all) in the same area
 * also keeps how the page was filtered, but only what means the same in every
 * product: a source, a release, a segment or a page address belongs to one
 * product, and in the next one it would only show an empty screen.
 */

const PERIOD_KEYS = ['period', 'from', 'to']

const VIEW_KEYS: Record<string, readonly string[]> = {
  traffic: ['metric'],
  usage: ['metric', 'q', 'client'],
  errors: ['tab', 'sort', 'metric'],
  money: ['metric'],
  logs: ['q', 'live', 'health', 'view'],
  result: ['month', 'basis'],
}

/** Traffic filters (`?f=country:BR`) that mean the same in every product. */
const SHARED_FILTERS = ['channel', 'source', 'country', 'device', 'browser', 'os', 'screen']

type Search = Pick<URLSearchParams, 'get' | 'getAll'>

function periodOf(search: Search): URLSearchParams {
  const kept = new URLSearchParams()
  for (const key of PERIOD_KEYS) {
    const value = search.get(key)
    if (value) kept.set(key, value)
  }
  return kept
}

/** A link of the panel with the period now in the address, unless it has its own. */
export function withPeriod(href: string, search: Search): string {
  const [rest = '', hash] = href.split('#')
  const [path = '', query] = rest.split('?')
  // A jump inside this page loads nothing.
  if (!path) return href
  const params = new URLSearchParams(query)
  if (!PERIOD_KEYS.some((key) => params.has(key))) {
    for (const [key, value] of periodOf(search)) params.set(key, value)
  }
  const text = params.toString()
  return `${path}${text ? `?${text}` : ''}${hash === undefined ? '' : `#${hash}`}`
}

/** Where the product picker leads: the open area of another product, group or all, filtered alike. */
export function switchHref(base: string, pathname: string, search: Search): string {
  const area = areaOf(pathname)
  const params = periodOf(search)
  // A page inside the area (an issue, Traces) has filters of its own, which the area does not read.
  if (area && pathname === `${scopeOf(pathname).base}/${area}`) {
    for (const key of VIEW_KEYS[area] ?? []) {
      const value = search.get(key)
      // A log pattern's id comes from the lines of one product.
      if (value && !(key === 'q' && area === 'logs' && value.includes('pattern:'))) {
        params.set(key, value)
      }
    }
    if (area === 'traffic') {
      for (const filter of search.getAll('f')) {
        if (SHARED_FILTERS.includes(filter.split(':')[0] ?? '')) params.append('f', filter)
      }
    }
  }
  const query = params.toString()
  return `${base}${area ? `/${area}` : ''}${query ? `?${query}` : ''}`
}
