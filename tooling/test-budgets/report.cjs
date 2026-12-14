'use strict'

// Test speed report: each file's time against its kind's budget, and each run's elapsed time
// against its gate. See TESTING.md, "Speed budgets".
//
// Usage:
//   node tooling/test-budgets/report.cjs
//     [--junit <package>=<junit.xml>]...        node:test reports; a file's time is its summed case time
//     [--vitest <report.json> --vitest-projects <list.json>]
//                                               Vitest JSON report and `vitest list --filesOnly --json`
//     [--elapsed <gate>=<seconds>]...           a whole run, start to finish (import and setup included)
//     [--elapsed-file <elapsed.json>]           the same, as a { gate: seconds } file
//     [--budgets <budgets.json>] [--allow <allow.json>]
//
// Prints Markdown for the job summary. Fails only for an enforced budget a file or gate exceeds
// without an allow entry.

const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')

const ROOT = join(__dirname, '../..')
const DEFAULT_BUDGETS = join(__dirname, 'budgets.json')
const DEFAULT_ALLOW = join(__dirname, 'allow.json')

const NODE_TEST_KINDS = new Set([
  'unit',
  'integration',
  'functional',
  'system',
  'policy',
  'contract',
])

// A Vitest project's kind. DOM unit tests are unit tests that need a document.
const PROJECT_KIND = {
  unit: 'unit',
  'unit-dom': 'unit',
  component: 'component',
  feature: 'feature',
  policy: 'policy',
  scripts: 'scripts',
}

const SLOWEST_SHOWN = 15

function repositoryPath(file) {
  const path = file.startsWith('/') ? relative(ROOT, file) : file
  return path.split(sep).join('/')
}

const { intakeKind } = require('../test-placement/intake-kind.cjs')
function nodeTestKind(path) {
  if (path.startsWith('intake-server/') && path.endsWith('.test.ts')) {
    const file = path.slice('intake-server/'.length)
    const [root, area, name, nested] = file.split('/')
    const reserved = [
      'unit',
      'policy',
      'integration',
      'functional',
      'system',
      'local',
      'pg',
      'process',
      'serial',
    ]
    if (root === 'src' || (root === 'tests' && name && !nested && !reserved.includes(area))) {
      const kind = intakeKind(file)
      return kind === 'serial' ? 'functional' : kind
    }
    return 'unclassified'
  }
  const match = path.match(/(?:^|\/)tests\/([^/]+)\//)
  return match && NODE_TEST_KINDS.has(match[1]) ? match[1] : 'unclassified'
}

// Node writes `>` unescaped inside attribute values, so a tag ends at the first `>` outside
// quotes, not the first `>`.
const TESTCASE = /<testcase\b((?:\s+[\w:.-]+="[^"]*")*)\s*\/?>/g
const ATTRIBUTE = /([\w:.-]+)="([^"]*)"/g
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

// TODO(#638): a literal reference written in a test name, such as `&#65;`, is decoded too.
function decodeXml(value) {
  return value.replace(
    /&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi,
    (entity, name, decimal, hex) => {
      if (name) {
        return ENTITIES[name.toLowerCase()]
      }
      const codePoint = decimal ? Number(decimal) : Number.parseInt(hex, 16)
      // Node writes a test name's text as it is, so an invalid reference stays as written.
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
    },
  )
}

function attributes(text) {
  const values = {}
  for (const [, name, value] of text.matchAll(ATTRIBUTE)) {
    values[name] = decodeXml(value)
  }
  return values
}

/** Per-file summed case time from a node:test JUnit report. Only leaf cases count. */
function readJunit(xml, packageName) {
  const files = new Map()
  for (const match of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(TESTCASE)) {
    const tag = attributes(match[1])
    const file = tag.file
    const seconds = Number(tag.time ?? 0)
    if (!file) {
      continue
    }
    const path = repositoryPath(file)
    const entry = files.get(path) ?? {
      file: path,
      package: packageName,
      kind: nodeTestKind(path),
      seconds: 0,
      tests: [],
    }
    entry.seconds += seconds
    entry.tests.push({ name: tag.name ?? null, seconds })
    files.set(path, entry)
  }
  return [...files.values()]
}

/** Per-file execution time from a Vitest JSON report; the list gives each file's project. */
function readVitest(report, projectList, frontend = 'frontend') {
  // The collection list's paths are relative to the frontend; the report's are absolute.
  const projects = new Map(
    projectList.map(({ file, projectName }) => [
      repositoryPath(file.startsWith('/') ? file : join(ROOT, frontend, file)),
      projectName,
    ]),
  )
  return report.testResults.map((result) => {
    const path = repositoryPath(result.name)
    const project = projects.get(path)
    const tests = result.assertionResults.map((assertion) => ({
      name: assertion.fullName,
      seconds: (assertion.duration ?? 0) / 1000,
    }))
    return {
      file: path,
      package: frontend,
      project: project ?? 'unknown',
      kind: PROJECT_KIND[project] ?? 'unclassified',
      // TODO(#639): a case that skips itself while running has no start time, so its work is left out.
      seconds: Math.max(0, (result.endTime - result.startTime) / 1000),
      tests,
    }
  })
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
 * How much slower this run is than the reference measurement, per package: the median time of the
 * package's files that take at least `minimumFileSeconds`, over its recorded reference median, and
 * never below 1. A package with fewer than `minimumFiles` such files, or no reference, gets 1.
 * File budgets scale by it, so a slow runner does not fail files that are slow only because the
 * whole run is; elapsed gates do not, so a slowdown across every file still fails its gate.
 */
function runSpeedFactors(files, runSpeed = {}) {
  const references = runSpeed.referenceMedianSeconds ?? {}
  const minimumFileSeconds = runSpeed.minimumFileSeconds ?? 0
  const minimumFiles = runSpeed.minimumFiles ?? 1
  const timed = new Map()
  for (const file of files) {
    if (file.seconds >= minimumFileSeconds) {
      timed.set(file.package, [...(timed.get(file.package) ?? []), file.seconds])
    }
  }
  const factors = {}
  for (const [pkg, seconds] of timed) {
    const reference = references[pkg]
    if (reference == null || seconds.length < minimumFiles) {
      continue
    }
    factors[pkg] = Math.max(1, percentile(seconds, 0.5) / reference)
  }

  return factors
}

/** Evaluates files and gates against budgets; returns rows, violations and summaries. */
function evaluate(files, elapsed, budgets, allow) {
  const violations = []
  const notices = []
  const enforced = new Set(budgets.enforced ?? [])
  const runSpeed = runSpeedFactors(files, budgets.runSpeed)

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
    const budget = budgets.elapsedSeconds?.[gate]
    if (budget != null && seconds > budget) {
      record(
        `elapsed:${gate}`,
        'elapsed',
        `${gate}: ${seconds.toFixed(2)} s elapsed over its gate of ${budget} s`,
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

function markdown(files, elapsed, budgets, result, title = 'Test speed') {
  const lines = [`## ${title}`, '']
  lines.push('| Kind | Files | p50 s | p95 s | Max s | Total s | 2×p95 s | Budget s |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const row of result.summary) {
    lines.push(
      `| ${row.kind} | ${row.files} | ${formatSeconds(row.p50)} | ${formatSeconds(row.p95)} | ${formatSeconds(row.max)} | ${formatSeconds(row.total)} | ${formatSeconds(row.suggested)} | ${formatSeconds(row.budget)} |`,
    )
  }
  const factors = Object.entries(result.runSpeed ?? {})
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
        `| ${gate} | ${formatSeconds(seconds)} | ${formatSeconds(budgets.elapsedSeconds?.[gate] ?? null)} |`,
      )
    }
  }
  lines.push(
    '',
    `Slowest ${SLOWEST_SHOWN} files:`,
    '',
    '| File | Kind | Seconds |',
    '| --- | --- | --- |',
  )
  for (const file of [...files].sort((a, b) => b.seconds - a.seconds).slice(0, SLOWEST_SHOWN)) {
    lines.push(`| \`${file.file}\` | ${file.kind} | ${formatSeconds(file.seconds)} |`)
  }
  lines.push('', `Every file's time, and each test's, is in the job's \`test-speed\` artifact.`)
  for (const [title, entries] of [
    ['Over budget (fails)', result.violations],
    ['Over budget (not failing)', result.notices],
  ]) {
    if (entries.length > 0) {
      lines.push('', `${title}:`, '', ...entries.map((entry) => `- ${entry}`))
    }
  }
  return `${lines.join('\n')}\n`
}

function parseArguments(argv) {
  const options = {
    junit: [],
    elapsed: {},
    budgets: DEFAULT_BUDGETS,
    allow: DEFAULT_ALLOW,
    title: 'Test speed',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    index += 1
    if (flag === '--junit') {
      const [packageName, path] = value.split(/=(.*)/s)
      options.junit.push({ packageName, path })
    } else if (flag === '--vitest') {
      options.vitest = value
    } else if (flag === '--vitest-projects') {
      options.vitestProjects = value
    } else if (flag === '--elapsed') {
      const [gate, seconds] = value.split(/=(?=[^=]*$)/)
      options.elapsed[gate] = Number(seconds)
    } else if (flag === '--elapsed-file') {
      options.elapsedFile = value
      if (existsSync(value)) {
        Object.assign(options.elapsed, JSON.parse(readFileSync(value, 'utf8')))
      }
    } else if (flag === '--budgets') {
      options.budgets = value
    } else if (flag === '--allow') {
      options.allow = value
    } else if (flag === '--json') {
      options.json = value
    } else if (flag === '--title') {
      options.title = value
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }
  if (options.vitest && !options.vitestProjects) {
    throw new Error('--vitest needs --vitest-projects, to know each file’s project')
  }
  return options
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function run(argv) {
  const options = parseArguments(argv)
  const files = []
  // A test step that failed before writing its report leaves nothing to read; say so.
  const missing = [
    ...options.junit.map(({ path }) => path),
    options.vitest,
    options.vitestProjects,
    options.elapsedFile,
  ]
    .filter(Boolean)
    .filter((path) => !existsSync(path))
  for (const { packageName, path } of options.junit) {
    if (existsSync(path)) {
      files.push(...readJunit(readFileSync(path, 'utf8'), packageName))
    }
  }
  if (options.vitest && existsSync(options.vitest) && existsSync(options.vitestProjects)) {
    files.push(...readVitest(readJson(options.vitest), readJson(options.vitestProjects)))
  }
  const budgets = readJson(options.budgets)
  const allow = readJson(options.allow)
  const result = evaluate(files, options.elapsed, budgets, allow)
  const notes = missing.map((path) => `- Missing report: \`${path}\``)
  const text = markdown(files, options.elapsed, budgets, result, options.title)
  return {
    text: notes.length > 0 ? `${text}\n${notes.join('\n')}\n` : text,
    failed: result.violations.length > 0,
    // Every file and test, for the retained artifact; the summary shows only the slowest.
    data: { files, elapsed: options.elapsed, summary: result.summary, missing },
    json: options.json,
  }
}

module.exports = {
  runSpeedFactors,
  evaluate,
  nodeTestKind,
  readJunit,
  readVitest,
  run,
}

if (require.main === module) {
  const { text, failed, data, json } = run(process.argv.slice(2))
  if (json) {
    writeFileSync(json, `${JSON.stringify(data, null, 2)}\n`)
  }
  process.stdout.write(text)
  if (failed) {
    process.exitCode = 1
  }
}
