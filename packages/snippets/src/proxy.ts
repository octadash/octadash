/**
 * The product's own address for the browser script (optional): what to set
 * up so the script and its data travel on the product's domain. Ad blockers
 * block analytics domains by name; a product's own domain they leave alone.
 * The panel and the docs show the same code.
 */

export const PROXY_WAYS = ['subdomain', 'nextjs', 'vercel', 'nginx'] as const
export type ProxyWay = (typeof PROXY_WAYS)[number]

/** The path the proxy examples use on the app's own domain. Any short path works. */
export const PROXY_PATH = '/m'

/** What to set up for each way, and the address to save in Octadash after. */
export function proxySnippet(way: ProxyWay, ingestUrl: string, domain = 'example.com') {
  const ingest = ingestUrl.replace(/\/+$/, '')
  const { host, hostname } = new URL(ingest)
  switch (way) {
    case 'subdomain':
      return {
        file: 'DNS',
        code: `e.${domain}  CNAME  ${hostname}\n\n# Then add https://e.${domain} to the ingest's domains on your server\n# (Coolify: Ingest > Domains) so it gets a certificate.`,
        address: `https://e.${domain}`,
      }
    case 'nextjs':
      return {
        file: 'next.config.js',
        code: `module.exports = {\n  async rewrites() {\n    return [{ source: '${PROXY_PATH}/:path*', destination: '${ingest}/:path*' }]\n  },\n}`,
        address: `https://${domain}${PROXY_PATH}`,
      }
    case 'vercel':
      return {
        file: 'vercel.json',
        code: `{\n  "rewrites": [{ "source": "${PROXY_PATH}/:path*", "destination": "${ingest}/:path*" }]\n}`,
        address: `https://${domain}${PROXY_PATH}`,
      }
    case 'nginx':
      return {
        file: 'nginx.conf',
        code: `location ${PROXY_PATH}/ {\n  proxy_pass ${ingest}/;\n  proxy_set_header Host ${host};\n  proxy_ssl_server_name on;\n  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n}`,
        address: `https://${domain}${PROXY_PATH}`,
      }
  }
}
