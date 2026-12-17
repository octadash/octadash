import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { apiFor } from './api'
import { findConfig, formatConfig, readConfig } from './config'

export interface Io {
  out(line: string): void
  err(line: string): void
  env: Record<string, string | undefined>
  cwd: string
  /** Asks a yes or no question; null when there is no one to ask (CI). */
  ask: ((question: string) => Promise<boolean>) | null
  fetch?: typeof fetch
}

interface Change {
  summary: string
  action: string
}
interface PlanAnswer {
  changes: Change[]
  errors: string[]
  /** Changes this token may not make. Older installs leave it out. */
  refused?: string[]
}
type ApplyAnswer =
  | (PlanAnswer & { applied: false })
  | { applied: true; done: string[] }
  | {
      applied: 'partly' | false
      done: string[]
      failed: { summary: string; error: string }
      left: string[]
    }

const HELP = `octadash ${pkg.version}: monitoring as code for Octadash

Usage
  npx octadash pull     Write octadash.yml from what exists now
  npx octadash plan     Show what the file would change
  npx octadash apply    Show the plan, then make the changes

Options
  -f, --file <path>     The file (default: octadash.yml, octadash.yaml or octadash.json)
      --prune           Also delete monitors, and reset product rules, of the
                        products in the file that the file does not list
  -y, --yes             apply without asking (for CI)
      --exit-code       plan: exit 2 when there are changes, 0 when none
      --product <name>  pull: only this product
      --force           pull: overwrite the file
      --json            Print the API's answer as JSON
  -h, --help            This help
  -v, --version         The version

Environment
  OCTADASH_URL          The address of your panel, such as https://octadash.example.com
  OCTADASH_TOKEN        A token from Octadash settings > AI apps > Manual token (advanced).
                        plan and pull need read access to products, monitors and
                        alerts; apply also needs to change them.

Docs: https://docs.octadash.com/use/config-as-code`

export async function run(argv: string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (err) {
    io.err((err as Error).message)
    io.err('Run "npx octadash --help" for the options.')
    return 1
  }
  const { values, positionals } = parsed
  const command = positionals[0]
  if (values.version) {
    io.out(pkg.version)
    return 0
  }
  if (values.help || !command || command === 'help') {
    io.out(HELP)
    return command || values.help ? 0 : 1
  }
  if (!['pull', 'plan', 'apply'].includes(command)) {
    io.err(`Unknown command "${command}". Commands: pull, plan, apply.`)
    return 1
  }

  try {
    const api = apiFor(io.env.OCTADASH_URL, io.env.OCTADASH_TOKEN, io.fetch)

    if (command === 'pull') {
      const path = values.file ? resolve(io.cwd, values.file) : resolve(io.cwd, 'octadash.yml')
      if (existsSync(path) && !values.force) {
        io.err(`${path} exists. Pass --force to overwrite it.`)
        return 1
      }
      const doc = await api.call('export_config', values.product ? { product: values.product } : {})
      writeFileSync(path, formatConfig(doc, path))
      io.out(`Wrote ${path}.`)
      return 0
    }

    const path = findConfig(values.file, io.cwd)
    const config = readConfig(path, io.env)
    const prune = Boolean(values.prune)
    const plan = await api.call<PlanAnswer>('plan_config', { config, prune })
    if (values.json && command === 'plan') {
      io.out(JSON.stringify(plan, null, 2))
    } else {
      printPlan(plan, io)
    }
    if (plan.errors.length > 0) return 1
    if (command === 'plan') return values['exit-code'] && plan.changes.length > 0 ? 2 : 0
    if (plan.changes.length === 0) return 0
    if (plan.refused?.length) {
      io.err(
        'Not applied: this token can plan but not make these changes. Use a token that may change them.',
      )
      return 1
    }

    const deletes = plan.changes.filter((c) => c.action === 'delete').length
    if (!values.yes) {
      if (!io.ask) {
        io.err('Not applied: pass --yes to apply without asking (in CI).')
        return 1
      }
      const question = `Apply ${count(plan.changes.length, 'change')}${deletes ? `, ${deletes} of them deleting monitors (this cannot be undone)` : ''}?`
      if (!(await io.ask(question))) {
        io.out('Nothing changed.')
        return 0
      }
    }
    const answer = await api.call<ApplyAnswer>('apply_config', { config, prune })
    if (values.json) {
      io.out(JSON.stringify(answer, null, 2))
    } else if ('failed' in answer) {
      for (const line of answer.done) io.out(`done  ${line}`)
      io.err(`failed ${answer.failed.summary}: ${answer.failed.error}`)
      for (const line of answer.left) io.err(`left  ${line}`)
    } else if (answer.applied === true) {
      io.out(`Applied ${count(answer.done.length, 'change')}.`)
    } else {
      // Something changed between the plan and the apply.
      printPlan(answer, io)
    }
    return answer.applied === true ? 0 : 1
  } catch (err) {
    io.err((err as Error).message)
    return 1
  }
}

const OPTIONS = {
  file: { type: 'string', short: 'f' },
  prune: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  'exit-code': { type: 'boolean' },
  product: { type: 'string' },
  force: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function printPlan(plan: PlanAnswer, io: Io) {
  for (const error of plan.errors) io.err(`error: ${error}`)
  if (plan.errors.length > 0) {
    io.err(
      `Nothing can be applied until ${plan.errors.length === 1 ? 'this is' : 'these are'} fixed.`,
    )
    return
  }
  if (plan.changes.length === 0) {
    io.out('No changes: Octadash already matches the file.')
    return
  }
  for (const change of plan.changes) io.out(change.summary)
  for (const line of plan.refused ?? []) io.err(`note: ${line}`)
  const by = (action: string) => plan.changes.filter((c) => c.action === action).length
  io.out(
    `\n${count(plan.changes.length, 'change')}: ${by('create')} to create, ${by('update')} to update, ${by('delete')} to delete, ${by('reset')} to reset.`,
  )
}
