import { describe, expect, it } from 'vitest'
import {
  DATABASE_PORTS,
  EXPOSED_PATHS,
  type ExactAnswer,
  exposedFileFindings,
  ownScripts,
  portFindings,
  sourceMapFindings,
} from './active-checks'

const notFound: ExactAnswer = { status: 404, contentType: 'text/html', body: '' }
const page = (body: string, contentType = 'text/plain'): ExactAnswer => ({
  status: 200,
  contentType,
  body,
})

function server(files: Record<string, ExactAnswer>) {
  const asked: string[] = []
  return {
    asked,
    fetch: async (url: string) => {
      asked.push(url)
      return files[url] ?? notFound
    },
  }
}

const ORIGIN = 'https://app.example.com'

describe('exposedFileFindings', () => {
  it('finds nothing on a server that hides its files, and judges every check', async () => {
    const s = server({})
    const run = await exposedFileFindings(ORIGIN, s.fetch, 'm1')
    expect(run.found).toEqual([])
    expect(run.ran.map((r) => r.check).sort()).toEqual([
      'exposed_env',
      'exposed_git',
      'exposed_sql',
      'exposed_status',
    ])
    expect(s.asked).toEqual(EXPOSED_PATHS.map((p) => `${ORIGIN}${p}`))
  })

  it('finds a public .env, .git and SQL dump', async () => {
    const s = server({
      [`${ORIGIN}/.env`]: page('DATABASE_URL=postgres://u:p@db/app\nSECRET=x\n'),
      [`${ORIGIN}/.git/config`]: page('[core]\n\trepositoryformatversion = 0\n'),
      [`${ORIGIN}/backup.sql`]: page('-- PostgreSQL database dump\nCREATE TABLE users (id int);'),
      [`${ORIGIN}/server-status`]: page('<h1>Apache Server Status for app</h1>', 'text/html'),
    })
    const run = await exposedFileFindings(ORIGIN, s.fetch, 'm1')
    expect(run.found.map((f) => [f.check, f.severity])).toEqual([
      ['exposed_env', 'critical'],
      ['exposed_git', 'critical'],
      ['exposed_sql', 'critical'],
      ['exposed_status', 'high'],
    ])
    expect(run.found[2]?.detail).toEqual({ urls: [`${ORIGIN}/backup.sql`] })
  })

  it('does not take a page that answers every path for a file', async () => {
    const spa = page('<!doctype html><div id="root"></div>', 'text/html')
    const run = await exposedFileFindings(ORIGIN, async () => spa, null)
    expect(run.found).toEqual([])
    expect(run.ran).toHaveLength(4)
  })

  it('judges nothing when the server answered nothing', async () => {
    const run = await exposedFileFindings(
      ORIGIN,
      async () => {
        throw new Error('timeout')
      },
      null,
    )
    expect(run).toEqual({ ran: [], found: [] })
  })
})

describe('ownScripts and sourceMapFindings', () => {
  const html =
    '<script src="/assets/app.js"></script><script src="https://cdn.other.com/x.js"></script>' +
    '<script type="module" src="chunk.mjs#v"></script>'

  it('keeps only the page’s own scripts', () => {
    expect(ownScripts(`${ORIGIN}/shop/`, html)).toEqual([
      `${ORIGIN}/assets/app.js`,
      `${ORIGIN}/shop/chunk.mjs`,
    ])
  })

  it('finds a public source map', async () => {
    const s = server({
      [`${ORIGIN}/assets/app.js.map`]: page('{"version":3,"sources":[],"mappings":"AAAA"}'),
    })
    const run = await sourceMapFindings(`${ORIGIN}/`, s.fetch, async () => html, 'm1')
    expect(run.found).toEqual([
      {
        check: 'source_map',
        asset: ORIGIN,
        severity: 'low',
        monitorId: 'm1',
        detail: { urls: [`${ORIGIN}/assets/app.js.map`] },
      },
    ])
  })

  it('judges nothing when the page could not be read', async () => {
    const run = await sourceMapFindings(`${ORIGIN}/`, server({}).fetch, async () => null, null)
    expect(run.ran).toEqual([])
  })
})

describe('portFindings', () => {
  it('finds an open database port and judges the closed ones', async () => {
    const run = await portFindings(
      'app.example.com',
      '203.0.113.7',
      async (_, p) => p === 5432,
      'm1',
    )
    expect(run.found).toEqual([
      {
        check: 'open_port',
        asset: 'app.example.com:5432',
        severity: 'critical',
        monitorId: 'm1',
        detail: { port: 5432, service: 'PostgreSQL', ip: '203.0.113.7' },
      },
    ])
    expect(run.ran).toHaveLength(Object.keys(DATABASE_PORTS).length)
  })

  it('does not judge a port whose probe failed', async () => {
    const run = await portFindings('h', '203.0.113.7', async () => null, null)
    expect(run.ran).toEqual([])
  })
})
