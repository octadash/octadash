import { createSocket } from 'node:dgram'
import { createServer, type Server } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPort, wirePayload } from './port'
import { describeTarget, parsePortTarget, portTarget, sipOptions } from './target'

describe('port targets', () => {
  it('builds and reads tcp:// and udp:// addresses', () => {
    expect(portTarget('udp', ' Voice.Example.com ', 5080)).toBe('udp://voice.example.com:5080')
    expect(portTarget('tcp', '2001:db8::1', 7881)).toBe('tcp://[2001:db8::1]:7881')
    expect(portTarget('tcp', 'bad host', 80)).toBeNull()
    expect(portTarget('tcp', 'example.com', 70_000)).toBeNull()
    expect(parsePortTarget('tcp://[2001:db8::1]:7881')).toEqual({
      protocol: 'tcp',
      host: '2001:db8::1',
      port: 7881,
    })
    expect(parsePortTarget('https://example.com')).toBeNull()
    expect(describeTarget('udp://voice.example.com:5080')).toBe('voice.example.com:5080 (UDP)')
    expect(describeTarget('https://example.com')).toBe('https://example.com')
  })

  it('writes a SIP OPTIONS with CRLF line ends and a blank line at the end', () => {
    const wire = wirePayload(sipOptions('voice.example.com', 5080)).toString()
    expect(wire.startsWith('OPTIONS sip:voice.example.com:5080 SIP/2.0\r\n')).toBe(true)
    expect(wire.endsWith('Content-Length: 0\r\n\r\n')).toBe(true)
    expect(wire.replace(/\r\n/g, '')).not.toContain('\n')
  })
})

describe('checkPort', () => {
  let tcp: Server
  let tcpPort = 0
  const udp = createSocket('udp4')
  let udpPort = 0

  beforeAll(async () => {
    tcp = createServer((socket) => {
      socket.on('error', () => {})
      socket.write('220 mail.example ESMTP\r\n')
      socket.on('data', (data) => {
        if (data.toString() === 'PING\r\n') socket.write('+PONG\r\n')
      })
    })
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve))
    tcpPort = (tcp.address() as { port: number }).port
    udp.on('message', (message, from) => {
      if (message.toString().startsWith('OPTIONS '))
        udp.send('SIP/2.0 200 OK\r\n\r\n', from.port, from.address)
    })
    await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
    udpPort = udp.address().port
  })

  afterAll(() => {
    tcp.close()
    udp.close()
  })

  const local = { allowPrivate: true, timeoutMs: 1500 }

  it('is up when a TCP port accepts, and reads the reply for a keyword', async () => {
    expect(await checkPort(`tcp://127.0.0.1:${tcpPort}`, local)).toMatchObject({
      up: true,
      error: null,
      ip: '127.0.0.1',
    })
    expect(
      await checkPort(`tcp://127.0.0.1:${tcpPort}`, { ...local, keyword: '220 ' }),
    ).toMatchObject({ up: true })
    expect(
      await checkPort(`tcp://127.0.0.1:${tcpPort}`, {
        ...local,
        payload: 'PING\n',
        keyword: '+PONG',
      }),
    ).toMatchObject({ up: true })
    const wrong = await checkPort(`tcp://127.0.0.1:${tcpPort}`, { ...local, keyword: 'IMAP4' })
    expect(wrong).toMatchObject({ up: false, error: 'keyword missing' })
    expect(wrong.answer?.body).toContain('220 mail.example')
  })

  it('says refused when nothing listens on a TCP port', async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as { port: number }).port
    await new Promise((resolve) => closed.close(resolve))
    expect(await checkPort(`tcp://127.0.0.1:${port}`, local)).toMatchObject({
      up: false,
      error: 'ECONNREFUSED',
    })
  })

  it('is up when a UDP service answers the payload', async () => {
    const result = await checkPort(`udp://127.0.0.1:${udpPort}`, {
      ...local,
      payload: sipOptions('127.0.0.1', udpPort),
      keyword: 'SIP/2.0',
    })
    expect(result).toMatchObject({ up: true, error: null })
    expect(
      await checkPort(`udp://127.0.0.1:${udpPort}`, { ...local, payload: 'hello' }),
    ).toMatchObject({ up: false, error: 'no reply' })
  })

  it('refuses private addresses unless allowed, and bad addresses', async () => {
    expect((await checkPort(`tcp://127.0.0.1:${tcpPort}`)).error).toMatch(/private address/)
    expect(await checkPort('tcp://example.com')).toMatchObject({ error: 'invalid address' })
  })
})
