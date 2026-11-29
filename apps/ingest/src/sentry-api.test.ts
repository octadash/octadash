import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { bundleStateKey, type UploadJob } from '@octadash/db'
import { MemoryHeartbeats, MemorySalts, MemorySink } from '@octadash/queue'
import { MemoryFileStore } from '@octadash/storage'
import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { staticResolver } from './keys'

const ORG = '00000000-0000-4000-8000-00000000000a'
const TOKEN = `oct_${'a'.repeat(32)}`
const READ_ONLY = `oct_${'b'.repeat(32)}`
const NOW = Date.parse('2026-11-29T12:00:00Z')

function setup() {
  const sink = new MemorySink()
  const store = new MemoryFileStore()
  const app = createApp({
    sink,
    files: store,
    keys: staticResolver({}),
    heartbeats: { resolver: { resolve: async () => null }, store: new MemoryHeartbeats() },
    salts: new MemorySalts(),
    tokens: {
      resolve: async (token) =>
        token === TOKEN
          ? { orgId: ORG, canUpload: true }
          : token === READ_ONLY
            ? { orgId: ORG, canUpload: false }
            : null,
    },
    now: () => NOW,
  })
  const jobs = () =>
    sink.batches.filter((b) => b.kind === 'uploads').flatMap((b) => b.rows) as UploadJob[]
  return { app, sink, store, jobs }
}

const auth = (token = TOKEN) => ({ authorization: `Bearer ${token}` })
const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex')
const API = 'http://ingest/api/0/organizations/acme'

describe('sentry-cli upload API', () => {
  it('answers the chunk options with an Octadash token that writes errors', async () => {
    const { app } = setup()
    expect((await app.request(`${API}/chunk-upload/`)).status).toBe(401)
    expect((await app.request(`${API}/chunk-upload/`, { headers: auth('nope') })).status).toBe(401)
    const readOnly = await app.request(`${API}/chunk-upload/`, { headers: auth(READ_ONLY) })
    expect(readOnly.status).toBe(403)
    const res = await app.request(`${API}/chunk-upload/`, { headers: auth() })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      url: '/organizations/acme/chunk-upload/',
      chunkSize: 8 * 1024 * 1024,
      hashAlgorithm: 'sha1',
      compression: ['gzip'],
    })
  })

  it('takes chunks, then queues the bundle once every chunk is there', async () => {
    const { app, store, jobs } = setup()
    const chunk = new TextEncoder().encode('SYSB chunk body')
    const checksum = sha1(new TextEncoder().encode('the whole bundle'))
    const assemble = () =>
      app.request(`${API}/artifactbundle/assemble/`, {
        method: 'POST',
        headers: { ...auth(), 'content-type': 'application/json' },
        body: JSON.stringify({
          checksum,
          chunks: [sha1(chunk)],
          projects: ['shop'],
          version: 'shop@1.0.0',
        }),
      })

    expect(await (await assemble()).json()).toEqual({
      state: 'not_found',
      missingChunks: [sha1(chunk)],
    })

    const form = new FormData()
    form.append('file_gzip', new File([gzipSync(chunk)], sha1(chunk)))
    const upload = await app.request(`${API}/chunk-upload/`, {
      method: 'POST',
      headers: auth(),
      body: form,
    })
    expect(upload.status).toBe(200)

    expect(await (await assemble()).json()).toEqual({ state: 'created', missingChunks: [] })
    expect(jobs()).toEqual([
      {
        type: 'artifact_bundle',
        orgId: ORG,
        checksum,
        chunks: [`sourcemaps/chunks/2026-11-29/${ORG}/${sha1(chunk)}`],
        projects: ['shop'],
        release: 'shop@1.0.0',
        dist: null,
        at: NOW,
      },
    ])
    // Asked again while the worker unpacks it: not queued twice.
    expect(await (await assemble()).json()).toEqual({ state: 'assembling', missingChunks: [] })
    expect(jobs()).toHaveLength(1)

    await store.put(
      bundleStateKey(ORG, checksum),
      new TextEncoder().encode(JSON.stringify({ state: 'ok', at: NOW })),
      'application/json',
    )
    expect(await (await assemble()).json()).toEqual({ state: 'ok', missingChunks: [] })
  })

  it('refuses a chunk that does not match its name', async () => {
    const { app } = setup()
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('body')], 'a'.repeat(40)))
    const res = await app.request(`${API}/chunk-upload/`, {
      method: 'POST',
      headers: auth(),
      body: form,
    })
    expect(res.status).toBe(400)
  })

  it('answers releases and deploys and keeps them, commit e-mails masked', async () => {
    const { app, jobs } = setup()
    const created = await app.request(`${API}/releases/`, {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ version: 'shop@1.0.0', projects: ['shop'] }),
    })
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({ version: 'shop@1.0.0', newGroups: 0 })
    await app.request(`${API}/releases/shop%401.0.0/`, {
      method: 'PUT',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        commits: [{ id: 'abc', author_email: 'dev@example.com', message: 'fix cart' }],
      }),
    })
    const deploy = await app.request(`${API}/releases/shop%401.0.0/deploys/`, {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ environment: 'production' }),
    })
    expect(deploy.status).toBe(201)
    const kept = jobs()
    expect(kept.map((j) => j.type === 'release' && j.kind)).toEqual([
      'sentry.release',
      'sentry.release',
      'sentry.deploy',
    ])
    const commits = kept[1]?.type === 'release' ? JSON.stringify(kept[1].body) : ''
    expect(commits).toContain('shop@1.0.0')
    expect(commits).not.toContain('dev@example.com')
    expect(
      (
        await app.request(`${API}/releases/shop%401.0.0/previous-with-commits/`, {
          headers: auth(),
        })
      ).status,
    ).toBe(200)
  })
})
