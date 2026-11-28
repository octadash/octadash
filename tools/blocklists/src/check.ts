import { writeFileSync } from 'node:fs'
import { checkAll, targets } from './blocklists'

/**
 * Run by `.github/workflows/blocklists.yml` once a day. Prints a Markdown
 * report, writes it to the file given as the first argument, and exits 1 when
 * a list blocks an address that is not a known case: the workflow then opens
 * (or updates) an issue. A list that could not be read is named and does not
 * fail the run alone.
 */
const hosts = (
  process.env.BLOCKLIST_INGEST_HOSTS ||
  'ingest.octadash.com,octadash-ingest.example.net,octadash.example.net,ingest.example.net'
)
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean)

const all = targets(hosts)
const { found, failed } = await checkAll(all)
const fresh = found.filter((f) => !f.known)
const known = found.filter((f) => f.known)
const stillKnown = new Set(known.map((f) => f.url))
const gone = all.filter((t) => t.known && !stillKnown.has(t.url))

const lines: string[] = []
lines.push(
  fresh.length > 0
    ? `**${fresh.length} address${fresh.length === 1 ? '' : 'es'} blocked** by an ad blocker list.`
    : 'No ad blocker list blocks an Octadash address.',
)
lines.push(
  '',
  `Checked ${all.length} addresses on ${hosts.join(', ')} and the sample own addresses.`,
)
if (fresh.length > 0) {
  lines.push('', '| List | Rule | Address |', '| --- | --- | --- |')
  for (const f of fresh) lines.push(`| ${f.list} | \`${f.rule}\` | \`${f.url}\` |`)
}
const notes = new Map<string, number>()
for (const f of known) if (f.known) notes.set(f.known, (notes.get(f.known) ?? 0) + 1)
if (notes.size > 0) {
  lines.push('', 'Known, not counted:')
  for (const [note, count] of notes) lines.push(`- ${note} (${count} addresses)`)
}
if (gone.length > 0) {
  lines.push('', 'Known cases no list blocks any more (the note can go):')
  for (const t of gone) lines.push(`- \`${t.url}\``)
}
if (failed.length > 0) lines.push('', `Not read this time: ${failed.join(', ')}.`)
const report = `${lines.join('\n')}\n`

process.stdout.write(report)
if (process.argv[2]) writeFileSync(process.argv[2], report)
process.exitCode = fresh.length > 0 ? 1 : 0
