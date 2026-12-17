import { fileURLToPath } from 'node:url'
import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const config: NextConfig = {
  // Self-contained server for the Docker image.
  output: 'standalone',
  // Trace files from the monorepo root so workspace packages end up in the image.
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  transpilePackages: [
    '@octadash/core',
    '@octadash/costs',
    '@octadash/snippets',
    '@octadash/db',
    '@octadash/auth',
    '@octadash/integrations',
    '@octadash/uptime',
    '@octadash/queue',
    '@octadash/storage',
  ],
  // pg is loaded at runtime from node_modules, never bundled.
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
  // The repository has its own AGENTS.md; next dev should not write one into apps/web.
  agentRules: false,
  // Every page: no frame on another site (no click can be tricked, on the
  // approval screen of AI apps or anywhere), no sniffing, no <base> or plugin
  // injection, HTTPS remembered for a year. Scripts are not restricted by the
  // policy: Next.js inlines its own, and a nonce for each would make every
  // page dynamic; the panel renders no HTML it did not write.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=()',
          },
        ],
      },
    ]
  },
}

export default withNextIntl(config)
