/**
 * The kinds of the data export, in the order the panel lists them (the same
 * as EXPORT_KINDS in @octadash/db, which the browser cannot import). Kept out
 * of the client components: a server page that imports a value from a
 * 'use client' file gets a reference to it, not the array.
 */
export const EXPORT_KIND_NAMES = [
  'events',
  'errors',
  'logs',
  'spans',
  'metrics',
  'uptime_checks',
  'ai_calls',
  'usage_costs',
  'payments',
] as const
export type ExportKindName = (typeof EXPORT_KIND_NAMES)[number]
