import { describe, expect, it } from 'vitest'
import { advisoryOf, dependencyFindings, parseLockfile, uniquePinned } from './dependencies'

const names = (path: string, text: string) =>
  parseLockfile(path, text).map((p) => `${p.ecosystem}:${p.name}@${p.version}`)

describe('parseLockfile', () => {
  it('reads package-lock.json v3 and v1', () => {
    const v3 = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'app', version: '1.0.0' },
        'node_modules/lodash': { version: '4.17.20' },
        'node_modules/@scope/pkg': { version: '2.0.0' },
        'node_modules/a/node_modules/lodash': { version: '3.10.1' },
        'packages/web': { version: '0.1.0', name: 'web' },
        'node_modules/web': { link: true },
      },
    })
    expect(names('package-lock.json', v3)).toEqual([
      'npm:lodash@4.17.20',
      'npm:@scope/pkg@2.0.0',
      'npm:lodash@3.10.1',
      'npm:web@0.1.0',
    ])
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { minimist: { version: '1.2.0', dependencies: { x: { version: '0.1.0' } } } },
    })
    expect(names('sub/npm-shrinkwrap.json', v1)).toEqual(['npm:minimist@1.2.0', 'npm:x@0.1.0'])
  })

  it('reads pnpm-lock.yaml v6 and v9 keys', () => {
    const v6 = `lockfileVersion: '6.0'\n\npackages:\n\n  /lodash@4.17.20:\n    resolution: {integrity: x}\n\n  /@babel/core@7.22.0(supports-color@5.5.0):\n    resolution: {integrity: y}\n`
    expect(names('pnpm-lock.yaml', v6)).toEqual(['npm:lodash@4.17.20', 'npm:@babel/core@7.22.0'])
    const v9 = `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      next:\n        specifier: ^15\n        version: 15.0.0\n\npackages:\n\n  '@next/env@15.0.0':\n    resolution: {integrity: z}\n\n  next@15.0.0:\n    resolution: {integrity: w}\n\nsnapshots:\n\n  next@15.0.0(react@19.0.0):\n    dependencies: {}\n`
    expect(uniquePinned(parseLockfile('pnpm-lock.yaml', v9)).map((p) => p.name)).toEqual([
      '@next/env',
      'next',
    ])
  })

  it('reads yarn.lock classic and Berry', () => {
    const classic = `# yarn lockfile v1\n\n"@babel/code-frame@^7.0.0", "@babel/code-frame@^7.10.4":\n  version "7.12.13"\n  resolved "x"\n\nlodash@^4.17.15:\n  version "4.17.21"\n`
    expect(names('yarn.lock', classic)).toEqual([
      'npm:@babel/code-frame@7.12.13',
      'npm:lodash@4.17.21',
    ])
    const berry = `__metadata:\n  version: 6\n\n"lodash@npm:^4.17.15":\n  version: 4.17.21\n  resolution: "lodash@npm:4.17.21"\n`
    expect(names('yarn.lock', berry)).toEqual(['npm:lodash@4.17.21'])
  })

  it('reads Python, Ruby, PHP, Rust and Go files', () => {
    expect(
      names(
        'requirements.txt',
        'django==4.2.1\nrequests>=2\nflask[async]==2.0.0 ; python_version>"3"\n# x==1\n',
      ),
    ).toEqual(['PyPI:django@4.2.1', 'PyPI:flask@2.0.0'])
    expect(
      names(
        'poetry.lock',
        '[[package]]\nname = "jinja2"\nversion = "3.1.2"\n\n[[package]]\nname = "x"\nversion = "1"\n',
      ),
    ).toEqual(['PyPI:jinja2@3.1.2', 'PyPI:x@1'])
    expect(
      names(
        'Cargo.lock',
        'version = 3\n\n[[package]]\nname = "serde"\nversion = "1.0.100"\nsource = "x"\n',
      ),
    ).toEqual(['crates.io:serde@1.0.100'])
    expect(
      names(
        'Gemfile.lock',
        'GEM\n  remote: https://rubygems.org/\n  specs:\n    rack (2.2.3)\n      x (>= 1)\n    nokogiri (1.13.0-x86_64-linux)\n',
      ),
    ).toEqual(['RubyGems:rack@2.2.3', 'RubyGems:nokogiri@1.13.0'])
    expect(
      names(
        'composer.lock',
        JSON.stringify({ packages: [{ name: 'guzzlehttp/guzzle', version: 'v7.4.0' }] }),
      ),
    ).toEqual(['Packagist:guzzlehttp/guzzle@7.4.0'])
    expect(
      names(
        'go.mod',
        'module x\n\nrequire golang.org/x/net v0.7.0\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0 // indirect\n)\n',
      ),
    ).toEqual(['Go:golang.org/x/net@v0.7.0', 'Go:github.com/gin-gonic/gin@v1.9.0'])
    expect(
      names(
        'Pipfile.lock',
        JSON.stringify({ default: { urllib3: { version: '==1.26.0' } }, develop: {} }),
      ),
    ).toEqual(['PyPI:urllib3@1.26.0'])
  })

  it('ignores files it does not know', () => {
    expect(parseLockfile('README.md', 'lodash@1.0.0')).toEqual([])
  })
})

describe('advisoryOf and dependencyFindings', () => {
  const advisory = advisoryOf({
    id: 'GHSA-xxxx',
    summary: 'Prototype pollution in lodash',
    aliases: ['CVE-2020-8203'],
    database_specific: { severity: 'HIGH' },
    affected: [
      {
        package: { ecosystem: 'npm', name: 'lodash' },
        ranges: [{ events: [{ fixed: '4.17.21' }] }],
      },
    ],
  })

  it('maps GitHub severities and the fixing versions', () => {
    expect(advisory.severity).toBe('high')
    expect(advisory.fixed).toEqual({ 'npm\nlodash': ['4.17.21'] })
    expect(advisoryOf({ id: 'X', database_specific: { severity: 'MODERATE' } }).severity).toBe(
      'medium',
    )
    expect(advisoryOf({ id: 'Y' }).severity).toBe('medium')
  })

  it('makes one finding per vulnerable package, at its worst advisory', () => {
    const packages = [
      { ecosystem: 'npm', name: 'lodash', version: '4.17.20' },
      { ecosystem: 'npm', name: 'react', version: '19.0.0' },
    ]
    const critical = { ...advisory, id: 'GHSA-yyyy', severity: 'critical' as const }
    const run = dependencyFindings(
      'acme/shop',
      packages,
      [['GHSA-xxxx', 'GHSA-yyyy'], []],
      new Map([
        ['GHSA-xxxx', advisory],
        ['GHSA-yyyy', critical],
      ]),
    )
    expect(run.found).toHaveLength(1)
    expect(run.found[0]).toMatchObject({
      check: 'vulnerable_dependency',
      asset: 'acme/shop: lodash@4.17.20',
      severity: 'critical',
      detail: { package: 'lodash', version: '4.17.20', fixed: ['4.17.21'] },
    })
    expect(run.ran).toEqual([
      { check: 'vulnerable_dependency', asset: 'acme/shop: lodash@4.17.20' },
    ])
  })
})
