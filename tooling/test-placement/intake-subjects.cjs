'use strict'

// One-off for `intake-tests-by-subject`: proposes where each intake test belongs and builds the
// reviewed table the move follows. Deleted with the table once the move and splits have merged.
//
//   node tooling/test-placement/intake-subjects.cjs propose            proposals, as JSON
//   node tooling/test-placement/intake-subjects.cjs build <decisions>  the table, as JSON
//
// A proposal counts how often a file's cases use the names it imports at run time from `src`. It
// is a starting point: a person reads the cases and records the decision.

const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs')
const { basename, dirname, join, relative, resolve, sep } = require('node:path')
const ts = require('typescript')
const { PACKAGES, capabilityMap, validPlacementEntry } = require('./check.cjs')
const { intakeKind } = require('./intake-kind.cjs')

const ROOT = resolve(__dirname, '../..')
const INTAKE = join(ROOT, 'intake-server')

// Files whose paths a script, workflow or tooling test names: they keep their base name and are
// never split. Each reader is in the change's design, "Every reader of test paths".
const PATH_READERS = [
  'intake-server/scripts/run-media-pg.cjs',
  'tooling/tests/test-scripts.test.mjs',
  '.github/workflows/deep.yml',
  '.github/scripts/test_ci_paths.py',
  'tooling/deployment/tests/dispatch/smoke.sh',
  'tooling/deployment/tests/dispatch/live-tools.sh',
]
const SMOKE_READERS = PATH_READERS.filter((reader) => reader.endsWith('.sh'))
// `host-decoder-contention.ts` finds these two functional files by stem.
const PINNED_STEMS = ['inbox', 'media-executor']

// Modules a test imports to build inputs far more often than to test them.
const INCIDENTAL = [/^src\/config\.ts$/, /(?:^|\/)model\.ts$/, /^src\/errors\//, /schema\.ts$/]

const intakePackage = PACKAGES.find((pkg) => pkg.name === 'intake-server')
// Directories under `tests/` that hold no placed test.
const NOT_TESTS = ['support', 'fixtures', 'qualification']
const RESERVED = [...intakePackage.kinds, ...intakePackage.tiers, ...NOT_TESTS]

const KIND_SUFFIX = {
  unit: '',
  policy: '.policy',
  integration: '.integration',
  functional: '.functional',
  serial: '.functional.serial',
}

function posix(path) {
  return path.split(sep).join('/')
}

function walk(directory, keep) {
  const found = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      found.push(...walk(path, keep))
    } else if (keep(path)) {
      found.push(path)
    }
  }
  return found
}

/** Every intake test file, relative to the package, in both roots. */
function testFiles(intake = INTAKE) {
  const support = NOT_TESTS.map((name) => `tests/${name}/`)
  return ['src', 'tests']
    .flatMap((root) => walk(join(intake, root), (file) => file.endsWith('.test.ts')))
    .map((file) => posix(relative(intake, file)))
    .filter((file) => !support.some((directory) => file.startsWith(directory)))
    .sort()
}

/** The test paths the readers name, and the smoke scripts' subset. */
function pinnedFiles(files, root = ROOT) {
  const read = (readers) =>
    readers
      .filter((reader) => existsSync(join(root, reader)))
      .map((reader) => readFileSync(join(root, reader), 'utf8'))
      .join('\n')
  const named = read(PATH_READERS)
  const smoke = read(SMOKE_READERS)
  const stems = PINNED_STEMS.map((stem) => `${stem}.functional.test.ts`)
  return {
    pinned: files.filter((file) => named.includes(file) || stems.includes(basename(file))),
    mounted: files.filter((file) => smoke.includes(file)),
  }
}

/** The `src` file a specifier names, relative to the package, or null. */
function sourceTarget(intake, file, specifier) {
  let base
  if (specifier.startsWith('#/')) {
    base = join(intake, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = resolve(dirname(join(intake, file)), specifier)
  } else {
    return null
  }
  const target = posix(relative(intake, base))
  const isSource = target.startsWith('src/') && !target.endsWith('.test.ts')
  return isSource && existsSync(base) && statSync(base).isFile() ? target : null
}

/** How often a test file's code uses and calls the names it imports at run time from `src`. */
function sourceUse(file, intake = INTAKE) {
  const source = readFileSync(join(intake, file), 'utf8')
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const owner = new Map()
  const support = []
  const use = new Map()

  function bind(specifier, names) {
    if (specifier.startsWith('#test/')) {
      support.push(specifier.slice(6))
    }
    const target = sourceTarget(intake, file, specifier)
    if (!target) {
      return
    }
    use.set(target, use.get(target) ?? { used: 0, called: 0 })
    for (const name of names) {
      owner.set(name, target)
    }
  }

  function declare(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (clause?.isTypeOnly) {
        return
      }
      const bindings = clause?.namedBindings
      const names = clause?.name ? [clause.name.text] : []
      if (bindings && ts.isNamespaceImport(bindings)) {
        names.push(bindings.name.text)
      } else if (bindings) {
        const runtime = bindings.elements.filter((element) => !element.isTypeOnly)
        if (runtime.length === 0 && names.length === 0) {
          return
        }
        names.push(...runtime.map((element) => element.name.text))
      }
      bind(node.moduleSpecifier.text, names)
      return
    }
    const dynamic =
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    if (dynamic) {
      const awaited = ts.isAwaitExpression(node.parent) ? node.parent : node
      const declaration = awaited.parent
      const pattern = ts.isVariableDeclaration(declaration) ? declaration.name : null
      const names =
        pattern && ts.isObjectBindingPattern(pattern)
          ? pattern.elements.map((element) => element.name.getText())
          : pattern && ts.isIdentifier(pattern)
            ? [pattern.text]
            : []
      bind(node.arguments[0].text, names)
    }
    ts.forEachChild(node, declare)
  }

  function count(node) {
    if (ts.isImportDeclaration(node)) {
      return
    }
    const declared = node.parent && ts.isBindingElement(node.parent) && node.parent.name === node
    if (ts.isIdentifier(node) && owner.has(node.text) && !declared) {
      const entry = use.get(owner.get(node.text))
      entry.used += 1
      const callee = ts.isPropertyAccessExpression(node.parent) ? node.parent : node
      const call = callee.parent
      if ((ts.isCallExpression(call) || ts.isNewExpression(call)) && call.expression === callee) {
        entry.called += 1
      }
    }
    ts.forEachChild(node, count)
  }

  declare(tree)
  count(tree)
  return { use: Object.fromEntries(use), support }
}

function area(module) {
  const parts = module.split('/')
  return parts.length === 2 ? '.' : parts[1]
}

function commonDirectory(modules) {
  const [first, ...rest] = modules.map((module) => dirname(module).split('/'))
  let shared = first
  for (const parts of rest) {
    let length = 0
    while (length < shared.length && shared[length] === parts[length]) {
      length += 1
    }
    shared = shared.slice(0, length)
  }
  return shared.join('/')
}

/** A first reading of a file's subject from its use counts: the rule, the subjects and how sure. */
function proposeSubject(use) {
  const all = Object.entries(use).map(([module, { used, called }]) => ({
    module,
    score: called * 3 + used,
  }))
  const direct = all.filter(({ module }) => !INCIDENTAL.some((pattern) => pattern.test(module)))
  const scored = (direct.length > 0 ? direct : all).sort((a, b) => b.score - a.score)
  const total = scored.reduce((sum, entry) => sum + entry.score, 0)
  if (total === 0) {
    return { rule: 3, subjects: [], status: 'look' }
  }
  const [top] = scored
  if (top.score / total >= 0.6) {
    const status = top.score / total >= 0.8 ? 'clear' : 'look'
    return { rule: 1, subjects: [top.module], status }
  }
  const subjects = scored.filter((entry) => entry.score / total >= 0.15).map(({ module }) => module)
  const areas = new Set(subjects.map(area))
  return { rule: areas.size === 1 ? 2 : 3, subjects, status: 'look' }
}

function proposals(intake = INTAKE, root = ROOT) {
  const files = testFiles(intake)
  const { pinned, mounted } = pinnedFiles(files, root)
  const capabilitiesOf = capabilityMap()
  return files.map((file) => {
    const { use, support } = sourceUse(file, intake)
    const kind = intakeKind(file)
    const assembles = capabilitiesOf(join(intake, file)).capabilities.has('app')
    return {
      from: file,
      kind,
      becomesIntegration: assembles && (kind === 'unit' || kind === 'policy'),
      pinned: pinned.includes(file),
      mounted: mounted.includes(file),
      use,
      support,
      proposal: proposeSubject(use),
    }
  })
}

/** The file's name without its kind suffix and `.test.ts`. */
function stemOf(file) {
  const name = basename(file)
  const suffix = KIND_SUFFIX[intakeKind(file)] + '.test.ts'
  return name.slice(0, -suffix.length)
}

/**
 * Where a decision puts a file. Rule 1 names the test for its subject, with the decision's
 * `behaviour` after the stem when several files cover the module. A pinned file keeps its name.
 */
function destination(decision, { pinned, mounted }) {
  const kind = decision.kind ?? intakeKind(decision.from)
  const suffix = KIND_SUFFIX[kind] + '.test.ts'
  if (mounted.includes(decision.from)) {
    return decision.from
  }
  const name = (decision.stem ?? stemOf(decision.from)) + suffix
  if (decision.rule === 3) {
    return `tests/${decision.testsArea ?? decision.from.split('/')[1]}/${name}`
  }
  if (decision.rule === 2) {
    return `${commonDirectory(decision.subjects)}/${name}`
  }
  const [subject] = decision.subjects
  if (pinned.includes(decision.from)) {
    return `${dirname(subject)}/${name}`
  }
  const behaviour = decision.behaviour ? '.' + decision.behaviour : ''
  return `${dirname(subject)}/${basename(subject, '.ts')}${behaviour}${suffix}`
}

/** The table: each decision with its destination, in a stable order. */
function buildTable(decisions, intake = INTAKE, root = ROOT) {
  const pins = pinnedFiles(testFiles(intake), root)
  return decisions
    .map((decision) => {
      const {
        testsArea: _testsArea,
        behaviour: _behaviour,
        stem: _stem,
        confidence: _confidence,
        ...row
      } = decision
      const to = destination(decision, pins)
      if (!decision.split) {
        return { ...row, to }
      }
      const kind = decision.kind ?? intakeKind(decision.from)
      const split = decision.split.map(({ behaviour, testsArea, stem, ...part }) => ({
        kind,
        ...part,
        to: partDestination({ to }, { kind, ...part, behaviour, testsArea, stem }, pins),
      }))
      return { ...row, to, split }
    })
    .sort((a, b) => a.from.localeCompare(b.from))
}

/** The modules `module` re-exports names from, one hop, relative to the package. */
function reExported(intake, module) {
  const tree = ts.createSourceFile(
    module,
    readFileSync(join(intake, module), 'utf8'),
    ts.ScriptTarget.Latest,
  )
  return tree.statements
    .filter(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        !statement.isTypeOnly,
    )
    .map((statement) => sourceTarget(intake, module, statement.moduleSpecifier.text))
    .filter(Boolean)
}

/** Whether a file exists under the package. */
function present(intake, file) {
  return existsSync(join(intake, file))
}

/** A split part's destination: placed like a file of its own, named for the part. */
function partDestination(row, part, pins) {
  return destination({ ...part, from: row.to }, { pinned: [], mounted: pins.mounted })
}

/**
 * The table's problems, as `<rule>: <file>` lines. It runs before the move (every `from` exists)
 * and after it (every `to` exists, or every part of a split row), and refuses a tree in between.
 */
function checkTable(rows, { intake = INTAKE, root = ROOT } = {}) {
  const problems = []
  const problem = (rule, file) => problems.push(`${rule}: ${file}`)
  const moved = rows.filter((row) => row.from !== row.to)
  const partsOf = (row) => (row.split ?? []).map((part) => part.to)
  const splitDone = (row) => row.split && partsOf(row).every((part) => present(intake, part))
  const arrived = (row) => {
    const whole = present(intake, row.to)
    const parts = partsOf(row).some((part) => present(intake, part))
    return (whole && !parts) || Boolean(splitDone(row))
  }
  const before = rows.every((row) => present(intake, row.from))
  // A path one row leaves may be the path another row takes.
  const taken = new Set(rows.flatMap((row) => [row.to, ...partsOf(row)]))
  const left = (row) => taken.has(row.from) || !present(intake, row.from)
  const after = rows.every(arrived) && moved.every(left)
  if (!before && !after) {
    return ["half-moved: the tree matches neither the table's sources nor its destinations"]
  }
  const mode = before ? 'before' : 'after'
  const current = (row) => {
    if (mode === 'before') {
      return [row.from]
    }
    return splitDone(row) ? partsOf(row) : [row.to]
  }

  const files = testFiles(intake)
  const tabled = rows.flatMap(current)
  for (const file of files.filter((file) => !tabled.includes(file))) {
    problem('missing-row', file)
  }
  for (const [name, list] of [
    ['duplicate-source', rows.map((row) => row.from)],
    ['duplicate-destination', rows.flatMap((row) => [row.to, ...partsOf(row)])],
  ]) {
    for (const file of list.filter((file, index) => list.indexOf(file) !== index)) {
      problem(name, file)
    }
  }

  // Pins are read from the files present now; a moved pin is known by its row.
  const pins = pinnedFiles(files, root)
  const isPinned = (row) => current(row).some((file) => pins.pinned.includes(file))
  const isMounted = (row) => current(row).some((file) => pins.mounted.includes(file))
  const capabilitiesOf = capabilityMap()

  function checkPlace(row, place, label) {
    const subjects = place.subjects ?? []
    const real = subjects.every(
      (subject) =>
        subject.startsWith('src/') && !subject.endsWith('.test.ts') && present(intake, subject),
    )
    if (!real) {
      return problem('unknown-subject', label)
    }
    if (place.rule === 1) {
      const [subject] = subjects
      const beside = subjects.length === 1 && dirname(place.to) === dirname(subject)
      const named =
        beside &&
        (basename(place.to).startsWith(basename(subject, '.ts') + '.') ||
          place.to === row.from ||
          isPinned(row))
      if (!named) {
        problem('rule-1-place', label)
      }
    } else if (place.rule === 2) {
      // One subject is rule 1, named for it.
      const oneArea = new Set(subjects).size > 1 && new Set(subjects.map(area)).size === 1
      if (!oneArea || dirname(place.to) !== commonDirectory(subjects)) {
        problem('rule-2-place', label)
      }
    } else if (place.rule === 3) {
      const entry = { ...place.register, why: row.why }
      const [, directory, ...rest] = place.to.split('/')
      // The placement check refuses a directory named for a kind or a tier.
      const flat =
        place.to.startsWith('tests/') && rest.length === 1 && !RESERVED.includes(directory)
      if (!flat || !validPlacementEntry(entry, intake)) {
        problem('rule-3-place', label)
      }
    } else {
      problem('unknown-rule', label)
    }
    if (place.rule !== 3 && place.register) {
      problem('register-outside-tests', label)
    }
  }

  for (const row of rows) {
    if (typeof row.why !== 'string' || row.why.trim() === '') {
      problem('missing-why', row.from)
    }
    checkPlace(row, row, row.from)

    const mounted = isMounted(row)
    if (mounted !== (row.register?.reason === 'vm-mounted') || (mounted && row.from !== row.to)) {
      problem('mounted-file', row.from)
    }
    if (isPinned(row)) {
      const kept = stemOf(row.from) === stemOf(row.to)
      if (!kept || row.split) {
        problem('pinned-file', row.from)
      }
    }

    const file = current(row)[0]
    const kindNow = intakeKind(row.from)
    const assembles =
      mode === 'before' && capabilitiesOf(join(intake, file)).capabilities.has('app')
    const mustChange = assembles && (kindNow === 'unit' || kindNow === 'policy')
    if (mode === 'before' && mustChange !== (row.kind === 'integration')) {
      problem('kind-change', row.from)
    }
    if (intakeKind(row.to) !== (row.kind ?? kindNow)) {
      problem('kind-suffix', row.from)
    }

    if (!row.drives) {
      const places = splitDone(row) && mode === 'after' ? row.split : [row]
      for (const place of places) {
        const imported = Object.keys(sourceUse(mode === 'before' ? row.from : place.to, intake).use)
        const reached = new Set([
          ...imported,
          ...imported.flatMap((module) => reExported(intake, module)),
        ])
        if (!(place.subjects ?? []).every((subject) => reached.has(subject))) {
          problem('subject-not-imported', row.from)
        }
      }
    }

    if (row.split) {
      // The whole file is placed by every subject its parts have.
      const rowAreas = new Set([...(row.subjects ?? []).map(area), ...(row.register?.areas ?? [])])
      const covered = row.split.every((part) =>
        (part.subjects ?? []).every((subject) => rowAreas.has(area(subject))),
      )
      if (!covered) {
        problem('split-outside-row', row.from)
      }
      const source = mode === 'before' ? readFileSync(join(intake, row.from), 'utf8') : null
      for (const part of row.split) {
        checkPlace(row, part, `${row.from} -> ${part.to}`)
        const cases = Array.isArray(part.cases) ? part.cases : []
        const known = !source || cases.every((name) => source.includes(name))
        if (cases.length === 0 || !known || !(part.kind in KIND_SUFFIX)) {
          problem('split-part', `${row.from} -> ${part.to}`)
        }
        if (intakeKind(part.to) !== part.kind) {
          problem('kind-suffix', `${row.from} -> ${part.to}`)
        }
      }
    }
  }

  if (mode === 'after') {
    const registerFile = join(intake, 'tests/placement.json')
    const register = existsSync(registerFile) ? JSON.parse(readFileSync(registerFile, 'utf8')) : []
    const expected = rows.flatMap((row) => {
      if (!splitDone(row)) {
        return row.to.startsWith('tests/') ? [registerEntry(row)] : []
      }
      return row.split
        .filter((part) => part.to.startsWith('tests/'))
        .map((part) => ({ file: part.to, ...part.register, why: part.why ?? row.why }))
    })
    const sorted = (entries) =>
      JSON.stringify([...entries].sort((a, b) => a.file.localeCompare(b.file)))
    if (sorted(register) !== sorted(expected)) {
      problem('register-differs', 'tests/placement.json')
    }
  }
  return problems
}

/** The register entry of a row that stays under `tests/`. */
function registerEntry(row) {
  return { file: row.to, ...row.register, why: row.why }
}

module.exports = {
  checkTable,
  partDestination,
  INTAKE,
  KIND_SUFFIX,
  area,
  buildTable,
  commonDirectory,
  destination,
  pinnedFiles,
  proposals,
  proposeSubject,
  sourceUse,
  stemOf,
  testFiles,
}

if (require.main === module) {
  const [command, input] = process.argv.slice(2)
  if (command === 'propose') {
    process.stdout.write(JSON.stringify(proposals(), null, 2) + '\n')
  } else if (command === 'build' && input) {
    const decisions = JSON.parse(readFileSync(input, 'utf8'))
    process.stdout.write(JSON.stringify(buildTable(decisions), null, 2) + '\n')
  } else {
    process.stderr.write('usage: intake-subjects.cjs propose | build <decisions.json>\n')
    process.exitCode = 1
  }
}
