import { describe, expect, it } from 'vitest'
import { isProductionEnvironment } from './deploys'

describe('isProductionEnvironment', () => {
  it('counts production, unnamed and unknown environments', () => {
    for (const env of [
      '',
      'production',
      'Production',
      'prod',
      'live',
      'main',
      'release',
      'Shop › production',
      'eu-west',
    ])
      expect(isProductionEnvironment(env), env).toBe(true)
  })
  it('leaves out previews, staging and tests', () => {
    for (const env of [
      'preview',
      'Preview – shop',
      'staging',
      'stage',
      'dev',
      'development',
      'test',
      'qa',
      'Shop › staging',
      'feature_preview',
      'homolog',
      'uat',
    ])
      expect(isProductionEnvironment(env), env).toBe(false)
  })
})
