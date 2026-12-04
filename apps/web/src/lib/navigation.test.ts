import { describe, expect, it } from 'vitest'
import { type LinkClick, navigationTarget, pathOf } from './navigation'

const here = 'https://panel.example.com/p/shop?period=7d'
const click = (over: Partial<LinkClick>): LinkClick => ({
  href: '/p/shop?period=30d',
  target: null,
  download: false,
  button: 0,
  modified: false,
  ...over,
})

describe('navigationTarget', () => {
  it('follows a link to another period of the same page', () => {
    expect(navigationTarget(click({}), here)).toBe('/p/shop?period=30d')
  })

  it('follows a link to another page', () => {
    expect(
      navigationTarget(click({ href: 'https://panel.example.com/p/shop/traffic' }), here),
    ).toBe('/p/shop/traffic')
  })

  it('ignores the address already open and a jump to an anchor of it', () => {
    expect(navigationTarget(click({ href: '/p/shop?period=7d' }), here)).toBeNull()
    expect(navigationTarget(click({ href: '/p/shop?period=7d#areas' }), here)).toBeNull()
  })

  it('ignores what opens elsewhere or loads nothing here', () => {
    expect(navigationTarget(click({ href: 'https://docs.example.com/' }), here)).toBeNull()
    expect(navigationTarget(click({ target: '_blank' }), here)).toBeNull()
    expect(navigationTarget(click({ download: true }), here)).toBeNull()
    expect(navigationTarget(click({ modified: true }), here)).toBeNull()
    expect(navigationTarget(click({ button: 1 }), here)).toBeNull()
    expect(navigationTarget(click({ href: 'mailto:a@example.com' }), here)).toBeNull()
    expect(navigationTarget(click({ href: '/api/export?period=7d' }), here)).toBeNull()
  })
})

describe('pathOf', () => {
  it('matches what a click gives for the same link', () => {
    const href = '/p/shop?period=custom&from=2026-11-01&to=2026-11-15'
    expect(pathOf(href)).toBe(navigationTarget(click({ href }), here))
  })
})
