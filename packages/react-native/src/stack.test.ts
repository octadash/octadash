import { describe, expect, it } from 'vitest'
import { bundlePath, debugIdsOf, parseStack } from './stack'

describe('parseStack', () => {
  it('reads Hermes release frames as the bundle sentry-cli uploads', () => {
    const frames = parseStack(
      [
        'Error: boom',
        '    at save (address at index.android.bundle:1:2345)',
        '    at apply (native)',
        '    at onPress (/data/user/0/com.example/files/index.android.bundle:1:99)',
      ].join('\n'),
    )
    expect(frames.map((f) => [f.function, f.abs_path, f.lineno, f.colno])).toEqual([
      ['onPress', 'app:///index.android.bundle', 1, 99],
      ['save', 'app:///index.android.bundle', 1, 2345],
    ])
  })

  it('reads JavaScriptCore frames and dev server addresses', () => {
    const frames = parseStack(
      [
        'save@http://localhost:8081/index.bundle?platform=ios&dev=true:120:14',
        'global code@/var/app/main.jsbundle:3:7',
        '[native code]',
      ].join('\n'),
    )
    expect(frames.map((f) => [f.function, f.abs_path, f.filename])).toEqual([
      ['global code', 'app:///main.jsbundle', 'main.jsbundle'],
      ['save', 'http://localhost:8081/index.bundle?platform=ios&dev=true', 'index.bundle'],
    ])
  })

  it('marks dependencies as not in the app', () => {
    const [frame] = parseStack('    at x (http://localhost:8081/node_modules/lib/index.js:1:2)')
    expect(frame?.in_app).toBe(false)
  })
})

describe('bundlePath', () => {
  it('keeps app:// and http addresses', () => {
    expect(bundlePath('app:///main.jsbundle')).toBe('app:///main.jsbundle')
    expect(bundlePath('/src/App.tsx')).toBe('/src/App.tsx')
  })
})

describe('debugIdsOf', () => {
  it('maps each bundle to the id the Metro plugin wrote', () => {
    const ids = debugIdsOf({
      'Error\n    at anonymous (address at index.android.bundle:1:10)':
        'AB000000-0000-4000-8000-000000000000',
      broken: 3,
    })
    expect([...ids]).toEqual([
      ['app:///index.android.bundle', 'ab000000-0000-4000-8000-000000000000'],
    ])
    expect(debugIdsOf(undefined).size).toBe(0)
  })
})
