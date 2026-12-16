import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { DeployHookBodyError, deployPlatform, github, vercel } from './index'

const received = new Date('2026-12-16T12:00:00Z')
const input = (body: unknown, headers: Record<string, string>) => ({
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: new Headers(headers),
  received,
})

const repository = { full_name: 'acme/shop', html_url: 'https://github.com/acme/shop' }

describe('github', () => {
  it('checks the sha256 signature against the raw body', () => {
    const body = JSON.stringify({ zen: 'Keep it simple.' })
    const sig = createHmac('sha256', 's3cret').update(body).digest('hex')
    expect(github.verify(input(body, { 'x-hub-signature-256': `sha256=${sig}` }), 's3cret')).toBe(
      true,
    )
    expect(github.verify(input(body, { 'x-hub-signature-256': `sha256=${sig}` }), 'other')).toBe(
      false,
    )
    expect(
      github.verify(input(`${body} `, { 'x-hub-signature-256': `sha256=${sig}` }), 's3cret'),
    ).toBe(false)
    expect(github.verify(input(body, {}), 's3cret')).toBe(false)
  })

  it('lists the repository a ping names, and none for an organization ping', () => {
    expect(github.parse(input({ zen: 'x', repository }, { 'x-github-event': 'ping' }))).toEqual({
      kind: 'target',
      event: 'ping',
      target: { id: 'acme/shop', name: 'acme/shop', link: 'https://github.com/acme/shop' },
    })
    expect(github.parse(input({ zen: 'x' }, { 'x-github-event': 'ping' }))).toMatchObject({
      kind: 'target',
      target: null,
    })
  })

  it('reads a deployment status, success and failure', () => {
    const payload = (state: string) => ({
      action: 'created',
      repository,
      deployment: {
        id: 991,
        sha: 'abc1234def',
        ref: 'main',
        environment: 'Production',
        description: 'Vercel Production',
        creator: { login: 'octo' },
        created_at: '2026-12-16T11:50:00Z',
      },
      deployment_status: {
        state,
        environment: 'Production',
        target_url: 'https://vercel.com/acme/shop/dpl_1',
        created_at: '2026-12-16T11:53:00Z',
      },
    })
    const ok = github.parse(input(payload('success'), { 'x-github-event': 'deployment_status' }))
    expect(ok).toMatchObject({
      kind: 'deploy',
      target: { id: 'acme/shop' },
      deploy: {
        key: 'acme/shop#deployment:991',
        environment: 'Production',
        status: 'finished',
        commit: 'abc1234def',
        ref: 'main',
        author: 'octo',
        url: 'https://vercel.com/acme/shop/dpl_1',
        startedAt: new Date('2026-12-16T11:50:00Z'),
        finishedAt: new Date('2026-12-16T11:53:00Z'),
      },
    })
    expect(
      github.parse(input(payload('failure'), { 'x-github-event': 'deployment_status' })),
    ).toMatchObject({ deploy: { status: 'failed' } })
    expect(
      github.parse(input(payload('in_progress'), { 'x-github-event': 'deployment_status' })),
    ).toMatchObject({ deploy: { status: 'running', finishedAt: null } })
    expect(
      github.parse(input(payload('inactive'), { 'x-github-event': 'deployment_status' })),
    ).toEqual({ kind: 'other', event: 'deployment_status' })
  })

  it('reads a form-encoded body as well', () => {
    const body = new URLSearchParams({
      payload: JSON.stringify({ zen: 'x', repository }),
    }).toString()
    expect(
      github.parse(
        input(body, {
          'x-github-event': 'ping',
          'content-type': 'application/x-www-form-urlencoded',
        }),
      ),
    ).toMatchObject({ kind: 'target', target: { id: 'acme/shop' } })
  })

  it('takes a published release, not a draft nor an edit', () => {
    const release = {
      id: 7,
      tag_name: 'v2.3.0',
      name: 'Faster checkout',
      draft: false,
      prerelease: false,
      target_commitish: 'main',
      author: { login: 'octo' },
      html_url: 'https://github.com/acme/shop/releases/tag/v2.3.0',
      published_at: '2026-12-16T10:00:00Z',
    }
    expect(
      github.parse(
        input({ action: 'published', release, repository }, { 'x-github-event': 'release' }),
      ),
    ).toMatchObject({
      kind: 'deploy',
      deploy: {
        key: 'acme/shop#release:7',
        version: 'v2.3.0',
        message: 'Faster checkout',
        environment: 'release',
        status: 'finished',
        finishedAt: new Date('2026-12-16T10:00:00Z'),
      },
    })
    expect(
      github.parse(
        input({ action: 'edited', release, repository }, { 'x-github-event': 'release' }),
      ),
    ).toMatchObject({ kind: 'other' })
    expect(
      github.parse(
        input(
          { action: 'published', release: { ...release, draft: true }, repository },
          { 'x-github-event': 'release' },
        ),
      ),
    ).toMatchObject({ kind: 'other' })
  })

  it('answers other events as other, and refuses a body that is not JSON', () => {
    expect(
      github.parse(input({ ref: 'refs/heads/main', repository }, { 'x-github-event': 'push' })),
    ).toEqual({ kind: 'other', event: 'push' })
    expect(() => github.parse(input('nope', { 'x-github-event': 'push' }))).toThrow(
      DeployHookBodyError,
    )
  })
})

describe('vercel', () => {
  const event = (type: string, target: string | null = 'production') => ({
    id: 'evt_1',
    type,
    createdAt: Date.parse('2026-12-16T11:55:00Z'),
    payload: {
      team: { id: 'team_1' },
      user: { id: 'user_1' },
      deployment: {
        id: 'dpl_abc',
        name: 'shop',
        url: 'shop-abc.vercel.app',
        meta: {
          githubCommitSha: 'f00ba4',
          githubCommitMessage: 'Fix the cart\n\nlong body',
          githubCommitRef: 'main',
          githubCommitAuthorLogin: 'octo',
        },
      },
      links: {
        deployment: 'https://vercel.com/acme/shop/dpl_abc',
        project: 'https://vercel.com/acme/shop',
      },
      target,
      project: { id: 'prj_1' },
    },
  })

  it('checks the sha1 signature', () => {
    const body = JSON.stringify(event('deployment.succeeded'))
    const sig = createHmac('sha1', 'vsecret').update(body).digest('hex')
    expect(vercel.verify(input(body, { 'x-vercel-signature': sig }), 'vsecret')).toBe(true)
    expect(vercel.verify(input(body, { 'x-vercel-signature': sig }), 'other')).toBe(false)
  })

  it('reads a deployment and its commit', () => {
    expect(vercel.parse(input(event('deployment.succeeded'), {}))).toMatchObject({
      kind: 'deploy',
      target: { id: 'prj_1', name: 'shop', link: 'https://vercel.com/acme/shop' },
      deploy: {
        key: 'dpl_abc',
        environment: 'production',
        status: 'finished',
        commit: 'f00ba4',
        message: 'Fix the cart\n\nlong body',
        ref: 'main',
        author: 'octo',
        url: 'https://vercel.com/acme/shop/dpl_abc',
        finishedAt: new Date('2026-12-16T11:55:00Z'),
      },
    })
    expect(vercel.parse(input(event('deployment.created', null), {}))).toMatchObject({
      deploy: { status: 'running', environment: 'preview', finishedAt: null },
    })
    expect(vercel.parse(input(event('deployment.error'), {}))).toMatchObject({
      deploy: { status: 'failed' },
    })
    expect(vercel.parse(input(event('deployment.promoted', null), {}))).toMatchObject({
      deploy: { status: 'finished', environment: 'production' },
    })
    expect(vercel.parse(input(event('project.created'), {}))).toEqual({
      kind: 'other',
      event: 'project.created',
    })
  })

  it('reads the legacy events with projectId', () => {
    const legacy = event('deployment-ready')
    const { project: _project, ...payload } = legacy.payload
    expect(
      vercel.parse(input({ ...legacy, payload: { ...payload, projectId: 'prj_9' } }, {})),
    ).toMatchObject({ target: { id: 'prj_9' }, deploy: { status: 'finished' } })
  })
})

it('finds each platform by id', () => {
  expect(deployPlatform('github')).toBe(github)
  expect(deployPlatform('vercel')).toBe(vercel)
  expect(deployPlatform('gitlab')).toBeUndefined()
})
