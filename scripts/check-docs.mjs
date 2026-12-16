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
// 4. Every ingest route (apps/ingest/src/fates.ts) is listed on the endpoints
//    page, every MCP tool on the MCP page, and every environment variable
//    (packages/core/src/env.ts) somewhere under self-hosting, in both languages.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [base, head] = process.argv.slice(2)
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

// 4. What the code offers is named in the docs.
const read = (f) => readFileSync(f, 'utf8')
const both = (page) => [`${CONTENT}/${page}.mdx`, `${CONTENT}/${page}.pt.mdx`]
function missingIn(files, names, quote) {
  const texts = files.map((f) => [f, existsSync(f) ? read(f) : ''])
  return texts.flatMap(([f, text]) =>
    names.filter((n) => !text.includes(quote(n))).map((n) => [f, n]),
  )
}
function report(missing, what, fix) {
  if (missing.length === 0) return
  errors.push(
    [
      `${missing.length} ${what} without a mention in the docs:`,
      ...missing.slice(0, 20).map(([f, n]) => `  ${n} (${f})`),
      ...(missing.length > 20 ? [`  ... and ${missing.length - 20} more`] : []),
      fix,
    ].join('\n'),
  )
}

const fates = read('apps/ingest/src/fates.ts')
const routes = [
  ...fates
    .slice(fates.indexOf('export const ROUTES'), fates.indexOf('export const DISCARDS'))
    .matchAll(/^ {2}'([A-Z]+ \/[^']*)':/gm),
].map((m) => m[1].replace(/\{[^}]*\}+/g, ''))
report(
  missingIn(both('send-data/endpoints'), routes, (r) => `\`${r}\``),
  'ingest routes',
  'List each one as `METHOD /path` on send-data/endpoints (English and Portuguese).',
)

const mcpFiles = readdirSync('apps/web/src/server')
  .filter((f) => /^mcp.*\.ts$/.test(f) && !TEST.test(f))
  .map((f) => read(join('apps/web/src/server', f)))
const tools = [
  ...new Set(
    mcpFiles.flatMap((text) =>
      [...text.matchAll(/\n\s+name: '([a-z_]+)',\n\s+needs:/g)].map((m) => m[1]),
    ),
  ),
]
report(
  missingIn(both('use/mcp'), tools, (t) => `\`${t}\``),
  'MCP tools',
  'Describe each one on use/mcp (English and Portuguese).',
)

const selfHosting = walk(`${CONTENT}/self-hosting`).filter((f) => f.endsWith('.mdx'))
const envVars = [...read('packages/core/src/env.ts').matchAll(/\b([A-Z][A-Z0-9_]{3,}):\s*z/g)]
  .map((m) => m[1])
  .filter((v) => v !== 'NODE_ENV')
for (const pt of [false, true]) {
  const pages = selfHosting.filter((f) => f.endsWith('.pt.mdx') === pt)
  const text = pages.map(read).join('\n')
  report(
    envVars.filter((v) => !text.includes(v)).map((v) => [`self-hosting (${pt ? 'pt' : 'en'})`, v]),
    'environment variables',
    'Explain each one on a self-hosting page (English and Portuguese).',
  )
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
