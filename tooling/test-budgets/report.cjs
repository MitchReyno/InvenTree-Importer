'use strict'

// Test speed report: each file's time against its kind's budget, and each run's elapsed time
// against its gate. See TESTING.md, "Speed budgets".
//
// Usage:
//   node tooling/test-budgets/report.cjs
//     [--junit <package>=<junit.xml>]...        node:test reports; a file's time is its summed case time
//     [--vitest <package>=<report.json>]...     Vitest JSON reports. A Node package's file takes its
//                                               kind from its path, as its JUnit rows do
//     [--vitest-projects <package>=<list.json>] `vitest list --filesOnly --json`, for a package whose
//                                               kinds are its Vitest projects: the frontend
//     [--collection <list.json> --package <package>...]
//                                               every file the list gives a named package must have
//                                               a row in that package's report from its own runner;
//                                               the list is node-collection.cjs's
//     [--elapsed <gate>=<seconds>]...           a whole run, start to finish (import and setup included)
//     [--elapsed-file <elapsed.json>]           the same, as a { gate: seconds } file
//     [--budgets <budgets.json>] [--allow <allow.json>] [--reference <reference.json>]
//
// Prints Markdown for the job summary. Fails for an enforced budget a file or gate exceeds without
// an allow entry, and for a collected file of a named package that no report of its runner lists.

const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join, relative, sep } = require('node:path')

const ROOT = join(__dirname, '../..')
const DEFAULT_BUDGETS = join(__dirname, 'budgets.json')
const DEFAULT_ALLOW = join(__dirname, 'allow.json')
const DEFAULT_REFERENCE = join(__dirname, 'reference.json')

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

const {
  NODE_TEST,
  PROJECTS: NODE_PACKAGE_PROJECTS,
  VITEST,
} = require('../test-placement/node-projects.cjs')

const REPORT_NAME = { [VITEST]: 'Vitest', [NODE_TEST]: 'node:test JUnit' }

/** Whether a package's test files are placed by path, whichever runner runs them. */
function placedByPath(packageName) {
  return Object.hasOwn(NODE_PACKAGE_PROJECTS, packageName)
}

function repositoryPath(file) {
  const path = file.startsWith('/') ? relative(ROOT, file) : file
  return path.split(sep).join('/')
}

const { isPlaced, testKind } = require('../test-placement/test-kind.cjs')

/** The kind a Node package's test file names, or `unclassified` where the layout has no such place. */
function nodeTestKind(path) {
  const [packageName, ...rest] = path.split('/')
  const file = rest.join('/')
  if (!placedByPath(packageName) || !file.endsWith('.test.ts') || !isPlaced(file)) {
    return 'unclassified'
  }
  const kind = testKind(packageName, file)
  return kind === 'serial' ? 'functional' : kind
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
      runner: NODE_TEST,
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

/**
 * Per-file execution time from a package's Vitest JSON report. With a project list, a file's kind
 * is its project's; without one it is read from the file's path.
 */
function readVitest(report, packageName, projectList = null) {
  // The collection list's paths are relative to the package; the report's are absolute.
  const projects = new Map(
    (projectList ?? []).map(({ file, projectName }) => [
      repositoryPath(file.startsWith('/') ? file : join(ROOT, packageName, file)),
      projectName,
    ]),
  )
  return report.testResults.map((result) => {
    const path = repositoryPath(result.name)
    const tests = result.assertionResults.map((assertion) => ({
      name: assertion.fullName,
      seconds: (assertion.duration ?? 0) / 1000,
    }))
    const project = projects.get(path)
    const placement = projectList
      ? { project: project ?? 'unknown', kind: PROJECT_KIND[project] ?? 'unclassified' }
      : { kind: nodeTestKind(path) }
    return {
      file: path,
      package: packageName,
      runner: VITEST,
      ...placement,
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

/**
 * What the collection list expects of the named packages and the reports do not show: a package
 * with no collected file, a runner's report that was not read, and a collected file with no row
 * in its package's report from the runner that owns it.
 */
function unreportedFiles(collection, packages, files, reportsRead) {
  const reported = new Set(files.map((file) => `${file.package} ${file.runner} ${file.file}`))
  const problems = []
  for (const packageName of packages) {
    const collected = collection.filter((entry) => entry.package === packageName)
    if (collected.length === 0) {
      problems.push(`${packageName}: no file in the collection list`)
    }
    for (const runner of [VITEST, NODE_TEST]) {
      const owned = collected.filter((entry) => entry.runner === runner)
      if (owned.length > 0 && !reportsRead.has(`${packageName} ${runner}`)) {
        const count = `${owned.length} collected file${owned.length === 1 ? '' : 's'}`
        problems.push(`${packageName}: no ${REPORT_NAME[runner]} report, for ${count}`)
        continue
      }
      for (const entry of owned) {
        const path = `${packageName}/${entry.file}`
        if (!reported.has(`${packageName} ${runner} ${path}`)) {
          problems.push(`${path}: no row in ${packageName}’s ${REPORT_NAME[runner]} report`)
        }
      }
    }
  }
  return problems
}

function readCollection(path) {
  const collection = readJson(path)
  const valid =
    Array.isArray(collection) &&
    collection.every(
      (entry) =>
        typeof entry?.package === 'string' &&
        typeof entry.file === 'string' &&
        Object.hasOwn(REPORT_NAME, entry.runner),
    )
  if (!valid) {
    throw new Error(`${path} is not a list of { package, file, runner } entries`)
  }
  return collection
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
        `| ${gate} | ${formatSeconds(seconds)} | ${formatSeconds(elapsedLimit(gate, budgets, result.runSpeed ?? {}).seconds)} |`,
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
    ['Not in the reports (fails)', result.unreported ?? []],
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
    vitest: [],
    vitestProjects: {},
    packages: [],
    elapsed: {},
    budgets: DEFAULT_BUDGETS,
    allow: DEFAULT_ALLOW,
    reference: DEFAULT_REFERENCE,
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
      const [packageName, path] = labelled(value, '--vitest needs <package>=<report.json>')
      options.vitest.push({ packageName, path })
    } else if (flag === '--vitest-projects') {
      const [packageName, path] = labelled(value, '--vitest-projects needs <package>=<list.json>')
      options.vitestProjects[packageName] = path
    } else if (flag === '--collection') {
      options.collection = value
    } else if (flag === '--package') {
      options.packages.push(value)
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
    } else if (flag === '--reference') {
      options.reference = value
    } else if (flag === '--json') {
      options.json = value
    } else if (flag === '--title') {
      options.title = value
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }
  for (const { packageName } of options.vitest) {
    if (!placedByPath(packageName) && !options.vitestProjects[packageName]) {
      throw new Error(
        `--vitest ${packageName}=… needs --vitest-projects ${packageName}=…, to know each file’s project`,
      )
    }
  }
  if (options.packages.length > 0 && !options.collection) {
    throw new Error('--package needs --collection, the list of files each package runs')
  }
  if (options.collection && options.packages.length === 0) {
    throw new Error('--collection needs --package, for each package these reports cover')
  }
  return options
}

function labelled(value, usage) {
  const [label, path] = (value ?? '').split(/=(.*)/s)
  if (!label || !path) {
    throw new Error(usage)
  }
  return [label, path]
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
    ...options.vitest.map(({ path }) => path),
    ...Object.values(options.vitestProjects),
    options.elapsedFile,
  ]
    .filter(Boolean)
    .filter((path) => !existsSync(path))
  const reportsRead = new Set()
  for (const { packageName, path } of options.junit) {
    if (existsSync(path)) {
      files.push(...readJunit(readFileSync(path, 'utf8'), packageName))
      reportsRead.add(`${packageName} ${NODE_TEST}`)
    }
  }
  for (const { packageName, path } of options.vitest) {
    const projects = options.vitestProjects[packageName]
    if (existsSync(path) && (!projects || existsSync(projects))) {
      files.push(...readVitest(readJson(path), packageName, projects ? readJson(projects) : null))
      reportsRead.add(`${packageName} ${VITEST}`)
    }
  }
  const budgets = readJson(options.budgets)
  const allow = readJson(options.allow)
  const result = evaluate(files, options.elapsed, budgets, allow, readJson(options.reference))
  result.unreported = options.collection
    ? unreportedFiles(readCollection(options.collection), options.packages, files, reportsRead)
    : []
  const notes = missing.map((path) => `- Missing report: \`${path}\``)
  const text = markdown(files, options.elapsed, budgets, result, options.title)
  return {
    text: notes.length > 0 ? `${text}\n${notes.join('\n')}\n` : text,
    failed: result.violations.length > 0 || result.unreported.length > 0,
    // Every file and test, for the retained artifact; the summary shows only the slowest.
    data: {
      files,
      elapsed: options.elapsed,
      summary: result.summary,
      missing,
      unreported: result.unreported,
    },
    json: options.json,
  }
}

module.exports = {
  percentile,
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
