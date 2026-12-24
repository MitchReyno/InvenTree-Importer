'use strict'

// Rewrites reference.json, the file times a run's speed is judged by, from CI runs' reports.
//
// Usage: node tooling/test-budgets/update-reference.cjs <package> <speed.json>...
//
// Each report is a job's `test-speed-*` artifact. Give several, slow and fast, of every job that
// runs the package. A run's times are divided by its speed under the present reference, so the new
// one keeps the budgets as strict as they are.

const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { percentile, runSpeedFactors } = require('./report.cjs')

const REFERENCE = join(__dirname, 'reference.json')
const BUDGETS = join(__dirname, 'budgets.json')
/** A quicker file's time says more of the machine's jitter than of its speed. */
const MINIMUM_SECONDS = 0.1

const inRepository = (file) => existsSync(join(__dirname, '../..', file))

/** The package's new reference from its files' times in each run. */
function nextReference(packageName, runs, runSpeed, reference, exists = inRepository) {
  const times = new Map()
  for (const files of runs) {
    const own = files.filter((file) => file.package === packageName)
    const factor = runSpeedFactors(own, runSpeed, reference, { fastest: 0 })[packageName]
    if (factor === undefined) {
      throw new Error(
        `a run has too few of ${packageName}'s reference files to tell its speed; use runs from before they were removed`,
      )
    }
    for (const { file, seconds } of own) {
      times.set(file, [...(times.get(file) ?? []), seconds / factor])
    }
  }
  const missing = Object.keys(reference[packageName]).filter(
    (file) => !times.has(file) && exists(file),
  )
  if (missing.length > 0) {
    throw new Error(
      `no run has ${missing.length} reference files, such as ${missing[0]}; give the reports of every job that runs ${packageName}`,
    )
  }
  return Object.fromEntries(
    [...times]
      .map(([file, seconds]) => [file, Number(percentile(seconds, 0.5).toFixed(3))])
      .filter(([, seconds]) => seconds >= MINIMUM_SECONDS)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  )
}

if (require.main === module) {
  const [packageName, ...reports] = process.argv.slice(2)
  if (reports.length === 0) {
    throw new Error('usage: update-reference.cjs <package> <speed.json>...')
  }
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
  const reference = json(REFERENCE)
  const runs = reports.map((path) => json(path).files)
  reference[packageName] = nextReference(packageName, runs, json(BUDGETS).runSpeed, reference)
  writeFileSync(REFERENCE, `${JSON.stringify(reference, null, 2)}\n`)
}

module.exports = { nextReference }
