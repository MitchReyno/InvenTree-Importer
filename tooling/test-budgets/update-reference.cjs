'use strict'

// Rewrites a package's part of reference.json, the times a run's speed is judged by, from CI runs'
// reports.
//
// Usage: node tooling/test-budgets/update-reference.cjs <package> <speed.json>...
//
// Each report is a job's `test-speed-*` artifact, from a job whose tests passed. Give several, slow
// and fast, of every job that runs the package's speed groups. A run's times are divided by its
// speed under the present reference, so the new one is at about the same scale: a group that
// changed no longer sets the limits of the others.

const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { finished, percentile, runSpeedFactors, speedGroup } = require('./report.cjs')

const REFERENCE = join(__dirname, 'reference.json')
const BUDGETS = join(__dirname, 'budgets.json')
/**
 * A quicker file's time says more of the machine's jitter than of its speed. One already in the
 * reference stays, so a change that makes a group quicker does not leave it too few files.
 */
const MINIMUM_SECONDS = 0.1

const inRepository = (file) => existsSync(join(__dirname, '../..', file))

function median(values) {
  // Never 0, which no run can be compared with.
  return Math.max(0.001, Number(percentile(values, 0.5).toFixed(3)))
}

/**
 * A run's times by group and file, and by group alone for a whole run's, at the reference's speed.
 * The run's speed is the median of its groups, not the lowest: one group that has become slower or
 * quicker then takes a new reference, and the others about keep theirs.
 */
function timesAtReferenceSpeed(run, packageName, runSpeed, reference) {
  const unfinished = [...(run.failedRuns ?? []), ...(run.missing ?? [])]
  if (unfinished.length > 0) {
    throw new Error(`a run did not finish ${unfinished[0]}; use runs that passed`)
  }
  const speeds = runSpeedFactors(run, runSpeed, reference).groups[packageName]
  const groups = runSpeed.groups[packageName]
  // Without every group the job ran, one that changed could pass for the runner's speed.
  const ran = new Set([...run.files.map(speedGroup), ...Object.keys(run.elapsed ?? {})])
  const unmeasured = groups.filter((group) => ran.has(group) && speeds?.[group] === undefined)
  if (speeds === undefined || unmeasured.length > 0) {
    throw new Error(
      `a run has too few of ${unmeasured[0] ?? packageName}'s reference times to tell its speed; use runs from before they were removed or skipped`,
    )
  }
  const speed = percentile(Object.values(speeds), 0.5)
  return {
    files: run.files
      .filter((file) => finished(file) && groups.includes(speedGroup(file)))
      .map((file) => ({ group: speedGroup(file), file: file.file, seconds: file.seconds / speed })),
    elapsed: groups
      .filter((group) => typeof reference[group] === 'number' && speeds[group] !== undefined)
      .map((group) => ({ group, seconds: run.elapsed[group] / speed })),
  }
}

/** The reference with the package's groups measured again from each run's timings. */
function nextReference(packageName, runs, runSpeed, reference, exists = inRepository) {
  const groups = runSpeed.groups[packageName]
  if (groups === undefined) {
    throw new Error(`${packageName} has no speed groups in budgets.json`)
  }
  const measured = runs.map((run) => timesAtReferenceSpeed(run, packageName, runSpeed, reference))
  const reportedGroup = new Map(
    runs.flatMap((run) => run.files.map((file) => [file.file, speedGroup(file)])),
  )
  const next = { ...reference }
  for (const group of groups) {
    if (typeof reference[group] === 'number') {
      const seconds = measured.flatMap((run) => run.elapsed).filter((row) => row.group === group)
      if (seconds.length === 0) {
        throw new Error(
          `no run has ${group}'s elapsed time; give the reports of the job that runs it`,
        )
      }
      next[group] = median(seconds.map((row) => row.seconds))
      continue
    }
    const times = new Map()
    for (const { file, seconds } of measured
      .flatMap((run) => run.files)
      .filter((row) => row.group === group)) {
      times.set(file, [...(times.get(file) ?? []), seconds])
    }
    const missing = Object.keys(reference[group]).filter(
      (file) => !reportedGroup.has(file) && exists(file),
    )
    if (missing.length > 0) {
      throw new Error(
        `no run has ${missing.length} reference files of ${group}, such as ${missing[0]}; give the reports of every job that runs ${packageName}'s groups`,
      )
    }
    // A file that skipped every case in every run keeps the time it had.
    const unfinished = Object.entries(reference[group]).filter(
      ([file]) => reportedGroup.get(file) === group && !times.has(file),
    )
    next[group] = Object.fromEntries(
      [...times]
        .map(([file, seconds]) => [file, median(seconds)])
        .concat(unfinished)
        .filter(
          ([file, seconds]) => seconds >= MINIMUM_SECONDS || reference[group][file] !== undefined,
        )
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    )
  }
  return next
}

if (require.main === module) {
  const [packageName, ...reports] = process.argv.slice(2)
  if (reports.length === 0) {
    throw new Error('usage: update-reference.cjs <package> <speed.json>...')
  }
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
  const next = nextReference(
    packageName,
    reports.map(json),
    json(BUDGETS).runSpeed,
    json(REFERENCE),
  )
  writeFileSync(REFERENCE, `${JSON.stringify(next, null, 2)}\n`)
}

module.exports = { nextReference }
