import { createHash } from 'node:crypto'
import { createLogger } from '@octadash/core'
import {
  type ArtifactFileInput,
  artifactUrls,
  bundleStateKey,
  chunkKey,
  type QueuedError,
  type SourceMapHit,
  type UploadJob,
} from '@octadash/db'
import { MemoryFileStore } from '@octadash/storage'
import { describe, expect, it } from 'vitest'
import { ARTIFACT_BUNDLE, BUNDLE_DEBUG_ID } from './fixtures/artifact-bundle'
import { createSymbolicator, readBundle, runUpload, sentryDeploy, sweepChunks } from './source-maps'

const ORG = '00000000-0000-4000-8000-00000000000a'
const PROJECT = '00000000-0000-4000-8000-0000000000b1'
const log = createLogger('test', 'silent')
const bundle = new Uint8Array(Buffer.from(ARTIFACT_BUNDLE, 'base64'))
const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex')

async function uploaded(bytes = bundle) {
  const store = new MemoryFileStore()
  const half = Math.floor(bytes.length / 2)
  const chunks = [bytes.subarray(0, half), bytes.subarray(half)]
  const keys = chunks.map((c) => chunkKey('2026-11-29', ORG, sha1(c)))
  for (const [i, c] of chunks.entries()) await store.put(keys[i] ?? '', c, 'x')
  const saved: { files: ArtifactFileInput[]; projectIds: string[]; release: string | null }[] = []
  const job: UploadJob = {
    type: 'artifact_bundle',
    orgId: ORG,
    checksum: sha1(bytes),
    chunks: keys,
    projects: ['shop'],
    release: 'shop@1.0.0',
    dist: null,
    at: 0,
  }
  const deps = {
    store,
    projectIdsBySlug: async (_org: string, slugs: string[]) =>
      slugs.includes('shop') ? [PROJECT] : [],
    saveBundle: async (input: (typeof saved)[number]) => {
      saved.push(input)
      return 'bundle-1'
    },
    keepRelease: async () => {},
    log,
  }
  await runUpload(job, deps)
  return { store, saved, job, keys }
}

const state = async (store: MemoryFileStore, checksum: string) =>
  JSON.parse(
    new TextDecoder().decode((await store.get(bundleStateKey(ORG, checksum))) ?? new Uint8Array()),
  ) as {
    state: string
    detail?: string
  }

describe('readBundle', () => {
  it('reads what sentry-cli sends: the SYSB header, the zip and its manifest', () => {
    const files = readBundle(bundle)
    expect(files.map(({ body: _, ...f }) => f)).toEqual([
      {
        path: 'files/_/_/static/app.min.js',
        type: 'minified_source',
        url: '~/static/app.min.js',
        debugId: BUNDLE_DEBUG_ID,
        sourcemap: 'app.min.js.map',
      },
      {
        path: 'files/_/_/static/app.min.js.map',
        type: 'source_map',
        url: '~/static/app.min.js.map',
        debugId: BUNDLE_DEBUG_ID,
        sourcemap: '',
      },
    ])
  })

  it('refuses what is not a bundle', () => {
    expect(() => readBundle(new TextEncoder().encode('PK not a bundle'))).toThrow(
      'Not an artifact bundle.',
    )
  })
})

describe('runUpload', () => {
  it('puts the chunks together, unpacks the files and marks the bundle ok', async () => {
    const { store, saved, job, keys } = await uploaded()
    expect(saved).toHaveLength(1)
    expect(saved[0]?.projectIds).toEqual([PROJECT])
    expect(saved[0]?.release).toBe('shop@1.0.0')
    const map = saved[0]?.files.find((f) => f.type === 'source_map')
    expect(map && (await store.get(map.storageKey))?.length).toBe(map?.bytes)
    expect((await state(store, job.checksum)).state).toBe('ok')
    // The chunks are gone once unpacked.
    for (const key of keys) expect(await store.get(key)).toBeNull()
  })

  it('marks a bundle whose chunks do not add up to its checksum as an error', async () => {
    const broken = new Uint8Array(bundle)
    broken[broken.length - 1] = (broken[broken.length - 1] ?? 0) ^ 0xff
    const store = new MemoryFileStore()
    await store.put(chunkKey('2026-11-29', ORG, sha1(broken)), broken, 'x')
    const checksum = sha1(bundle)
    await runUpload(
      {
        type: 'artifact_bundle',
        orgId: ORG,
        checksum,
        chunks: [chunkKey('2026-11-29', ORG, sha1(broken))],
        projects: [],
        release: null,
        dist: null,
        at: 0,
      },
      {
        store,
        projectIdsBySlug: async () => [],
        saveBundle: async () => 'x',
        keepRelease: async () => {},
        log,
      },
    )
    expect(await state(store, checksum)).toEqual({
      state: 'error',
      at: expect.any(Number),
      detail: 'The bundle does not match its checksum.',
    })
  })
})

describe('createSymbolicator', () => {
  async function setup() {
    const { store, saved } = await uploaded()
    const files = saved[0]?.files ?? []
    const touched: string[] = []
    const symbolicate = createSymbolicator({
      store,
      orgsWithBundles: async (ids) => new Set(ids.filter((id) => id === ORG)),
      // The same rules as findSourceMap, over the listing in memory.
      findSourceMap: async (_org, _project, frame): Promise<SourceMapHit | null> => {
        const byId = files.find((f) => f.type === 'source_map' && f.debugId === frame.debugId)
        if (byId) return { bundleId: 'bundle-1', storageKey: byId.storageKey, url: byId.url }
        if (frame.release !== 'shop@1.0.0') return null
        const urls = artifactUrls(frame.absPath)
        const built = files.find((f) => urls.includes(f.url) && f.type !== 'source_map')
        const map = built && files.find((f) => f.url === `${built.url}.map`)
        return map ? { bundleId: 'bundle-1', storageKey: map.storageKey, url: map.url } : null
      },
      touch: async (ids) => {
        touched.push(...ids)
      },
      log,
    })
    return { symbolicate, touched }
  }

  const frame = (fn: string, colno: number, debugId?: string) => ({
    filename: '/static/app.min.js',
    function: fn,
    lineno: 3,
    colno,
    in_app: true,
    abs_path: 'https://shop.example/static/app.min.js',
    ...(debugId ? { debug_id: debugId } : {}),
  })
  const row = (debugId?: string, release = 'shop@1.0.0') =>
    ({
      org_id: ORG,
      project_id: PROJECT,
      release,
      fingerprint: 'minified',
      culprit: 'b in /static/app.min.js',
      exception: JSON.stringify([
        {
          type: 'Error',
          value: 'Negative price in cart',
          frames: [
            frame('Object.<anonymous>', 624, debugId),
            frame('n', 597, debugId),
            frame('b', 521, debugId),
          ],
        },
      ]),
      grouping: { fingerprint: ['{{ default }}'], message: '', culprit: '', dist: '' },
    }) as unknown as QueuedError

  it('turns built frames into the source, by debug id or by release, and groups them the same', async () => {
    const { symbolicate, touched } = await setup()
    const [byId, byRelease] = await symbolicate([row(BUNDLE_DEBUG_ID), row()])
    for (const out of [byId, byRelease]) {
      expect(out?.culprit).toBe('computeTotal in src/app.ts')
      expect('grouping' in (out ?? {})).toBe(false)
      const top = JSON.parse(out?.exception ?? '[]')[0].frames.at(-1)
      expect(top).toMatchObject({
        filename: 'src/app.ts',
        function: 'computeTotal',
        lineno: 5,
        colno: 13,
        minified: { filename: '/static/app.min.js', function: 'b', lineno: 3, colno: 521 },
        context_line: "      throw new Error('Negative price in cart')",
      })
      expect(top.pre_context).toHaveLength(4)
    }
    // A new build of the same bug is the same issue: the grouping uses the source, not the build.
    expect(byId?.fingerprint).toBe(byRelease?.fingerprint)
    expect(byId?.fingerprint).not.toBe('minified')
    expect(touched).toContain('bundle-1')
  })

  it('leaves frames with no map as they came', async () => {
    const { symbolicate } = await setup()
    const [out] = await symbolicate([row(undefined, 'shop@2.0.0')])
    expect(out?.fingerprint).toBe('minified')
    expect(JSON.parse(out?.exception ?? '[]')[0].frames.at(-1).filename).toBe('/static/app.min.js')
    expect('grouping' in (out ?? {})).toBe(false)
  })
})

describe('sweepChunks', () => {
  it('removes chunk days older than two days', async () => {
    const store = new MemoryFileStore()
    await store.put(chunkKey('2026-11-20', ORG, 'a'.repeat(40)), new Uint8Array(1), 'x')
    await store.put(chunkKey('2026-11-28', ORG, 'b'.repeat(40)), new Uint8Array(1), 'x')
    await sweepChunks(store, Date.parse('2026-11-29T12:00:00Z'), log)
    expect([...store.files.keys()]).toEqual([chunkKey('2026-11-28', ORG, 'b'.repeat(40))])
  })
})

describe('sentryDeploy', () => {
  const job = (body: unknown, kind = 'sentry.deploy') => ({
    type: 'release' as const,
    orgId: ORG,
    kind,
    projects: ['shop'],
    body,
    bytes: 10,
    masked: 0,
    at: Date.parse('2026-12-16T10:00:00Z'),
  })

  it('turns `sentry-cli deploys new` into a finished deploy of the product', () => {
    const deploy = sentryDeploy(
      job({
        version: 'shop@2.3.0',
        environment: 'production',
        name: 'Friday release',
        dateStarted: '2026-12-16T09:58:00Z',
        dateFinished: '2026-12-16T09:59:30Z',
        url: 'https://ci.example.com/run/1',
      }),
      PROJECT,
    )
    expect(deploy).toMatchObject({
      orgId: ORG,
      projectId: PROJECT,
      source: 'sentry',
      status: 'finished',
      environment: 'production',
      version: 'shop@2.3.0',
      message: 'Friday release',
      url: 'https://ci.example.com/run/1',
    })
    expect(deploy?.finishedAt?.toISOString()).toBe('2026-12-16T09:59:30.000Z')
    expect(deploy?.startedAt.toISOString()).toBe('2026-12-16T09:58:00.000Z')
  })

  it('takes production and the arrival time when sentry-cli says neither', () => {
    const deploy = sentryDeploy(job({ version: '1.0.0', url: 'javascript:alert(1)' }), PROJECT)
    expect(deploy?.environment).toBe('production')
    expect(deploy?.finishedAt?.toISOString()).toBe('2026-12-16T10:00:00.000Z')
    expect(deploy?.url).toBeNull()
  })

  it('ignores the other release calls', () => {
    expect(sentryDeploy(job({ version: '1.0.0' }, 'sentry.release'), PROJECT)).toBeNull()
  })
})
