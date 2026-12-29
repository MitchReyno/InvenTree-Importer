'use strict'

// The Test speed job's report: every test job's timings against the budgets, in one place.
// See docs/test-runners.md, "Speed budgets".
//
// Usage:
//   node tooling/test-budgets/report.cjs <directory> --suite <frontend|intake>...
//     [--budgets <budgets.json>] [--allow <allow.json>] [--reference <reference.json>]
//
// The directory holds the downloaded `test-speed-*` artifacts, each with the speed.json timings.cjs
// wrote. Each file names its artifact, because a lone artifact is downloaded without its directory.
// Prints Markdown for the job summary. Fails for an enforced budget a file, test or gate exceeds
// without an allow entry, and for timings a named suite's jobs did not leave, since nothing then
// shows that their budgets were met.

const { readFileSync, readdirSync } = require('node:fs')
const { basename, join } = require('node:path')

const DEFAULT_BUDGETS = join(__dirname, 'budgets.json')
const DEFAULT_ALLOW = join(__dirname, 'allow.json')
const DEFAULT_REFERENCE = join(__dirname, 'reference.json')

const SLOWEST_SHOWN = 15

/** Each suite's test jobs: the artifact that holds a job's timings, and the job's name. */
const SUITES = {
  frontend: {
    'test-speed-frontend': 'Frontend other',
    'test-speed-frontend-component': 'Frontend component',
  },
  intake: {
    'test-speed-intake-packages': 'Packages and tooling',
    'test-speed-intake-unit': 'Intake unit',
    'test-speed-intake-policy': 'Intake policy',
    'test-speed-intake-pg': 'Intake integration',
    'test-speed-intake-functional': 'Intake functional',
  },
}

function percentile(values, fraction) {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)
  return sorted[Math.max(0, index)]
}

function allowedFor(allow, file) {
  return allow.find((entry) => entry.file === file) ?? null
}

/** The speed group a file is in: its package, then its Vitest project if it has one, or its kind. */
function speedGroup(file) {
  return `${file.package} ${file.project ?? file.kind}`
}

/** Whether a file's time is of finished work. A failed or wholly skipped file may stop at once. */
function finished(file) {
  return !file.failed && file.seconds > 0
}

/** Whether every run of a job finished: it left every report and file, and failed none. */
function everyRunFinished({ files, missing = [], unreported = [] }) {
  return missing.length + unreported.length === 0 && !files.some((file) => file.failed)
}

/**
 * How many times slower than the reference each group ran, for the groups with enough to go by.
 *
 * A group with reference times for its files is the median of each file's time over its own there,
 * so new files do not count and a few that change speed or go move it little. One with a single
 * number is a whole run's elapsed time over that number, which start-up dominates in a run of a few
 * quick tests.
 *
 * Only finished work tells a speed: a file must have passed, and a whole run counts only in a job
 * that left every report and file, and failed none.
 */
function groupSpeeds(groups, timings, reference, minimumFiles) {
  const speeds = {}
  const { files, elapsed = {} } = timings
  const wholeRunsCount = everyRunFinished(timings)
  for (const group of groups) {
    const base = reference[group]
    if (typeof base === 'number') {
      if (wholeRunsCount && elapsed[group] !== undefined) {
        speeds[group] = elapsed[group] / base
      }
      continue
    }
    const ratios = files
      .filter(finished)
      .filter((file) => speedGroup(file) === group && base?.[file.file] !== undefined)
      .map((file) => file.seconds / base[file.file])
    if (ratios.length >= minimumFiles) {
      speeds[group] = percentile(ratios, 0.5)
    }
  }
  return speeds
}

/**
 * How much slower this run is than the reference, per package: its slowest-changing group.
 *
 * A slow runner slows every group; a change that slows some leaves the others where they were, so
 * the lowest of those bounds how far the slowed one can loosen its own limits. The groups come from
 * `runSpeed.groups`, and those another job runs are left out. A package none of whose groups can be
 * measured has no factor.
 */
// TODO(#689): the intake unit and component jobs run one group each, so a change that slows most of it reads as a slow runner.
function runSpeedFactors(timings, runSpeed = {}, reference = {}) {
  const factors = {}
  const groups = {}
  for (const [packageName, names] of Object.entries(runSpeed.groups ?? {})) {
    const speeds = groupSpeeds(names, timings, reference, runSpeed.minimumFiles ?? 1)
    if (Object.keys(speeds).length > 0) {
      factors[packageName] = Math.min(...Object.values(speeds))
      groups[packageName] = speeds
    }
  }
  return { factors, groups }
}

/**
 * A gate's limit in this run, and how to describe it. A plain number is the limit on any runner.
 * `{ atReferenceSpeed, ceiling }` scales with the speed of the gate's package, its name's first
 * word, up to the ceiling. Where that speed is unknown only the ceiling can be applied.
 */
function elapsedLimit(gate, budgets, runSpeed) {
  const limit = budgets.elapsedSeconds?.[gate]
  if (limit == null || typeof limit === 'number') {
    return { seconds: limit ?? null, label: `gate of ${limit} s` }
  }
  const factor = runSpeed[gate.split(' ')[0]]
  const scaled = limit.atReferenceSpeed * (factor ?? Infinity)
  if (scaled >= limit.ceiling) {
    return {
      seconds: limit.ceiling,
      label: `ceiling of ${limit.ceiling} s`,
      speedUnknown: factor === undefined,
    }
  }
  return {
    seconds: scaled,
    label: `gate of ${limit.atReferenceSpeed} s × ${factor.toFixed(2)} for this run's speed`,
  }
}

/**
 * Evaluates files and gates against budgets; returns rows, violations and summaries. `absent`
 * holds the job's `missing` reports and `unreported` files, when it has any.
 */
function evaluate(files, elapsed, budgets, allow, reference, absent = {}) {
  const violations = []
  const notices = []
  const enforced = new Set(budgets.enforced ?? [])
  const { factors: runSpeed, groups: speedGroups } = runSpeedFactors(
    { files, elapsed, ...absent },
    budgets.runSpeed,
    reference,
  )
  for (const packageName of Object.keys(budgets.runSpeed?.groups ?? {})) {
    const hasBudget = files.some(
      (file) => file.package === packageName && budgets.perFileSeconds?.[file.kind] != null,
    )
    if (hasBudget && runSpeed[packageName] === undefined) {
      notices.push(
        `${packageName}: too few files that finished are in reference.json to tell this run's speed, so its file budgets are not scaled`,
      )
    }
  }

  function record(target, kind, message, enforcedHere) {
    const exception = allowedFor(allow, target)
    if (enforcedHere && !exception) {
      violations.push(message)
    } else {
      notices.push(
        exception ? `${message} (allowed, #${exception.issue})` : `${message} (report only)`,
      )
    }
  }

  for (const file of files) {
    const budget = budgets.perFileSeconds?.[file.kind]
    // A fast run never tightens a file's budget.
    const factor = Math.max(1, runSpeed[file.package] ?? 1)
    if (budget != null && file.seconds > budget * factor) {
      const scaled = factor > 1 ? ` × ${factor.toFixed(2)} for this run's speed` : ''
      record(
        file.file,
        file.kind,
        `${file.file}: ${file.seconds.toFixed(2)} s over the ${file.kind} budget of ${budget} s${scaled}`,
        enforced.has(`file:${file.kind}`) || enforced.has(`file:${file.package}:${file.kind}`),
      )
    }
    const testBudget = budgets.perTestSeconds?.[file.kind]
    if (testBudget != null) {
      for (const test of file.tests) {
        if (test.seconds > testBudget) {
          record(
            file.file,
            file.kind,
            `${file.file} > ${test.name}: ${test.seconds.toFixed(2)} s over the ${file.kind} per-test budget of ${testBudget} s`,
            enforced.has(`test:${file.kind}`),
          )
        }
      }
    }
  }

  for (const [gate, seconds] of Object.entries(elapsed)) {
    const limit = elapsedLimit(gate, budgets, runSpeed)
    if (limit.speedUnknown) {
      notices.push(`${gate}: this run's speed is unknown, so only its ${limit.label} applies`)
    }
    if (limit.seconds != null && seconds > limit.seconds) {
      record(
        `elapsed:${gate}`,
        'elapsed',
        `${gate}: ${seconds.toFixed(2)} s elapsed over its ${limit.label}`,
        enforced.has(`elapsed:${gate}`),
      )
    }
  }

  const kinds = new Map()
  for (const file of files) {
    kinds.set(file.kind, [...(kinds.get(file.kind) ?? []), file.seconds])
  }
  const summary = [...kinds.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, seconds]) => {
      const p95 = percentile(seconds, 0.95)
      return {
        kind,
        files: seconds.length,
        p50: percentile(seconds, 0.5),
        p95,
        max: Math.max(...seconds),
        total: seconds.reduce((sum, value) => sum + value, 0),
        suggested: 2 * p95,
        budget: budgets.perFileSeconds?.[kind] ?? null,
      }
    })

  return { violations, notices, summary, runSpeed, speedGroups }
}

function formatSeconds(value) {
  return value == null ? '–' : value.toFixed(2)
}

function list(title, entries) {
  return entries.length > 0 ? ['', `${title}:`, '', ...entries.map((entry) => `- ${entry}`)] : []
}

/** One job's section: its kinds, run speed, elapsed gates and slowest files. */
function jobSection({ job, files, elapsed, result }, budgets) {
  const lines = ['', `### ${job}`, '']
  lines.push('| Kind | Files | p50 s | p95 s | Max s | Total s | 2×p95 s | Budget s |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const row of result.summary) {
    lines.push(
      `| ${row.kind} | ${row.files} | ${formatSeconds(row.p50)} | ${formatSeconds(row.p95)} | ${formatSeconds(row.max)} | ${formatSeconds(row.total)} | ${formatSeconds(row.suggested)} | ${formatSeconds(row.budget)} |`,
    )
  }
  const factors = Object.entries(result.runSpeed)
  if (factors.length > 0) {
    lines.push('', '| Package | Run speed factor | Lowest of |', '| --- | --- | --- |')
    for (const [pkg, factor] of factors) {
      const measured = Object.entries(result.speedGroups[pkg]).map(
        ([group, speed]) => `${group} ${speed.toFixed(2)}`,
      )
      lines.push(`| ${pkg} | ${factor.toFixed(2)} | ${measured.join(', ')} |`)
    }
  }
  const gates = Object.entries(elapsed)
  if (gates.length > 0) {
    lines.push('', '| Elapsed gate | Seconds | Gate s |', '| --- | --- | --- |')
    for (const [gate, seconds] of gates) {
      lines.push(
        `| ${gate} | ${formatSeconds(seconds)} | ${formatSeconds(elapsedLimit(gate, budgets, result.runSpeed ?? {}).seconds)} |`,
      )
    }
  }
  const slowest = [...files].sort((a, b) => b.seconds - a.seconds).slice(0, SLOWEST_SHOWN)
  lines.push('', `Slowest ${slowest.length} files:`, '')
  lines.push('| File | Kind | Seconds |', '| --- | --- | --- |')
  for (const file of slowest) {
    lines.push(`| \`${file.file}\` | ${file.kind} | ${formatSeconds(file.seconds)} |`)
  }
  return lines
}

function verdict(violations, absent) {
  if (violations.length === 0 && absent.length === 0) {
    return 'Every enforced budget was met.'
  }
  const parts = []
  if (violations.length > 0) {
    parts.push(`${violations.length} over an enforced budget`)
  }
  if (absent.length > 0) {
    parts.push(`${absent.length} with no timings`)
  }
  return `**${parts.join(', ')}.**`
}

function parseArguments(argv) {
  const [directory, ...flags] = argv
  const options = {
    directory,
    suites: [],
    budgets: DEFAULT_BUDGETS,
    allow: DEFAULT_ALLOW,
    reference: DEFAULT_REFERENCE,
  }
  for (let index = 0; index < flags.length; index += 2) {
    const name = flags[index].replace(/^--/, '')
    const value = flags[index + 1]
    if (name === 'suite') {
      if (!Object.hasOwn(SUITES, value ?? '')) {
        throw new Error(`unknown suite: ${value}`)
      }
      options.suites.push(value)
    } else if (['budgets', 'allow', 'reference'].includes(name) && value) {
      options[name] = value
    } else {
      throw new Error(`unknown argument: ${flags[index]}`)
    }
  }
  if (!directory || directory.startsWith('--') || options.suites.length === 0) {
    throw new Error('usage: report.cjs <directory> --suite <frontend|intake>...')
  }
  return options
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Every readable speed.json at or below the directory, by the artifact it names. */
function readTimings(directory) {
  const timings = new Map()
  let entries = []
  try {
    entries = readdirSync(directory, { recursive: true })
  } catch (error) {
    // Nothing was downloaded, so no job left timings.
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
  for (const entry of entries.filter((path) => basename(path) === 'speed.json')) {
    try {
      const job = readJson(join(directory, entry))
      timings.set(job.artifact, job)
    } catch (error) {
      // A download may be cut short. The job then shows as having no timings.
      if (!(error instanceof SyntaxError)) {
        throw error
      }
      console.error(`test speed: ${entry} could not be read: ${error.message}`)
    }
  }
  return timings
}

function run(argv) {
  const options = parseArguments(argv)
  const budgets = readJson(options.budgets)
  const allow = readJson(options.allow)
  const reference = readJson(options.reference)
  const timings = readTimings(options.directory)
  const jobs = []
  const absent = []
  for (const [artifact, job] of options.suites.flatMap((suite) => Object.entries(SUITES[suite]))) {
    const own = timings.get(artifact)
    if (!own) {
      absent.push(`${job}: no timings could be read; see that job for why`)
      continue
    }
    const { files, elapsed, missing, unreported } = own
    absent.push(...missing.map((name) => `${job}: no report for \`${name}\``))
    // Each job had a runner of its own, so its speed is told from its own files alone.
    jobs.push({
      job,
      files,
      elapsed,
      result: evaluate(files, elapsed, budgets, allow, reference, { missing, unreported }),
    })
  }
  const violations = jobs.flatMap(({ result }) => result.violations)
  const lines = [
    '## Test speed',
    '',
    verdict(violations, absent),
    ...list('Over budget (fails)', violations),
    ...list('No timings (fails)', absent),
    ...list(
      'Over budget (not failing)',
      jobs.flatMap(({ result }) => result.notices),
    ),
    ...jobs.flatMap((job) => jobSection(job, budgets)),
    '',
    "Every file's time, and each test's, is in each test job's `test-speed-*` artifact.",
  ]
  return { text: `${lines.join('\n')}\n`, violations, absent }
}

module.exports = {
  SUITES,
  evaluate,
  everyRunFinished,
  finished,
  percentile,
  run,
  runSpeedFactors,
  speedGroup,
}

if (require.main === module) {
  const { text, violations, absent } = run(process.argv.slice(2))
  process.stdout.write(text)
  // The summary takes stdout, so the job's log names each problem too.
  for (const problem of [...violations, ...absent]) {
    console.error(`test speed: ${problem}`)
  }
  if (violations.length > 0 || absent.length > 0) {
    process.exitCode = 1
  }
}
