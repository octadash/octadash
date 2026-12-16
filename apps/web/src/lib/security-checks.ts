/**
 * The security checks this version runs and has words for (title, meaning,
 * how to fix) under `security.checks`. A finding of a check left out here
 * (an older or newer worker) shows its raw name.
 */
export const SECURITY_CHECKS = new Set([
  'hsts',
  'csp',
  'frame',
  'nosniff',
  'referrer',
  'cookie_secure',
  'cookie_httponly',
  'cookie_samesite',
  'spf',
  'dmarc',
  'domain_expiry',
  'tls_old',
  'tls_cipher',
  'tls_key',
  'tls_self_signed',
  'tls_chain',
  'tls_revoked',
  'orphan_subdomain',
  'subdomain_new',
  'exposed_env',
  'exposed_git',
  'exposed_sql',
  'exposed_status',
  'source_map',
  'open_port',
  'vulnerable_dependency',
])
