import { createHash } from 'node:crypto'
import type { ErrorException } from './clickhouse/errors'

/**
 * What makes two error events the same issue, and the words people read for
 * where it happened. The ingest runs it when an event arrives; the worker runs
 * it again after a source map turned minified frames into the app's own code,
 * so every build of the same bug stays one issue.
 */

/**
 * A file as people read it: no protocol, host or query, no bundler prefix.
 * "https://shop.example/_next/static/chunks/app/page-3f2a.js?v=1" becomes
 * "/_next/static/chunks/app/page-3f2a.js"; "webpack://_N_E/./app/page.tsx"
 * becomes "app/page.tsx".
 */
export function cleanFilename(name: string): string {
  let file = name.trim()
  file = file.replace(/^webpack:\/\/[^/]*\//, '').replace(/^app:\/\/\/?/, '/')
  file = file.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
  file = file.replace(/[?#].*$/, '')
  file = file.replace(/^\.\//, '').replace(/^~\//, '')
  return file
}

/** Code that is not the app's own: packages, the runtime, the browser. */
const NOT_APP =
  /node_modules|^node:|^internal\/|\/vendor\/|^<anonymous>$|^\[native code\]$|site-packages|dist-packages|^\/usr\/lib\//

/** Whether a file is the app's own code, when the SDK did not say. */
export function isAppFile(file: string): boolean {
  return Boolean(file) && !NOT_APP.test(file)
}

export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '<email>')
    .replace(/\bhttps?:\/\/\S+/g, '<url>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .slice(0, 500)
}

/** A file name without the content hash bundlers add, so a new build keeps the same issue. */
function stableFilename(name: string): string {
  return name
    .replace(/[.-][0-9a-zA-Z_-]{6,}(?=\.(m?js|css)$)/, '')
    .replace(/\b[0-9a-f]{16,}\b/g, '')
}

/**
 * The parts that make two events the same issue: the error's type and where it
 * happened (the app's own frames, or every frame when none is the app's), or
 * the message with numbers and ids taken out when there is no stack.
 */
export function defaultGrouping(exceptions: ErrorException[], message: string): string[] {
  const main = exceptions.at(-1)
  if (main) {
    const own = main.frames.filter((frame) => frame.in_app)
    const frames = (own.length > 0 ? own : main.frames).slice(-10)
    if (frames.length > 0) {
      return [
        main.type || 'Error',
        ...frames.map((f) => `${f.module || stableFilename(f.filename)}|${f.function}`),
      ]
    }
    return [main.type || 'Error', normalizeMessage(main.value)]
  }
  return ['message', normalizeMessage(message)]
}

export function fingerprintOf(parts: string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32)
}

/** `fingerprint` sent by the app wins; `{{ default }}` in it stands for the usual grouping. */
export function groupingOf(fingerprint: unknown, fallback: string[]): string[] {
  const custom = Array.isArray(fingerprint)
    ? fingerprint
        .map((part) =>
          typeof part === 'string' || typeof part === 'number' || typeof part === 'boolean'
            ? String(part).slice(0, 200)
            : '',
        )
        .filter(Boolean)
    : []
  if (custom.length === 0) return fallback
  return custom.flatMap((part) => (/^\{\{\s*default\s*\}\}$/.test(part) ? fallback : [part]))
}

/** "CartTotal in app/checkout/page.tsx": the app's innermost frame, or `fallback` without frames. */
export function culpritOf(exceptions: ErrorException[], fallback: string): string {
  const frames = exceptions.at(-1)?.frames ?? []
  const frame = [...frames].reverse().find((f) => f.in_app) ?? frames.at(-1)
  if (frame) {
    const where = frame.filename || frame.module || ''
    return (frame.function ? `${frame.function} in ${where}` : where).slice(0, 500)
  }
  return fallback.slice(0, 500)
}
