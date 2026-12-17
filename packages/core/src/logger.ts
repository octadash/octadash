import { type Logger, type LoggerOptions, pino } from 'pino'

export type { Logger }

/** Field names whose value is a secret: never written to a log line. */
export const SECRET_FIELDS = [
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apiKey',
  'api_key',
  'botToken',
  'clientSecret',
  'client_secret',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'privateKey',
  'private_key',
  'webhookSecret',
]

/**
 * JSON logger writing to stdout. Transports are not used on purpose: they spawn
 * worker threads and break single-file bundles. Pretty printing is done outside
 * the process (`pnpm dev | pino-pretty`).
 */
export function createLogger(service: string, level: string = process.env.LOG_LEVEL ?? 'info') {
  return pino(loggerOptions(service, level))
}

export function loggerOptions(service: string, level: string): LoggerOptions {
  return {
    level,
    base: { service },
    // Secret names at the top or one level down (`{ cfg: { botToken } }`),
    // and the headers an HTTP error may carry.
    redact: {
      paths: SECRET_FIELDS.flatMap((name) => [name, `*.${name}`]).concat(
        'headers.cookie',
        '*.headers.cookie',
        'headers.authorization',
        '*.headers.authorization',
        '*.*.headers.authorization',
      ),
      censor: '[redacted]',
    },
  }
}
