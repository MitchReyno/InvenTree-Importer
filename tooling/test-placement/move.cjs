'use strict'

// One-off: moves the Node packages' tests into `tests/<kind>/<tier>/<area>/` from a reviewed
// table, `classification.json`. Committed with the move pull requests and deleted in the
// change's final one. See openspec/changes/test-kinds-and-test-kit/design.md, "Moving the files".
//
//   node tooling/test-placement/move.cjs classify   writes classification.json from signals
//   node tooling/test-placement/move.cjs apply      moves the files and rewrites their paths
//   node tooling/test-placement/move.cjs map        prints the old-to-new directory mapping

const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { basename, dirname, join, posix, relative, resolve } = require('node:path')

const { capabilityMap } = require('./check.cjs')

const ROOT = resolve(__dirname, '../..')
const TABLE = join(__dirname, 'classification.json')

// The tier is copied from the current directory; the move changes no file's tier.
const SOURCES = [
  { pkg: 'intake-server', directory: 'tests', tier: 'local' },
  { pkg: 'intake-server', directory: 'tests/pg', tier: 'pg' },
  { pkg: 'intake-server', directory: 'tests/process', tier: 'process' },
  { pkg: 'intake-server', directory: 'tests/process/serial', tier: 'serial' },
  { pkg: 'contracts', directory: 'tests', tier: 'local' },
  { pkg: 'media-decoder', directory: 'tests', tier: 'local' },
]

// Worker entry points among the process tests; test support spawns them by path.
const WORKERS = [
  'dbos-worker.ts',
  'executor-supervisor.ts',
  'executor-worker.ts',
  'processing-worker.ts',
  'queue-owner-worker.ts',
]
const WORKER_FROM = 'intake-server/tests/process'
const WORKER_TO = 'intake-server/tests/support/workers'

const AREAS = readdirSync(join(ROOT, 'intake-server/src'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)

// File-name prefixes that name an area the file imports little from directly.
const PREFIX_AREAS = new Map([
  ['shared-vm', 'agents'],
  ['agent', 'agents'],
  ['session', 'agents'],
  ['synthetic-lead', 'agents'],
  ['qualification', 'agents'],
  ['relay', 'agents'],
  ['guest', 'agents'],
  ['build-guest', 'agents'],
  ['raw-output', 'agents'],
  ['turn', 'agents'],
  ['claude', 'agents'],
  ['codex', 'agents'],
  ['fake-codex', 'agents'],
  ['model-catalog', 'agents'],
  ['credential', 'agents'],
  ['provider', 'agents'],
  ['record', 'records'],
  ['inventree', 'inventory'],
  ['preparation', 'review'],
  ['dev', 'dev'],
  ['config', 'dev'],
  ['decoder', 'media'],
  ['host-decoder', 'media'],
  ['blob', 'media'],
  ['dispatcher', 'media'],
  ['transport', 'inventory'],
])

// Imports too common to say what a file is about, used only when nothing else names an area.
const GENERAL_AREAS = new Set(['db', 'api', 'events'])

function testFiles(source) {
  const directory = join(ROOT, source.pkg, source.directory)
  return readdirSync(directory)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => join(directory, name))
}

function areaOf(file, source) {
  const name = basename(file, '.test.ts')
  for (const area of AREAS) {
    if (name === area || name.startsWith(`${area}-`)) {
      return area
    }
  }
  const prefixes = [...PREFIX_AREAS.keys()].sort((a, b) => b.length - a.length)
  const prefix = prefixes.find(
    (candidate) => name === candidate || name.startsWith(`${candidate}-`),
  )
  if (prefix) {
    return PREFIX_AREAS.get(prefix)
  }
  const counts = new Map()
  for (const match of source.matchAll(/['"](?:#|(?:\.\.\/)+src)\/([a-z-]+)\//g)) {
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const specific = ranked.find(([area]) => !GENERAL_AREAS.has(area))
  return (specific ?? ranked[0])?.[0] ?? 'app'
}

/** Whether a file reads source files as text, rather than importing them. */
function readsSource(text) {
  const body = text.replace(/^\s*(?:import|export)\b[^\n]*$/gm, '')
  return /\bread(?:dir|File)(?:Sync)?\(/.test(body) && /\bsrc\b/.test(body)
}
const DRIVES_APP =
  /\.inject\(|manualFixture\(|captureFixture\(|\.http\.|src\/main\.ts|['"]#\/main\.ts['"]/
const BINDS_LISTENER = /\.listen\(|createServer\(/

/** The generated kind of one file, from its capabilities and text. Corrected by hand after. */
function kindOf(pkg, tier, capabilities, source, supportReachesEffect) {
  const effectful = ['process', 'network', 'fs-write', 'db'].some((capability) =>
    capabilities.has(capability),
  )
  if (pkg === 'contracts') {
    if (capabilities.has('network') || BINDS_LISTENER.test(source)) {
      return 'integration'
    }
    return readsSource(source) ? 'policy' : 'contract'
  }
  if (tier === 'process' || tier === 'serial') {
    return 'system'
  }
  if (tier === 'pg') {
    return DRIVES_APP.test(source) ? 'functional' : 'integration'
  }
  if (DRIVES_APP.test(source) && !capabilities.has('process')) {
    return 'functional'
  }
  if (effectful || supportReachesEffect || BINDS_LISTENER.test(source)) {
    return 'integration'
  }
  return readsSource(source) ? 'policy' : 'unit'
}

// Hand corrections to the generated table, each with its reason.
const OVERRIDES = new Map([
  // Its only `src` reference is a dynamic import; it reads a recorded fixture.
  ['contracts/tests/capture-intent.test.ts', { kind: 'contract' }],
  // Its checkpoint is a real file in a temporary directory; `world.inject` is its own fake.
  ['intake-server/tests/synthetic-lead.test.ts', { kind: 'integration' }],
  // Tests the test-support helper itself, which no `src` area owns.
  ['intake-server/tests/owned-resources.test.ts', { area: 'support' }],
  // Each builds the HTTP app with its real routes, or starts `src/main.ts`: a public entry point.
  // Review round 2 reclassified 49 PG tests in classification.json directly, by the rule in notes.md.
  ['intake-server/tests/startup.test.ts', { kind: 'functional' }],
  ['intake-server/tests/inventory-credential.test.ts', { kind: 'functional' }],
  ['intake-server/tests/media-startup.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/batch-defaults.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/capture-catalogue.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/capture.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/media-renditions.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/media.test.ts', { kind: 'functional' }],
  ['intake-server/tests/pg/operator-media-retirement.test.ts', { kind: 'functional' }],
])

function classify() {
  if (existsSync(TABLE) && !process.argv.includes('--force')) {
    throw new Error('classification.json exists and holds hand corrections; pass --force')
  }
  const capabilitiesOf = capabilityMap()
  const rows = []
  for (const source of SOURCES) {
    for (const file of testFiles(source)) {
      const text = readFileSync(file, 'utf8')
      const { capabilities, supportImports } = capabilitiesOf(file)
      const supportReachesEffect = supportImports.some(
        (support) => capabilitiesOf(support).capabilities.size > 0,
      )
      const kind = kindOf(source.pkg, source.tier, capabilities, text, supportReachesEffect)
      const row = {
        from: relative(ROOT, file).split('\\').join('/'),
        kind,
        tier: source.tier,
      }
      if (source.pkg === 'intake-server') {
        row.area = areaOf(file, text)
      }
      Object.assign(row, OVERRIDES.get(row.from))
      rows.push(row)
    }
  }
  rows.sort((a, b) => a.from.localeCompare(b.from))
  writeFileSync(TABLE, `${JSON.stringify(rows, null, 2)}\n`)
  console.log(`classification.json: ${rows.length} rows`)
}

function readTable() {
  return JSON.parse(readFileSync(TABLE, 'utf8'))
}

/** A row's destination, relative to the repository root. */
function destination(row) {
  const pkg = row.from.split('/')[0]
  const parts = [pkg, 'tests', row.kind, row.tier]
  if (row.area) {
    parts.push(row.area)
  }
  return posix.join(...parts, posix.basename(row.from))
}

/** Every move, test files and worker entry points, as [from, to] pairs relative to the root. */
function moves() {
  const pairs = readTable().map((row) => [row.from, destination(row)])
  for (const worker of WORKERS) {
    pairs.push([posix.join(WORKER_FROM, worker), posix.join(WORKER_TO, worker)])
  }
  return pairs
}

// A relative path literal: `'./x'`, `"../x"`, or a template without substitutions.
const RELATIVE_LITERAL = /(['"`])(\.\.?\/[^'"`$\n]*)\1/g

// A template's relative directory before its first substitution: `` `../fixtures/${name}` ``.
const TEMPLATE_DIRECTORY = /`(\.\.?\/[^`$\n]*\/)(?=\$\{)/g

/**
 * The path that names, from `newFile`, what `path` named from `oldFile` before the move, or
 * null when it is not a location: a path naming nothing that exists inside the package's tests
 * is test data. One leaving them, such as generated output, is a location that may not exist yet.
 */
function relocate(path, oldFile, newFile, movedTo) {
  const oldTarget = resolve(dirname(join(ROOT, oldFile)), path)
  const tests = join(ROOT, oldFile.split('/')[0], 'tests')
  const insideTests = oldTarget === tests || oldTarget.startsWith(`${tests}/`)
  if (!existsSync(oldTarget) && insideTests) {
    return null
  }
  const oldRelative = relative(ROOT, oldTarget).split('\\').join('/')
  const target = movedTo.get(oldRelative) ?? oldRelative
  let next = posix.relative(posix.dirname(newFile), target)
  if (!next.startsWith('.')) {
    next = `./${next}`
  }
  if (path.endsWith('/') && !next.endsWith('/')) {
    next += '/'
  }
  return next
}

/**
 * Rewrites each relative path literal, and each template's relative directory, in a moved file
 * so it names from the new location what it named from the old one.
 */
function rewriteRelativePaths(text, oldFile, newFile, movedTo) {
  const literals = text.replace(RELATIVE_LITERAL, (literal, quote, path) => {
    const next = relocate(path, oldFile, newFile, movedTo)
    return next === null ? literal : `${quote}${next}${quote}`
  })
  return literals.replace(TEMPLATE_DIRECTORY, (prefix, path) => {
    const next = relocate(path, oldFile, newFile, movedTo)
    return next === null ? prefix : `\`${next}`
  })
}

/** Rewrites relative paths in files that stay put but name a moved file. */
function rewriteStayingReferences(movedTo) {
  const supportFiles = execFileSync(
    'git',
    ['ls-files', '*/tests/support/*', '*/tests/fixtures/*', '*/tests/qualification/*'],
    {
      cwd: ROOT,
      encoding: 'utf8',
    },
  )
    .split('\n')
    .filter((file) => /\.(?:ts|mts|cts|mjs|cjs)$/.test(file) && !movedTo.has(file))
  for (const file of supportFiles) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    const next = text.replace(RELATIVE_LITERAL, (literal, quote, path) => {
      const oldTarget = relative(ROOT, resolve(dirname(join(ROOT, file)), path))
        .split('\\')
        .join('/')
      const target = movedTo.get(oldTarget)
      if (!target) {
        return literal
      }
      let rewritten = posix.relative(posix.dirname(file), target)
      if (!rewritten.startsWith('.')) {
        rewritten = `./${rewritten}`
      }
      return `${quote}${rewritten}${quote}`
    })
    if (next !== text) {
      writeFileSync(join(ROOT, file), next)
    }
  }
}

function apply() {
  const pairs = moves()
  const movedTo = new Map(pairs)
  const texts = new Map(pairs.map(([from]) => [from, readFileSync(join(ROOT, from), 'utf8')]))
  // Paths resolve against the tree before the move, so every rewrite is computed first.
  const rewritten = new Map(
    pairs.map(([from, to]) => [to, rewriteRelativePaths(texts.get(from), from, to, movedTo)]),
  )
  rewriteStayingReferences(movedTo)
  for (const [from, to] of pairs) {
    execFileSync('mkdir', ['-p', dirname(join(ROOT, to))])
    execFileSync('git', ['mv', from, to], { cwd: ROOT })
  }
  for (const [to, text] of rewritten) {
    writeFileSync(join(ROOT, to), text)
  }
  console.log(`moved ${pairs.length} files`)
}

function map() {
  for (const [from, to] of moves()) {
    console.log(`${from} -> ${to}`)
  }
}

const commands = { classify, apply, map }
const command = commands[process.argv[2]]
if (!command) {
  console.error('usage: move.cjs classify [--force] | apply | map')
  process.exitCode = 2
} else {
  command()
}
