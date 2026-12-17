import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatConfig, parseConfig } from './config'
import { type Io, run } from './run'

const FILE = `version: 1
products:
  - name: Pagebird
    monitors:
      - name: Site
        kind: site
        url: https://\${SITE_HOST}
`

function setup(answers: Record<string, unknown>, { ask = null as Io['ask'] } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'octadash-cli-'))
  const calls: { tool: string; body: unknown; auth: string | null }[] = []
  const out: string[] = []
  const err: string[] = []
  const fetcher = (async (url: string, init: RequestInit) => {
    const tool = String(url).split('/api/v1/')[1] ?? ''
    calls.push({
      tool,
      body: JSON.parse(String(init.body)),
      auth: new Headers(init.headers).get('authorization'),
    })
    const answer = answers[tool]
    if (answer instanceof Response) return answer
    return Response.json(answer ?? { error: `Unknown tool: ${tool}` }, {
      status: answer ? 200 : 404,
    })
  }) as typeof fetch
  const io: Io = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: {
      OCTADASH_URL: 'https://octadash.example.com/',
      OCTADASH_TOKEN: 'oct_test',
      SITE_HOST: 'pagebird.example',
    },
    cwd,
    ask,
    fetch: fetcher,
  }
  return { cwd, calls, out, err, io }
}

const CHANGE = { summary: '+ create monitor Site (Pagebird)', action: 'create' }

describe('octadash CLI', () => {
  it('plans with the file, its variables filled, and says when nothing changes', async () => {
    const t = setup({ plan_config: { changes: [], errors: [] } })
    writeFileSync(join(t.cwd, 'octadash.yml'), FILE)
    expect(await run(['plan'], t.io)).toBe(0)
    expect(t.calls).toEqual([
      {
        tool: 'plan_config',
        auth: 'Bearer oct_test',
        body: {
          prune: false,
          config: {
            version: 1,
            products: [
              {
                name: 'Pagebird',
                monitors: [{ name: 'Site', kind: 'site', url: 'https://pagebird.example' }],
              },
            ],
          },
        },
      },
    ])
    expect(t.out).toEqual(['No changes: Octadash already matches the file.'])
  })

  it('plan --exit-code says 2 when there are changes, for CI', async () => {
    const t = setup({ plan_config: { changes: [CHANGE], errors: [] } })
    writeFileSync(join(t.cwd, 'octadash.yml'), FILE)
    expect(await run(['plan', '--exit-code'], t.io)).toBe(2)
    expect(t.out[0]).toBe('+ create monitor Site (Pagebird)')
  })

  it('stops on errors before applying anything', async () => {
    const t = setup({ plan_config: { changes: [CHANGE], errors: ['No channel "Pager".'] } })
    writeFileSync(join(t.cwd, 'octadash.yml'), FILE)
    expect(await run(['apply', '--yes'], t.io)).toBe(1)
    expect(t.calls.map((c) => c.tool)).toEqual(['plan_config'])
    expect(t.err[0]).toBe('error: No channel "Pager".')
  })

  it('applies only after a yes, or with --yes, and never asks in CI', async () => {
    const answers = {
      plan_config: { changes: [CHANGE], errors: [] },
      apply_config: { applied: true, done: [CHANGE.summary] },
    }
    const no = setup(answers, { ask: async () => false })
    writeFileSync(join(no.cwd, 'octadash.yml'), FILE)
    expect(await run(['apply'], no.io)).toBe(0)
    expect(no.calls.map((c) => c.tool)).toEqual(['plan_config'])

    const ci = setup(answers)
    writeFileSync(join(ci.cwd, 'octadash.yml'), FILE)
    expect(await run(['apply'], ci.io)).toBe(1)
    expect(ci.err).toContain('Not applied: pass --yes to apply without asking (in CI).')

    const yes = setup(answers)
    writeFileSync(join(yes.cwd, 'octadash.yml'), FILE)
    expect(await run(['apply', '--yes', '--prune'], yes.io)).toBe(0)
    expect(yes.calls.map((c) => [c.tool, (c.body as { prune: boolean }).prune])).toEqual([
      ['plan_config', true],
      ['apply_config', true],
    ])
    expect(yes.out.at(-1)).toBe('Applied 1 change.')
  })

  it('plans with a read-only token, and says it cannot apply', async () => {
    const refused = ['This token cannot create_monitor (it needs write monitors).']
    const t = setup({ plan_config: { changes: [CHANGE], errors: [], refused } })
    writeFileSync(join(t.cwd, 'octadash.yml'), FILE)
    expect(await run(['plan', '--exit-code'], t.io)).toBe(2)
    expect(t.err).toEqual([`note: ${refused[0]}`])
    expect(await run(['apply', '--yes'], t.io)).toBe(1)
    expect(t.calls.map((c) => c.tool)).toEqual(['plan_config', 'plan_config'])
  })

  it('says which change failed and what was left', async () => {
    const t = setup({
      plan_config: { changes: [CHANGE, CHANGE], errors: [] },
      apply_config: {
        applied: 'partly',
        done: ['+ create product Lumen'],
        failed: { summary: CHANGE.summary, error: 'Give a full http or https address.' },
        left: ['~ update rule error_spike'],
      },
    })
    writeFileSync(join(t.cwd, 'octadash.yml'), FILE)
    expect(await run(['apply', '-y'], t.io)).toBe(1)
    expect(t.err).toEqual([
      'failed + create monitor Site (Pagebird): Give a full http or https address.',
      'left  ~ update rule error_spike',
    ])
  })

  it('pulls into octadash.yml and does not overwrite it without --force', async () => {
    const doc = { version: 1, products: [{ name: 'Pagebird', monitors: [] }], channels: [] }
    const t = setup({ export_config: doc })
    expect(await run(['pull', '--product', 'pagebird'], t.io)).toBe(0)
    expect(t.calls[0]?.body).toEqual({ product: 'pagebird' })
    const written = readFileSync(join(t.cwd, 'octadash.yml'), 'utf8')
    expect(written.startsWith('# Octadash configuration')).toBe(true)
    expect(parseConfig(written, 'octadash.yml')).toEqual(doc)
    expect(await run(['pull'], t.io)).toBe(1)
    expect(await run(['pull', '--force'], t.io)).toBe(0)
  })

  it('explains an install without the tools, a missing token and a missing variable', async () => {
    const old = setup({})
    writeFileSync(join(old.cwd, 'octadash.yml'), 'version: 1\n')
    expect(await run(['plan'], old.io)).toBe(1)
    expect(old.err[0]).toContain('does not have plan_config yet')

    const noToken = setup({})
    noToken.io.env = { OCTADASH_URL: 'https://octadash.example.com' }
    expect(await run(['plan'], noToken.io)).toBe(1)
    expect(noToken.err[0]).toContain('OCTADASH_TOKEN')

    const missing = ['$', '{NOPE}'].join('')
    expect(() => parseConfig(`url: ${missing}`, 'octadash.yml', {})).toThrow(
      `octadash.yml: ${missing} is not set in the environment.`,
    )
  })

  it('reads and writes JSON files too', () => {
    const doc = { version: 1, products: [] }
    expect(parseConfig(formatConfig(doc, 'o.json'), 'o.json')).toEqual(doc)
  })
})
