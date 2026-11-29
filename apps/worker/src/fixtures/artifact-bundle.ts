/**
 * A real artifact bundle, as `sentry-cli sourcemaps upload` 3.8 sent it: the
 * minified `~/static/app.min.js` (debug id injected by `sourcemaps inject`)
 * and its map, built by esbuild from this source:
 *
 *   function computeTotal(items: { price: number }[]): number {
 *     let total = 0
 *     for (const item of items) {
 *       if (item.price < 0) {
 *         throw new Error('Negative price in cart')
 *       }
 *       total += item.price
 *     }
 *     return total
 *   }
 *   export function checkout() {
 *     return computeTotal([{ price: 10 }, { price: -1 }])
 *   }
 *   checkout()
 *
 * Running it throws at app.min.js:3:521, called from 3:597 and 3:624.
 */
export const ARTIFACT_BUNDLE = [
  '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',
  'anNvblBLBQYAAAAAAwADANEAAACrBQAAAAA=',
].join('')

export const BUNDLE_DEBUG_ID = '61058f89-3bc6-50ff-a1a9-4c3b6623894c'
