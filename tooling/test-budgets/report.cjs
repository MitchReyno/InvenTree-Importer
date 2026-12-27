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

/**
 * How much slower this run is than the reference, per package, and never below `fastest`.
 *
 * Where `reference` holds the package's own files, each file is compared with its own time there
 * and the factor is the median of those ratios, so files added, removed or newly quick leave it
 * alone. Otherwise it is the median time of the files that take at least `minimumFileSeconds`,
 * over the package's `referenceMedianSeconds`. A package with fewer than `minimumFiles` files to
 * go by, or no reference, gets none. Where `kinds` names a package's kinds, only those files
 * count, so its other tiers' timings cannot loosen a budget.
 *
 * File budgets and scaled elapsed gates scale by it, so a slow runner does not fail what is slow
 * only because the whole run is. It cannot tell a slow runner from a change that slows most files:
 * only a gate's ceiling, or a gate that does not scale, catches that.
 */
// TODO(#689): a change that slows most files, or adds many quick intake files, moves the factor.
function runSpeedFactors(files, runSpeed = {}, reference = {}, { fastest = 1 } = {}) {
  const medians = runSpeed.referenceMedianSeconds ?? {}
  const minimumFileSeconds = runSpeed.minimumFileSeconds ?? 0
  const ratios = new Map()
  for (const file of files) {
    const own = reference[file.package]
    if (runSpeed.kinds?.[file.package]?.includes(file.kind) === false) {
      continue
    }
    const base = own ? own[file.file] : medians[file.package]
    if (base === undefined || (!own && file.seconds < minimumFileSeconds)) {
      continue
    }
    ratios.set(file.package, [...(ratios.get(file.package) ?? []), file.seconds / base])
  }

  return Object.fromEntries(
    [...ratios]
      .filter(([, values]) => values.length >= (runSpeed.minimumFiles ?? 1))
      .map(([pkg, values]) => [pkg, Math.max(fastest, percentile(values, 0.5))]),
  )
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

/** Evaluates files and gates against budgets; returns rows, violations and summaries. */
function evaluate(files, elapsed, budgets, allow, reference) {
  const violations = []
  const notices = []
  const enforced = new Set(budgets.enforced ?? [])
  const runSpeed = runSpeedFactors(files, budgets.runSpeed, reference)
  for (const packageName of new Set(files.map((file) => file.package))) {
    if (reference?.[packageName] && runSpeed[packageName] === undefined) {
      notices.push(
        `${packageName}: too few of its files are in reference.json to tell this run's speed, so its file budgets are not scaled`,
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
    const factor = runSpeed[file.package] ?? 1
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

  return { violations, notices, summary, runSpeed }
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
    lines.push('', '| Package | Run speed factor |', '| --- | --- |')
    for (const [pkg, factor] of factors) {
      lines.push(`| ${pkg} | ${factor.toFixed(2)} |`)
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
    const { files, elapsed, missing } = own
    absent.push(...missing.map((name) => `${job}: no report for \`${name}\``))
    // Each job had a runner of its own, so its speed is told from its own files alone.
    jobs.push({ job, files, elapsed, result: evaluate(files, elapsed, budgets, allow, reference) })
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

module.exports = { SUITES, evaluate, percentile, run, runSpeedFactors }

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
