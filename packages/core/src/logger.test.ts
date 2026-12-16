import { Writable } from 'node:stream'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { loggerOptions } from './logger'

describe('logger', () => {
  it('never writes a secret', () => {
    const lines: string[] = []
    const out = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk))
        done()
      },
    })
    const log = pino(loggerOptions('test', 'info'), out)
    log.warn(
      {
        cfg: { botToken: '123:abc', chatId: '42' },
        apiKey: 'sk_live_x',
        err: { headers: { authorization: 'Bearer y' } },
      },
      'channel failed',
    )
    const line = lines.join('')
    expect(line).not.toContain('123:abc')
    expect(line).not.toContain('sk_live_x')
    expect(line).not.toContain('Bearer y')
    expect(line).toContain('"chatId":"42"')
  })
})
