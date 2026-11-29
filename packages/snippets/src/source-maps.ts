/**
 * Source maps: the build uploads them with the Sentry tools people already
 * use (sentry-cli, the Next.js, Vite and webpack plugins, React Native), by
 * pointing their URL at the Octadash ingest and using an Octadash API token.
 * Octadash reads the organization from the token, so SENTRY_ORG is only there
 * because the tools ask for it; SENTRY_PROJECT names the product.
 */

export const SOURCE_MAP_TOOLS = ['cli', 'nextjs', 'vite', 'webpack', 'react-native'] as const
export type SourceMapTool = (typeof SOURCE_MAP_TOOLS)[number]

export interface SourceMapSnippetOptions {
  /** The ingest's public address: SENTRY_URL. */
  ingestUrl: string
  /** The product's slug: SENTRY_PROJECT. */
  project: string
  /** The token, when it was just made; else a placeholder. */
  token?: string
  /** What stands for the token until there is one. `oct_...` by default. */
  tokenPlaceholder?: string
}

/** What sentry-cli and the plugins read, as lines of a .env file or CI variables. */
export function sourceMapEnv(o: SourceMapSnippetOptions): string {
  return [
    `SENTRY_URL=${o.ingestUrl.replace(/\/+$/, '')}`,
    'SENTRY_ORG=octadash',
    `SENTRY_PROJECT=${o.project}`,
    `SENTRY_AUTH_TOKEN=${o.token ?? o.tokenPlaceholder ?? 'oct_...'}`,
  ].join('\n')
}

export interface SourceMapSnippet {
  install: string | null
  file: string
  code: string
}

/** The build step for one tool. Each reads the variables of sourceMapEnv. */
export function sourceMapSnippet(
  tool: SourceMapTool,
  o: SourceMapSnippetOptions,
): SourceMapSnippet {
  const url = o.ingestUrl.replace(/\/+$/, '')
  switch (tool) {
    case 'cli':
      return {
        install: 'npm install --save-dev @sentry/cli',
        file: 'package.json, after the build',
        code: `"scripts": {\n  "postbuild": "sentry-cli sourcemaps inject ./dist && sentry-cli sourcemaps upload ./dist"\n}`,
      }
    case 'nextjs':
      return {
        install: 'npm install @sentry/nextjs',
        file: 'next.config.ts',
        code: `import { withSentryConfig } from '@sentry/nextjs'\n\nexport default withSentryConfig(nextConfig, {\n  sentryUrl: process.env.SENTRY_URL,\n  org: process.env.SENTRY_ORG,\n  project: process.env.SENTRY_PROJECT,\n  authToken: process.env.SENTRY_AUTH_TOKEN,\n  telemetry: false,\n})`,
      }
    case 'vite':
      return {
        install: 'npm install --save-dev @sentry/vite-plugin',
        file: 'vite.config.ts',
        code: `import { sentryVitePlugin } from '@sentry/vite-plugin'\n\nexport default defineConfig({\n  build: { sourcemap: 'hidden' },\n  plugins: [\n    sentryVitePlugin({\n      url: process.env.SENTRY_URL,\n      org: process.env.SENTRY_ORG,\n      project: process.env.SENTRY_PROJECT,\n      authToken: process.env.SENTRY_AUTH_TOKEN,\n      telemetry: false,\n    }),\n  ],\n})`,
      }
    case 'webpack':
      return {
        install: 'npm install --save-dev @sentry/webpack-plugin',
        file: 'webpack.config.js',
        code: `const { sentryWebpackPlugin } = require('@sentry/webpack-plugin')\n\nmodule.exports = {\n  devtool: 'hidden-source-map',\n  plugins: [\n    sentryWebpackPlugin({\n      url: process.env.SENTRY_URL,\n      org: process.env.SENTRY_ORG,\n      project: process.env.SENTRY_PROJECT,\n      authToken: process.env.SENTRY_AUTH_TOKEN,\n      telemetry: false,\n    }),\n  ],\n}`,
      }
    case 'react-native':
      // The React Native SDK's build steps (Xcode, Gradle, Expo) read this file, Hermes included.
      return {
        install: 'npm install @sentry/react-native',
        file: 'ios/sentry.properties · android/sentry.properties',
        code: `defaults.url=${url}\ndefaults.org=octadash\ndefaults.project=${o.project}\nauth.token=${o.token ?? 'oct_...'}`,
      }
  }
}
