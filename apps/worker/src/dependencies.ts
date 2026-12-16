import type { FindingSeverity } from '@octadash/db'
import { LOCKFILES } from '@octadash/integrations'
import type { CheckRun } from './security-checks'

/**
 * Vulnerable dependencies: the exact versions a repository's lockfiles pin,
 * asked of OSV.dev (the open database behind GitHub's, PyPI's and Go's
 * advisories). Nothing is installed or run: the lockfiles are read as text.
 */

export interface Pinned {
  ecosystem: string
  name: string
  version: string
}

const clean = (v: string) => v.trim().replace(/^["']|["']$/g, '')

/** package-lock.json and npm-shrinkwrap.json, versions 1 to 3. */
function npmLock(text: string): Pinned[] {
  const lock = JSON.parse(text) as {
    packages?: Record<string, { version?: string; name?: string; link?: boolean }>
    dependencies?: Record<string, { version?: string; dependencies?: unknown }>
  }
  const found: Pinned[] = []
  if (lock.packages) {
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path || entry.link || !entry.version) continue
      const name = entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 13)
      found.push({ ecosystem: 'npm', name, version: entry.version })
    }
    return found
  }
  const walk = (deps: Record<string, { version?: string; dependencies?: unknown }>) => {
    for (const [name, entry] of Object.entries(deps)) {
      if (entry.version && /^\d/.test(entry.version))
        found.push({ ecosystem: 'npm', name, version: entry.version })
      if (entry.dependencies) walk(entry.dependencies as typeof deps)
    }
  }
  walk(lock.dependencies ?? {})
  return found
}

/** pnpm-lock.yaml, versions 5 to 9: the keys under `packages:`. */
function pnpmLock(text: string): Pinned[] {
  const found: Pinned[] = []
  let inPackages = false
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      inPackages = /^(packages|snapshots):\s*$/.test(line)
      continue
    }
    if (!inPackages) continue
    const key = /^ {2}['"]?\/?((?:@[^/@\s]+\/)?[^/@\s'"(]+)[@/](\d[^\s'"():]*)/.exec(line)
    if (key?.[1] && key[2]) found.push({ ecosystem: 'npm', name: key[1], version: key[2] })
  }
  return found
}

/** yarn.lock, classic (v1) and Berry: each block's names, then its `version`. */
function yarnLock(text: string): Pinned[] {
  const found: Pinned[] = []
  let names: string[] = []
  for (const line of text.split('\n')) {
    if (/^\S/.test(line) && line.trimEnd().endsWith(':') && !line.startsWith('__metadata')) {
      names = line
        .slice(0, -1)
        .split(',')
        .map((spec) => {
          const s = clean(spec)
          const at = s.indexOf('@', 1)
          return at > 0 ? s.slice(0, at) : s
        })
      continue
    }
    const version = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line)
    if (version?.[1] && names.length > 0) {
      for (const name of new Set(names)) found.push({ ecosystem: 'npm', name, version: version[1] })
      names = []
    }
  }
  return found
}

/** requirements.txt: only exact pins (`name==1.2.3`); a range pins nothing. */
function requirements(text: string): Pinned[] {
  const found: Pinned[] = []
  for (const line of text.split('\n')) {
    const pin = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([^\s;#]+)/.exec(line)
    if (pin?.[1] && pin[2]) found.push({ ecosystem: 'PyPI', name: pin[1], version: pin[2] })
  }
  return found
}

/** poetry.lock, uv.lock and Cargo.lock: `[[package]]` blocks with name and version. */
function packageBlocks(text: string, ecosystem: string): Pinned[] {
  const found: Pinned[] = []
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1]
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1]
    if (name && version) found.push({ ecosystem, name, version })
  }
  return found
}

/** Pipfile.lock: `default` and `develop`, each `"==1.2.3"`. */
function pipfileLock(text: string): Pinned[] {
  const lock = JSON.parse(text) as Record<string, Record<string, { version?: string }>>
  const found: Pinned[] = []
  for (const group of ['default', 'develop'])
    for (const [name, entry] of Object.entries(lock[group] ?? {}))
      if (entry.version?.startsWith('=='))
        found.push({ ecosystem: 'PyPI', name, version: entry.version.slice(2) })
  return found
}

/** Gemfile.lock: the gems under `specs:`, four spaces in. */
function gemfileLock(text: string): Pinned[] {
  const found: Pinned[] = []
  for (const match of text.matchAll(/^ {4}([A-Za-z0-9._-]+) \(([^)\s]+)\)\s*$/gm))
    if (match[1] && match[2])
      found.push({ ecosystem: 'RubyGems', name: match[1], version: match[2].split('-')[0] ?? '' })
  return found
}

/** composer.lock: `packages` and `packages-dev`. */
function composerLock(text: string): Pinned[] {
  const lock = JSON.parse(text) as Record<string, { name?: string; version?: string }[]>
  return [...(lock.packages ?? []), ...(lock['packages-dev'] ?? [])].flatMap((p) =>
    p.name && p.version
      ? [{ ecosystem: 'Packagist', name: p.name, version: p.version.replace(/^v/, '') }]
      : [],
  )
}

/** go.mod: the modules it requires, in blocks or one per line. */
function goMod(text: string): Pinned[] {
  const found: Pinned[] = []
  const add = (line: string) => {
    const m = /^\s*([^\s()]+)\s+(v[^\s]+)/.exec(line.replace(/\/\/.*$/, ''))
    if (m?.[1] && m[2] && m[1] !== 'require')
      found.push({ ecosystem: 'Go', name: m[1], version: m[2] })
  }
  let block = false
  for (const line of text.split('\n')) {
    if (/^require\s*\($/.test(line.trim())) block = true
    else if (block && line.trim() === ')') block = false
    else if (block) add(line)
    else if (/^require\s+/.test(line)) add(line.replace(/^require\s+/, ''))
  }
  return found
}

/**
 * The exact versions one lockfile pins, by its file name. A file that does
 * not parse pins nothing (and says so to the caller by throwing).
 */
export function parseLockfile(path: string, text: string): Pinned[] {
  const file = path.split('/').pop() ?? ''
  const ecosystem = LOCKFILES[file]
  if (!ecosystem) return []
  switch (file) {
    case 'package-lock.json':
    case 'npm-shrinkwrap.json':
      return npmLock(text)
    case 'pnpm-lock.yaml':
      return pnpmLock(text)
    case 'yarn.lock':
      return yarnLock(text)
    case 'requirements.txt':
      return requirements(text)
    case 'poetry.lock':
    case 'uv.lock':
    case 'Cargo.lock':
      return packageBlocks(text, ecosystem)
    case 'Pipfile.lock':
      return pipfileLock(text)
    case 'Gemfile.lock':
      return gemfileLock(text)
    case 'composer.lock':
      return composerLock(text)
    case 'go.mod':
      return goMod(text)
    default:
      return []
  }
}

/** One of each ecosystem, name and version. */
export function uniquePinned(list: Pinned[]): Pinned[] {
  const seen = new Map<string, Pinned>()
  for (const p of list) seen.set(`${p.ecosystem}\n${p.name}\n${p.version}`, p)
  return [...seen.values()]
}

export interface Advisory {
  id: string
  summary: string
  severity: FindingSeverity
  /** CVE and other names of the same advisory. */
  aliases: string[]
  /** Per package (ecosystem and name), the first versions that fix it. */
  fixed: Record<string, string[]>
}

/** OSV's batch endpoint takes this many queries per call. */
const OSV_BATCH = 1000

export interface Osv {
  /** For each package, the advisory ids that affect its version. */
  query(packages: Pinned[]): Promise<string[][]>
  advisory(id: string): Promise<Advisory | null>
}

/** OSV.dev over HTTPS, with each advisory read once per client. */
export function createOsv(doFetch: typeof fetch = fetch): Osv {
  const advisories = new Map<string, Promise<Advisory | null>>()
  return {
    async query(packages) {
      const ids: string[][] = []
      for (let i = 0; i < packages.length; i += OSV_BATCH) {
        const chunk = packages.slice(i, i + OSV_BATCH)
        const response = await doFetch('https://api.osv.dev/v1/querybatch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            queries: chunk.map((p) => ({
              package: { ecosystem: p.ecosystem, name: p.name },
              version: p.version,
            })),
          }),
          signal: AbortSignal.timeout(60_000),
        })
        if (!response.ok) throw new Error(`OSV.dev answered ${response.status}.`)
        const body = (await response.json()) as { results?: { vulns?: { id: string }[] }[] }
        for (let j = 0; j < chunk.length; j++)
          ids.push((body.results?.[j]?.vulns ?? []).map((v) => v.id))
      }
      return ids
    },
    advisory(id) {
      let found = advisories.get(id)
      if (!found) {
        found = doFetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, {
          signal: AbortSignal.timeout(20_000),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((body) => (body ? advisoryOf(body as OsvVuln) : null))
          .catch(() => null)
        advisories.set(id, found)
      }
      return found
    },
  }
}

interface OsvVuln {
  id: string
  summary?: string
  details?: string
  aliases?: string[]
  severity?: { type: string; score: string }[]
  database_specific?: { severity?: string }
  affected?: {
    package?: { ecosystem?: string; name?: string }
    ranges?: { events?: { fixed?: string }[] }[]
    database_specific?: { severity?: string }
  }[]
}

const SEVERITY_WORDS: Record<string, FindingSeverity> = {
  critical: 'critical',
  high: 'high',
  moderate: 'medium',
  medium: 'medium',
  low: 'low',
}

/** An OSV record in the shape findings use. Without a stated severity, medium. */
export function advisoryOf(vuln: OsvVuln): Advisory {
  const word = (
    vuln.database_specific?.severity ??
    vuln.affected?.find((a) => a.database_specific?.severity)?.database_specific?.severity ??
    ''
  ).toLowerCase()
  const fixed: Record<string, string[]> = {}
  for (const a of vuln.affected ?? []) {
    if (!a.package?.name) continue
    const key = `${a.package.ecosystem ?? ''}\n${a.package.name}`
    const versions = (a.ranges ?? []).flatMap((r) =>
      (r.events ?? []).flatMap((e) => (e.fixed ? [e.fixed] : [])),
    )
    fixed[key] = [...new Set([...(fixed[key] ?? []), ...versions])]
  }
  return {
    id: vuln.id,
    summary: (vuln.summary ?? vuln.details ?? '').split('\n')[0]?.slice(0, 200) ?? '',
    severity: SEVERITY_WORDS[word] ?? 'medium',
    aliases: (vuln.aliases ?? []).slice(0, 5),
    fixed,
  }
}

const RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }

/** The asset of a vulnerable package: the repository, then the package and its version. */
export const dependencyAsset = (repo: string, p: Pinned) => `${repo}: ${p.name}@${p.version}`

/**
 * One finding per vulnerable package of a repository, at the severity of its
 * worst advisory, with every advisory and the versions that fix them. Only
 * vulnerable packages are listed (a repository pins thousands): the caller
 * resolves the ones found before that this read no longer finds.
 */
export function dependencyFindings(
  repo: string,
  packages: Pinned[],
  ids: string[][],
  advisories: Map<string, Advisory>,
): CheckRun {
  const run: CheckRun = { ran: [], found: [] }
  packages.forEach((p, i) => {
    const asset = dependencyAsset(repo, p)
    const list = (ids[i] ?? []).flatMap((id) => {
      const a = advisories.get(id)
      return a ? [a] : []
    })
    if (list.length === 0) return
    run.ran.push({ check: 'vulnerable_dependency', asset })
    list.sort((a, b) => RANK[a.severity] - RANK[b.severity])
    const fixes = [
      ...new Set(list.flatMap((a) => a.fixed[`${p.ecosystem}\n${p.name}`] ?? [])),
    ].slice(0, 5)
    run.found.push({
      check: 'vulnerable_dependency',
      asset,
      severity: list[0]?.severity ?? 'medium',
      monitorId: null,
      detail: {
        ecosystem: p.ecosystem,
        package: p.name,
        version: p.version,
        advisories: list.slice(0, 10).map((a) => ({
          id: a.id,
          aliases: a.aliases,
          summary: a.summary,
          severity: a.severity,
        })),
        fixed: fixes,
      },
    })
  })
  return run
}
