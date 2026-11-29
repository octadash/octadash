import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import {
  deleteArtifactBundle,
  findSourceMap,
  listArtifactBundles,
  orgsWithBundles,
  projectIdsBySlug,
  purgeArtifactBundle,
  saveArtifactBundle,
  staleArtifactBundles,
  touchArtifactBundles,
} from './source-maps'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005d1'
const DEBUG_ID = '61058f89-3bc6-50ff-a1a9-4c3b6623894c'

const files = (prefix: string) => [
  {
    path: 'files/_/_/static/app.min.js',
    type: 'minified_source',
    url: '~/static/app.min.js',
    debugId: DEBUG_ID,
    sourcemap: 'app.min.js.map',
    storageKey: `${prefix}0`,
    bytes: 100,
  },
  {
    path: 'files/_/_/static/app.min.js.map',
    type: 'source_map',
    url: '~/static/app.min.js.map',
    debugId: DEBUG_ID,
    sourcemap: '',
    storageKey: `${prefix}1`,
    bytes: 200,
  },
]

describe.skipIf(!url)('source maps (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  let blog = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('artifact_bundle').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Map Shop' })).id
    blog = (await createProject(db, org, { name: 'Map Blog' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('artifact_bundle').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('finds a map by debug id, or by release and address, for the products it serves', async () => {
    const slug = (
      await db.selectFrom('project').select('slug').where('id', '=', shop).executeTakeFirstOrThrow()
    ).slug
    expect(await projectIdsBySlug(db, org, [slug, 'unknown'])).toEqual([shop])
    const id = await saveArtifactBundle(db, {
      orgId: org,
      checksum: 'a'.repeat(40),
      projectIds: [shop],
      release: 'shop@1.0.0',
      dist: null,
      files: files('k/'),
    })
    // Saved again (sentry-cli retried): the same row, its files replaced.
    expect(
      await saveArtifactBundle(db, {
        orgId: org,
        checksum: 'a'.repeat(40),
        projectIds: [shop],
        release: 'shop@1.0.0',
        dist: null,
        files: files('k/'),
      }),
    ).toBe(id)
    expect(await orgsWithBundles(db, [org, '00000000-0000-4000-8000-000000000999'])).toEqual(
      new Set([org]),
    )

    const absPath = 'https://shop.example/static/app.min.js'
    const byId = await findSourceMap(db, org, shop, {
      debugId: DEBUG_ID,
      absPath,
      release: '',
      dist: '',
    })
    expect(byId).toEqual({ bundleId: id, storageKey: 'k/1', url: '~/static/app.min.js.map' })
    const byRelease = await findSourceMap(db, org, shop, {
      absPath,
      release: 'shop@1.0.0',
      dist: '',
    })
    expect(byRelease?.storageKey).toBe('k/1')
    expect(
      await findSourceMap(db, org, shop, { absPath, release: 'shop@2.0.0', dist: '' }),
    ).toBeNull()
    // Uploaded for the shop only.
    expect(
      await findSourceMap(db, org, blog, { debugId: DEBUG_ID, absPath, release: '', dist: '' }),
    ).toBeNull()

    const [listed] = await listArtifactBundles(db, org, shop)
    expect(listed).toMatchObject({
      id,
      files: 2,
      maps: 1,
      debugIds: 1,
      bytes: 300,
      lastUsedAt: null,
    })
    expect(await listArtifactBundles(db, org, blog)).toEqual([])
  })

  it('marks use and finds uploads unused for long', async () => {
    const [bundle] = await listArtifactBundles(db, org)
    const later = new Date(Date.now() + 100 * 86_400_000)
    // Other organizations may have uploads in the same database: look at this one only.
    const stale = async (now?: Date) =>
      (await staleArtifactBundles(db, 90, now)).filter((b) => b.org_id === org).map((b) => b.id)
    expect(await stale(later)).toContain(bundle?.id)
    await touchArtifactBundles(db, [bundle?.id ?? ''], new Date(later.getTime() - 86_400_000))
    expect(await stale(later)).not.toContain(bundle?.id)
    // Removed in the panel: gone from the list and the lookups at once, and the worker's to clean.
    expect(await deleteArtifactBundle(db, org, bundle?.id ?? '')).toBe(true)
    expect(await listArtifactBundles(db, org)).toEqual([])
    expect(await orgsWithBundles(db, [org])).toEqual(new Set())
    expect(await stale()).toContain(bundle?.id)
    await purgeArtifactBundle(db, bundle?.id ?? '')
    expect(await stale()).toEqual([])
  })
})
