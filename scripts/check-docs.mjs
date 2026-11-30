#!/usr/bin/env node
// Keeps the public docs (apps/docs, docs.octadash.com) alive with the product.
// Run by .github/workflows/docs.yml on every pull request:
//   node scripts/check-docs.mjs <base-sha> <head-sha>
// with the pull request's text in PR_BODY.
//
// 1. A pull request that changes what people see or paste (screens, UI text,
//    endpoints, SDKs, snippets, settings, install files) also changes a page in
//    apps/docs/content/docs. When it truly changes nothing people see (a
//    refactor, a test, an internal fix), its text says so on a line of its own:
//      Docs: none (why)
// 2. Every page exists in English (page.mdx) and Portuguese (page.pt.mdx).
// 3. A pull request that edits only one language of a page gets a warning, so
//    the other one is not forgotten.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const [base, head] = process.argv.slice(2)
// biome-ignore lint/suspicious/noUndeclaredEnvVars: run by the Docs workflow directly, not a turbo task
const body = process.env.PR_BODY ?? ''
const CONTENT = 'apps/docs/content/docs'

// What people see, configure or paste. Tests and test helpers are left out.
const VISIBLE = [
  /^apps\/web\/src\//,
  /^apps\/web\/messages\//,
  /^apps\/ingest\/src\//,
  /^apps\/worker\/src\//,
  /^packages\/(integrations|snippets|node|react-native|uptime)\/src\//,
  /^\.env\.example$/,
  /^docker-compose[^/]*\.ya?ml$/,
  /^scripts\/(install|generate-env)\.sh$/,
]
const TEST = /(\.test\.|\.spec\.|\/__tests__\/|\/test\/|\/tests\/)/

const errors = []
const warnings = []

// 2. Both languages for every page, whatever the pull request touches.
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  )
}
for (const file of walk(CONTENT).filter((f) => f.endsWith('.mdx'))) {
  const pt = file.endsWith('.pt.mdx')
  const other = pt ? file.replace(/\.pt\.mdx$/, '.mdx') : file.replace(/\.mdx$/, '.pt.mdx')
  if (!existsSync(other))
    errors.push(`${file} has no ${pt ? 'English' : 'Portuguese'} version (${other}).`)
}

if (base && head) {
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
  const visible = changed.filter((f) => VISIBLE.some((re) => re.test(f)) && !TEST.test(f))
  const docs = changed.filter((f) => f.startsWith(`${CONTENT}/`))
  const optedOut = /^\s*Docs:\s*none\b/im.test(body)

  // 1. Visible change without a docs change.
  if (visible.length > 0 && docs.length === 0 && !optedOut) {
    errors.push(
      [
        'This pull request changes what people see or paste, but no page in apps/docs/content/docs:',
        ...visible.slice(0, 15).map((f) => `  ${f}`),
        ...(visible.length > 15 ? [`  ... and ${visible.length - 15} more`] : []),
        'Update the page that describes it, in English (page.mdx) and Portuguese (page.pt.mdx).',
        'If nothing people see changed, add a line to the pull request text: "Docs: none (why)".',
      ].join('\n'),
    )
  }

  // 3. One language edited, the other not.
  for (const f of docs.filter((d) => d.endsWith('.mdx'))) {
    const pt = f.endsWith('.pt.mdx')
    const other = pt ? f.replace(/\.pt\.mdx$/, '.mdx') : f.replace(/\.mdx$/, '.pt.mdx')
    if (existsSync(other) && !changed.includes(other)) {
      warnings.push(
        `${f} changed but ${other} did not. Check that both languages still say the same.`,
      )
    }
  }
}

for (const w of warnings) console.log(`::warning::${w}`)
if (errors.length > 0) {
  for (const e of errors) console.log(`::error::${e.replaceAll('\n', '%0A')}`)
  process.exit(1)
}
console.log('Docs are in step with the code.')
