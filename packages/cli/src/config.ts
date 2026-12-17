import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse, stringify } from 'yaml'

/** Looked for in this order when no --file is given. */
export const CONFIG_FILES = ['octadash.yml', 'octadash.yaml', 'octadash.json']

export function findConfig(given: string | undefined, cwd = process.cwd()): string {
  if (given) return resolve(cwd, given)
  const found = CONFIG_FILES.map((name) => resolve(cwd, name)).find((path) => existsSync(path))
  if (!found) {
    throw new Error(
      `No ${CONFIG_FILES.join(', ')} here. Run "npx octadash pull" to write one from what exists, or pass --file.`,
    )
  }
  return found
}

/**
 * The file as the API takes it. YAML (a superset of JSON) for .yml and
 * .yaml, JSON for .json. `${NAME}` is replaced by the environment variable
 * NAME, so one file can serve several installs; a missing one is an error.
 */
export function parseConfig(
  text: string,
  path: string,
  env: Record<string, string | undefined> = process.env,
): unknown {
  const filled = text.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_match, name: string) => {
    const value = env[name]
    if (value === undefined) throw new Error(`${path}: \${${name}} is not set in the environment.`)
    return value
  })
  try {
    return path.endsWith('.json') ? JSON.parse(filled) : parse(filled)
  } catch (err) {
    throw new Error(
      `${path} is not valid ${path.endsWith('.json') ? 'JSON' : 'YAML'}: ${(err as Error).message}`,
    )
  }
}

export function readConfig(
  path: string,
  env: Record<string, string | undefined> = process.env,
): unknown {
  return parseConfig(readFileSync(path, 'utf8'), path, env)
}

const HEADER = `# Octadash configuration: products, monitors, alert rules and channel settings.
# "npx octadash plan" shows what would change; "npx octadash apply" changes it.
# A field left out keeps its current value. Channel secrets stay in the panel.
# https://docs.octadash.com/use/config-as-code
`

/** What "pull" writes: the API's document, as YAML or JSON. */
export function formatConfig(doc: unknown, path: string): string {
  if (path.endsWith('.json')) return `${JSON.stringify(doc, null, 2)}\n`
  return `${HEADER}\n${stringify(doc, { lineWidth: 0 })}`
}
