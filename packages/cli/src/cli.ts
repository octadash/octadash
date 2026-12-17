import { createInterface } from 'node:readline/promises'
import { run } from './run'

const ask = process.stdin.isTTY
  ? async (question: string) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      const answer = await rl.question(`${question} Type yes to go on: `)
      rl.close()
      return answer.trim().toLowerCase() === 'yes'
    }
  : null

process.exitCode = await run(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
  cwd: process.cwd(),
  ask,
})
