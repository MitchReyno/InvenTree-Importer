'use strict'

// Test timings: every file's and test's time in one CI job, read from its runners' reports. It
// judges no time; report.cjs does that for every job at once. See docs/test-runners.md, "Speed budgets".
//
// Usage:
//   node tooling/test-budgets/timings.cjs <speed.json> --artifact <name>
//                                               the artifact the job keeps this file in, by which
//                                               report.cjs knows the job
//     [--junit <package>=<junit.xml>]...        node:test reports; a file's time is its summed case time
//     [--vitest <package>=<report.json>]...     Vitest JSON reports. A Node package's file takes its
//                                               kind from its path, as its JUnit rows do
//     [--vitest-projects <package>=<list.json>] `vitest list --filesOnly --json`, for a package whose
//                                               kinds are its Vitest projects: the frontend
//     [--collection <list.json> --package <package>...]
//                                               every file the list gives a named package must have
//                                               a row in that package's report from its own runner;
//                                               the list is node-collection.cjs's
//     [--elsewhere <package>=<project>]...      a collected project that another job runs this time
//     [--elapsed-file <elapsed.json>]...        whole runs, start to finish, as
//                                               { elapsed: { gate: seconds }, failed: [gate] }.
//                                               A gate in several files is a run split into shards,
//                                               and takes their times together
//
// Fails only for a collected file of a named package that no report of its runner lists.

const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, dirname, join, relative, sep } = require('node:path')

const ROOT = join(__dirname, '../..')

// A Vitest project's kind. DOM unit tests are unit tests that need a document.
const PROJECT_KIND = {
  unit: 'unit',
  'unit-dom': 'unit',
  component: 'component',
  feature: 'feature',
  policy: 'policy',
  scripts: 'scripts',
}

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

/**
 * Per-file summed case time from a node:test JUnit report. Only leaf cases count. A file with a
 * failed case is marked `failed`, as in readVitest, because its time may be cut short.
 */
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
    if (tag.failure !== undefined) {
      entry.failed = true
    }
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
      ...(result.status === 'failed' && { failed: true }),
    }
  })
}

/**
 * What the collection list expects of the named packages and the reports do not show: a package
 * with no collected file, a runner's report that was not read, and a collected file with no row
 * in its package's report from the runner that owns it.
 */
function unreportedFiles(collection, packages, files, reportsRead, elsewhere = []) {
  const reported = new Set(files.map((file) => `${file.package} ${file.runner} ${file.file}`))
  const problems = []
  for (const packageName of packages) {
    const collected = collection.filter(
      (entry) =>
        entry.package === packageName &&
        !elsewhere.some((run) => run.packageName === packageName && run.project === entry.project),
    )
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

function parseArguments(argv) {
  const [output, ...flags] = argv
  if (!output || output.startsWith('--')) {
    throw new Error('usage: timings.cjs <speed.json> --artifact <name> [<report flag>...]')
  }
  const options = {
    output,
    junit: [],
    vitest: [],
    vitestProjects: {},
    packages: [],
    elsewhere: [],
    elapsedFiles: [],
  }
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index]
    const value = flags[index + 1]
    if (flag === '--junit') {
      const [packageName, path] = labelled(value, '--junit needs <package>=<junit.xml>')
      options.junit.push({ packageName, path })
    } else if (flag === '--vitest') {
      const [packageName, path] = labelled(value, '--vitest needs <package>=<report.json>')
      options.vitest.push({ packageName, path })
    } else if (flag === '--vitest-projects') {
      const [packageName, path] = labelled(value, '--vitest-projects needs <package>=<list.json>')
      options.vitestProjects[packageName] = path
    } else if (flag === '--collection') {
      options.collection = value
    } else if (flag === '--artifact') {
      options.artifact = value
    } else if (flag === '--package') {
      options.packages.push(value)
    } else if (flag === '--elsewhere') {
      const [packageName, project] = labelled(value, '--elsewhere needs <package>=<project>')
      options.elsewhere.push({ packageName, project })
    } else if (flag === '--elapsed-file') {
      options.elapsedFiles.push(value)
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }
  if (!options.artifact) {
    throw new Error('--artifact is needed: the report knows each job by it')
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

/** A report's directory and name, which tell one shard's from another's without the runner's path. */
function reportName(path) {
  return `${basename(dirname(path))}/${basename(path)}`
}

/** The projects that were timed and yet have no file in the reports: their run ended without one. */
function projectsWithoutReport(packageName, projectList, files, elapsed) {
  const listed = new Set(projectList.map(({ projectName }) => projectName))
  const reported = new Set(files.map((file) => `${file.package} ${file.project}`))
  return [...listed]
    .map((project) => `${packageName} ${project}`)
    .filter((run) => Object.hasOwn(elapsed, run) && !reported.has(run))
}

/** Each run's time and the runs that failed, adding up a run whose shards were timed apart. */
function readElapsed(paths) {
  const elapsed = {}
  const failedRuns = new Set()
  for (const path of paths) {
    const timed = readJson(path)
    for (const [run, seconds] of Object.entries(timed.elapsed)) {
      elapsed[run] = (elapsed[run] ?? 0) + seconds
    }
    for (const run of timed.failed) {
      failedRuns.add(run)
    }
  }
  return { elapsed, failedRuns: [...failedRuns] }
}

/** One job's timings, and what its reports leave out. */
function measure(options) {
  const files = []
  // A test step that failed before writing its report leaves nothing to read; say so.
  const missing = [
    ...options.junit.map(({ path }) => path),
    ...options.vitest.map(({ path }) => path),
    ...Object.values(options.vitestProjects),
    options.collection,
    ...options.elapsedFiles,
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
  let unreported = []
  if (options.collection) {
    unreported = existsSync(options.collection)
      ? unreportedFiles(
          readCollection(options.collection),
          options.packages,
          files,
          reportsRead,
          options.elsewhere,
        )
      : ['no collection list, so no file can be shown to have run']
  }
  const { elapsed, failedRuns } = readElapsed(options.elapsedFiles.filter(existsSync))
  const unfinished = Object.entries(options.vitestProjects)
    .filter(([, path]) => existsSync(path))
    .flatMap(([packageName, path]) =>
      projectsWithoutReport(packageName, readJson(path), files, elapsed),
    )
  return {
    artifact: options.artifact,
    files,
    elapsed,
    failedRuns,
    missing: [...missing.map(reportName), ...unfinished],
    unreported,
  }
}

module.exports = { measure, nodeTestKind, parseArguments, readJunit, readVitest }

if (require.main === module) {
  const options = parseArguments(process.argv.slice(2))
  const timings = measure(options)
  // A job that failed early has not made its report directory; it still says what is missing.
  mkdirSync(dirname(options.output), { recursive: true })
  writeFileSync(options.output, `${JSON.stringify(timings, null, 2)}\n`)
  for (const name of timings.missing) {
    console.error(`timings: missing report ${name}`)
  }
  for (const problem of timings.unreported) {
    console.error(`timings: not in the reports: ${problem}`)
  }
  if (timings.unreported.length > 0) {
    process.exitCode = 1
  }
}
