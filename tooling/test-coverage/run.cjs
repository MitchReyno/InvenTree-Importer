'use strict'

// `pnpm coverage`: makes the same measured test runs CI's test jobs make, for the chosen suites,
// then gathers their reports into `coverage/<suite>/<level>/lcov.info` and prints one table of
// totals. Every run happens even when an earlier one fails. See TESTING.md, "Coverage".
//
// Usage: node tooling/test-coverage/run.cjs [--summary-file <path>] [suite...]

const { spawnSync } = require('node:child_process')
const { appendFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')

const { collect, exitCode, renderSummary } = require('./collect.cjs')
const { COVERAGE_DIRECTORY } = require('./config.cjs')
const { MEASURED, SUITES, measuredLevels, partDirectory } = require('./runs.cjs')

const ROOT = join(__dirname, '../..')
const COVERAGE = join(ROOT, 'coverage')

const USAGE =
  'usage: pnpm coverage [--summary-file <path>] [suite...]\n' +
  `suites: ${Object.keys(SUITES).join(', ')}\n`

/** The chosen suites in table order, every suite when none is named, and the summary file. */
function parseArguments(argv) {
  const named = new Set()
  let summaryFile = null
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--summary-file') {
      summaryFile = argv[index + 1]
      index += 1
      if (!summaryFile || summaryFile.startsWith('-')) {
        throw new Error('--summary-file needs a path')
      }
    } else if (argument.startsWith('-')) {
      throw new Error(`unknown option ${argument}`)
    } else if (!Object.hasOwn(SUITES, argument)) {
      throw new Error(`unknown suite ${argument}`)
    } else {
      named.add(argument)
    }
  }
  const suites = Object.keys(SUITES).filter((suite) => named.size === 0 || named.has(suite))

  return { suites, summaryFile }
}

/** The pnpm arguments of one measured run: a package script, or one frontend project. */
function runArguments(suite, run) {
  const filter = ['--filter', SUITES[suite].package]
  if (run.script) {
    return [...filter, 'run', run.script]
  }

  const shard = run.shard ? [`--shard=${run.shard}`] : []

  return [...filter, 'exec', 'vitest', 'run', '--project', run.project, ...shard]
}

/** One measured run's environment: where its report goes, and a script's shard. */
function runEnvironment(suite, level, run, env = process.env) {
  return {
    ...env,
    [COVERAGE_DIRECTORY]: partDirectory(COVERAGE, suite, level, run.part),
    ...(run.script && run.shard ? { TEST_SHARD: run.shard } : {}),
  }
}

/** Makes one level's runs; true when every one passed. */
function runLevel(suite, level) {
  let passed = true
  for (const run of MEASURED[suite][level].runs) {
    const made = spawnSync('pnpm', runArguments(suite, run), {
      cwd: ROOT,
      env: runEnvironment(suite, level, run),
      stdio: 'inherit',
    })
    passed = passed && made.status === 0
  }

  return passed
}

function main(argv) {
  let options
  try {
    options = parseArguments(argv)
  } catch (error) {
    process.stderr.write(`coverage: ${error.message}\n${USAGE}`)
    return 2
  }
  const outcomes = new Map()
  for (const suite of options.suites) {
    // Reports left by an earlier run are not this run's.
    rmSync(join(COVERAGE, suite), { recursive: true, force: true })
    for (const { level } of measuredLevels([suite], { ci: false })) {
      outcomes.set(`${suite} ${level}`, runLevel(suite, level) ? 'passed' : 'failed')
    }
  }
  const outcomeOf = (suite, level) => outcomes.get(`${suite} ${level}`)
  const { results, suiteTotals } = collect(COVERAGE, options.suites, outcomeOf, { ci: false })
  const summary = renderSummary(results, suiteTotals)
  process.stdout.write(`\n${summary}\nReports: coverage/<suite>/<level>/lcov.info\n`)
  if (options.summaryFile) {
    appendFileSync(options.summaryFile, `${summary}\n`)
  }

  return exitCode(results, { failOnTests: true })
}

module.exports = { parseArguments, runArguments, runEnvironment }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
