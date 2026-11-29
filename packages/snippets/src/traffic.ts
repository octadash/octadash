import { REACT_NATIVE_SCREENS, reactNativeClient } from './react-native'

/**
 * Set up Traffic, as closed in the Traffic canvas (frame 3): where the script
 * goes on each platform, and what each option adds to it. An app has no
 * script: @octadash/react-native sends each screen as a view.
 */

export const TRAFFIC_PLATFORMS = [
  'html',
  'nextjs',
  'react',
  'wordpress',
  'gtm',
  'react-native',
  'other',
] as const
export type TrafficPlatform = (typeof TRAFFIC_PLATFORMS)[number]

export function isTrafficPlatform(value: string): value is TrafficPlatform {
  return (TRAFFIC_PLATFORMS as readonly string[]).includes(value)
}

export interface SnippetOptions {
  /** The ingest's public address, without a trailing slash. */
  ingestUrl: string
  /** The product's own address for the browser script, when it has one. */
  browserUrl?: string | null
  publicKey: string
  /** The browser keeps a random id: returning visitors count once. */
  persistent: boolean
  /** Count visits from localhost, for testing. */
  local: boolean
}

/**
 * The source's own neutral path for the browser script: six characters, a
 * letter first, from the key (`k3x9qa`). The ingest serves the script at
 * `/<prefix>/l.js` and takes its events and errors beside it. Ad blockers
 * match known paths (`/script.js`, `/events`, `/track`); a path that differs
 * per source gives them no rule to write.
 */
export function browserPrefix(publicKey: string) {
  // FNV-1a, 32 bits: the same answer in the browser, Node and the docs build.
  let hash = 0x811c9dc5
  for (let i = 0; i < publicKey.length; i++) {
    hash ^= publicKey.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  const rest = (hash >>> 5).toString(36).padStart(5, '0').slice(-5)
  return `${letters[hash % 26]}${rest}`
}

/** Where the browser script loads from: the ingest, or the product's own address. */
export function scriptSrc(ingestUrl: string, publicKey: string) {
  return `${ingestUrl.replace(/\/+$/, '')}/${browserPrefix(publicKey)}/l.js`
}

/** The script tag with the options on. */
export function scriptTag(o: SnippetOptions, close = '></script>') {
  const attrs = [
    `src="${scriptSrc(o.browserUrl || o.ingestUrl, o.publicKey)}"`,
    `data-key="${o.publicKey}"`,
    ...(o.persistent ? ['data-visitor="persistent"'] : []),
    ...(o.local ? ['data-local'] : []),
  ]
  return `<script defer ${attrs.join(' ')}${close}`
}

/** Where the code goes and the code, for one platform. */
export function trafficSnippet(platform: TrafficPlatform, o: SnippetOptions) {
  switch (platform) {
    case 'nextjs':
      return {
        file: 'app/layout.tsx',
        code: `import Script from 'next/script'\n\n// Inside <body> of the root layout:\n${scriptTag(o, ' />').replace('<script defer', '<Script defer')}`,
      }
    case 'react':
      return { file: 'index.html', code: scriptTag(o) }
    case 'wordpress':
      return {
        file: 'functions.php',
        code: `add_action('wp_head', function () {\n  echo '${scriptTag(o)}';\n});`,
      }
    case 'gtm':
      return { file: 'Google Tag Manager · Custom HTML · All Pages', code: scriptTag(o) }
    case 'react-native':
      return {
        file: 'octadash.ts · app/_layout.tsx',
        code: `${reactNativeClient(o.ingestUrl, o.publicKey)}\n\n${REACT_NATIVE_SCREENS}`,
      }
    default:
      return { file: '<head>', code: scriptTag(o) }
  }
}
