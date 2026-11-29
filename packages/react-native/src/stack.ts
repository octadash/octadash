/**
 * Stack traces of a React Native app, as Sentry and Octadash read them.
 *
 * Hermes (the default engine) writes V8-like lines, with "address at" before a
 * release bundle; JavaScriptCore writes "fn@file:line:col". A release bundle is
 * named "app:///index.android.bundle" or "app:///main.jsbundle", the address
 * sentry-cli and the Expo and Sentry plugins upload its source map under.
 */

export interface Frame {
  function: string
  filename: string
  abs_path: string
  lineno: number
  colno: number
  in_app: boolean
}

const V8 = /^\s*at (?:(.+?) \()?(?:address at )?(.+?):(\d+):(\d+)\)?\s*$/
const JSC = /^\s*(?:(.*?)@)?(.+?):(\d+):(\d+)\s*$/

/** A bundle file on the device becomes "app:///<name>"; a dev server address stays as it is. */
export function bundlePath(path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('app:///')) return path
  const name = path.split(/[\\/]/).pop() ?? path
  if (/\.(jsbundle|bundle|hbc)$/.test(name)) return `app:///${name}`
  return path
}

function frameOf(fn: string | undefined, path: string, line: string, col: string): Frame | null {
  if (!path || path === 'native' || path === '[native code]') return null
  const abs = bundlePath(path.replace(/^file:\/\//, ''))
  const name =
    abs
      .replace(/[?#].*$/, '')
      .split('/')
      .pop() ?? abs
  return {
    function: fn?.trim() || '?',
    filename: name,
    abs_path: abs,
    lineno: Number(line),
    colno: Number(col),
    in_app: !abs.includes('node_modules'),
  }
}

/** Frames oldest first, at most 100. Lines it cannot read ("at apply (native)") are left out. */
export function parseStack(stack: string | undefined): Frame[] {
  const frames: Frame[] = []
  for (const line of String(stack ?? '').split('\n')) {
    const v8 = V8.exec(line)
    const m = v8 ?? (/^\s*at /.test(line) ? null : JSC.exec(line))
    if (!m) continue
    const frame = frameOf(m[1], m[2] ?? '', m[3] ?? '0', m[4] ?? '0')
    if (frame) frames.unshift(frame)
  }
  return frames.slice(-100)
}

/**
 * The debug id of each bundle, from `globalThis._sentryDebugIds`: the Expo and
 * Sentry Metro plugins write it into the bundle, a stack of the file as key
 * and the id its source map was uploaded with as value. With it, a frame finds
 * its map even when release and dist were not sent.
 */
export function debugIdsOf(table: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!table || typeof table !== 'object') return out
  for (const [stack, id] of Object.entries(table as Record<string, unknown>)) {
    if (typeof id !== 'string') continue
    for (const frame of parseStack(stack)) {
      if (!out.has(frame.abs_path)) out.set(frame.abs_path, id.toLowerCase())
    }
  }
  return out
}
