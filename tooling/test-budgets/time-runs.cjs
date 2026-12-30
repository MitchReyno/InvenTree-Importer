'use strict'

// Times whole runs, start to finish, for the elapsed gates of the Node packages: JUnit times
// cases only, so import and startup cost spread across files shows only here. Runs each command
// in turn from the repository root, writes `{ elapsed: { gate: seconds }, failed: [gate] }` for
// `timings.cjs --elapsed-file`, and fails when any command fails. See TESTING.md, "Speed budgets".
//
// Usage: node tooling/test-budgets/time-runs.cjs <elapsed.json> <gate>=<command>...

const { spawnSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const ROOT = join(__dirname, '../..')

/** Splits `<gate>=<command>` at its first `=`, so a command may contain one. */
function parseRun(argument) {
  const split = argument.indexOf('=')
  if (split <= 0 || split === argument.length - 1) {
    throw new Error(`expected <gate>=<command>, got ${JSON.stringify(argument)}`)
  }

  return { gate: argument.slice(0, split), command: argument.slice(split + 1) }
}

/** Runs each command in turn; returns the elapsed seconds per gate and the failed gates. */
function timeRuns(runs, { cwd = ROOT, stdio = 'inherit' } = {}) {
  const elapsed = {}
  const failed = []
  for (const { gate, command } of runs) {
    if (Object.hasOwn(elapsed, gate)) {
      throw new Error(`gate ${gate} is named twice`)
    }
    const started = process.hrtime.bigint()
    const result = spawnSync(command, { cwd, shell: true, stdio })
    elapsed[gate] = Number(process.hrtime.bigint() - started) / 1e9
    if (result.status !== 0) {
      failed.push(gate)
    }
  }

  return { elapsed, failed }
}

function main(argv) {
  const [output, ...runArguments] = argv
  if (!output || runArguments.length === 0) {
    process.stderr.write('usage: time-runs.cjs <elapsed.json> <gate>=<command>...\n')
    return 2
  }
  const { elapsed, failed } = timeRuns(runArguments.map(parseRun))
  writeFileSync(output, `${JSON.stringify({ elapsed, failed }, null, 2)}\n`)
  for (const gate of failed) {
    process.stderr.write(`time-runs: ${gate} failed\n`)
  }

  return failed.length === 0 ? 0 : 1
}

module.exports = { parseRun, timeRuns }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
