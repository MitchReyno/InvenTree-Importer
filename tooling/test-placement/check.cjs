'use strict'

// Static placement check: test locations, tiers and the capabilities support code gives a test.
// The runtime guard (guard.mjs) decides unit and policy effects; this check covers what the guard
// cannot see: which tier a file runs in, and misplaced files before their first run.
// See TESTING.md, "Placement".

const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs')
const { dirname, extname, join, matchesGlob, relative, resolve, sep } = require('node:path')
const ts = require('typescript')

const { headerAllowances } = require('./allow.cjs')
const { COVERAGE } = require('./coverage.cjs')
const { subjectPlacement } = require('./intake-rules.cjs')
const { durationShardProject, isVitestRun, vitestCommand, words } = require('./node-collection.cjs')
const { PROJECTS, keptOnNodeTest } = require('./node-projects.cjs')
const { RETIRED_DIRECTORIES, testKind } = require('./test-kind.cjs')

const ROOT = resolve(__dirname, '../..')

const CAPABILITY_MODULES = new Map([
  ['pg', 'db'],
  ['@dbos-inc/dbos-sdk', 'db'],
  ['child_process', 'process'],
  ['worker_threads', 'process'],
  ['net', 'network'],
  ['http', 'network'],
  ['https', 'network'],
  ['http2', 'network'],
  ['dgram', 'network'],
  ['dns', 'network'],
  ['dns/promises', 'network'],
  ['cluster', 'process'],
])

const FS_MODULES = new Set(['fs', 'fs/promises'])

// The calls that always write, from the runtime guard's table, so the two cannot drift apart.
// Calls that write only with certain flags (`open`, `readFile`) are left to the guard.
const FS_WRITE_NAMES = new Set(
  ['node:fs', 'node:fs/promises'].flatMap((specifier) => {
    const entry = COVERAGE[specifier]
    return [...entry.blocked, ...(entry.blockedClasses ?? []), ...(entry.descriptorWrite ?? [])]
  }),
)

// Where the intake server's HTTP app is assembled: the server, and a route module's `register`
// functions. A route module's other exports are pure helpers.
const APP_SERVER = 'src/api/server.ts'
const ROUTE_MODULE = /^src\/(?:.+\/)?(?:[a-z-]+-)?routes\.ts$/
const REGISTER_NAME = /^register/

// Why a test may sit under a package's `tests/`, as its `tests/placement.json` records it.
const PLACEMENT_REGISTER = 'tests/placement.json'
const SMOKE_SCRIPTS = 'tooling/deployment/tests/dispatch'

// Capabilities a unit or policy file must not reach through support code.
const UNIT_FORBIDDEN = ['db', 'process', 'network', 'fs-write']

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs', '.js']

// The tier a kind runs in, where it is not the local one: what the test needs to run.
const INTAKE_TIERS = { integration: 'pg', functional: 'process', serial: 'serial' }

// Every Node package names a test's kind in its suffix and places it by its subject. `tierOf`
// gives the kinds that need more than the local tier; `subjectPlacement` keeps the register of
// tests under `tests/`, and `kindsUnderTests` names the only kinds allowed there.
const PACKAGES = [
  {
    name: 'intake-server',
    directory: join(ROOT, 'intake-server'),
    kinds: ['unit', 'policy', 'integration', 'functional', 'serial'],
    tierOf: INTAKE_TIERS,
    kindsUnderTests: ['functional', 'serial'],
    subjectPlacement,
  },
  {
    name: 'contracts',
    directory: join(ROOT, 'contracts'),
    kinds: ['unit', 'policy', 'contract', 'integration'],
    tierOf: {},
    subjectPlacement: true,
  },
  {
    name: 'media-decoder',
    directory: join(ROOT, 'media-decoder'),
    kinds: ['unit', 'policy', 'integration', 'functional'],
    tierOf: {},
    subjectPlacement: true,
  },
  {
    name: 'test-kit',
    directory: join(ROOT, 'test-kit'),
    kinds: ['unit', 'integration'],
    tierOf: {},
    subjectPlacement: true,
  },
]

// The shared test kit. Each of its exports is support code with capabilities of its own, so a
// unit test may import the pure main export but not `/io`.
const TEST_KIT = '@invimport/test-kit'
const TEST_KIT_DIRECTORY = join(ROOT, 'test-kit')

const FRONTEND = join(ROOT, 'frontend')
const FRONTEND_TEST_NAME =
  /\.(?:(?:dom|policy)\.test\.ts|(?:feature\.)?test\.tsx)$|(?<!\.(?:dom|policy))\.test\.ts$/

// Directories in a package that hold no tests of its own: build output and coverage reports.
// Build output and coverage, at a package's root only: a source folder of the same name deeper
// down is searched. The inventory searches dot directories too, except `.git`.
const NOT_TESTS = new Set(['dist', 'coverage'])

/** Files under `directory` that `keep` accepts. `skip` names directories at its top level only. */
function walk(directory, keep, skip = new Set(), { dotDirectories = false } = {}) {
  if (!existsSync(directory)) {
    return []
  }
  const found = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const dot = entry.name.startsWith('.') && (!dotDirectories || entry.name === '.git')
    if (entry.name === 'node_modules' || dot || skip.has(entry.name)) {
      continue
    }
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      found.push(...walk(path, keep, new Set(), { dotDirectories }))
    } else if (keep(path)) {
      found.push(path)
    }
  }
  return found
}

function parse(file) {
  const source = readFileSync(file, 'utf8')
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  return { source, tree: ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind) }
}

function builtinName(specifier) {
  return specifier.startsWith('node:') ? specifier.slice(5) : specifier
}

function importedNames(clause) {
  const bindings = clause?.namedBindings
  if (!bindings || !ts.isNamedImports(bindings)) {
    return []
  }
  return bindings.elements
    .filter((element) => !element.isTypeOnly)
    .map((element) => (element.propertyName ?? element.name).text)
}

/** The property names an object binding pattern reads: `{ writeFile, rm: remove }` gives both originals. */
function bindingNames(pattern) {
  return pattern.elements.map((element) => {
    const property = element.propertyName ?? element.name
    return ts.isIdentifier(property) || ts.isStringLiteral(property) ? property.text : ''
  })
}

/** The names `const { a } = await import('x')` reads, or null when the import is used another way. */
function dynamicImportNames(call) {
  const awaited = ts.isAwaitExpression(call.parent) ? call.parent : call
  const declaration = awaited.parent
  if (ts.isVariableDeclaration(declaration) && ts.isObjectBindingPattern(declaration.name)) {
    return bindingNames(declaration.name)
  }
  return null
}

/** Whether a runtime import of `target` assembles the HTTP app. `names` is null when unread. */
function assemblesApp(target, names) {
  const root = target ? packageRoot(target) : null
  if (!root) {
    return false
  }
  const path = relative(root, target).split(sep).join('/')
  if (path === APP_SERVER) {
    return true
  }
  const registers = names === null || names.some((name) => REGISTER_NAME.test(name))
  return ROUTE_MODULE.test(path) && registers
}

/** The local names bound to a whole module: `import fs, * as files from 'node:fs'` gives both. */
function namespaceNames(clause) {
  if (!clause) {
    return []
  }
  const bindings = clause.namedBindings
  return [
    ...(clause.name ? [clause.name.text] : []),
    ...(bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text] : []),
  ]
}

/** Runtime imports of one file, and the capabilities it uses directly. */
function scanModule(file) {
  const { source, tree } = parse(file)
  const imports = []
  const capabilities = new Set()
  const fsNamespaces = new Set()
  let hasJsx = false

  // `appNames` is the names read from the module, or null when the import form hides them.
  function addRuntimeImport(specifier, names, namespaces = [], appNames = names) {
    imports.push(specifier)
    if (assemblesApp(resolveImport(file, specifier), appNames)) {
      capabilities.add('app')
    }
    const builtin = builtinName(specifier)
    const capability = CAPABILITY_MODULES.get(builtin)
    if (capability) {
      capabilities.add(capability)
    }
    if (FS_MODULES.has(builtin)) {
      if (names.some((name) => FS_WRITE_NAMES.has(name))) {
        capabilities.add('fs-write')
      }
      for (const namespace of namespaces) {
        fsNamespaces.add(namespace)
      }
    }
  }

  // `fs`, `fs.promises`, or a `promises` binding imported from `fs`.
  function isFsNamespace(expression) {
    if (ts.isIdentifier(expression)) {
      return fsNamespaces.has(expression.text)
    }
    return (
      ts.isPropertyAccessExpression(expression) &&
      expression.name.text === 'promises' &&
      ts.isIdentifier(expression.expression) &&
      fsNamespaces.has(expression.expression.text)
    )
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const typeOnly = clause?.isTypeOnly ?? false
      const names = importedNames(clause)
      const namespaces = namespaceNames(clause)
      const onlyTypeSpecifiers =
        clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
          ? clause.namedBindings.elements.length > 0 && names.length === 0
          : false
      if (!typeOnly && !onlyTypeSpecifiers) {
        const appNames = namespaces.length > 0 ? null : names
        addRuntimeImport(node.moduleSpecifier.text, names, namespaces, appNames)
        const bindings = clause?.namedBindings
        if (
          FS_MODULES.has(builtinName(node.moduleSpecifier.text)) &&
          bindings &&
          ts.isNamedImports(bindings)
        ) {
          for (const element of bindings.elements) {
            if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'promises') {
              fsNamespaces.add(element.name.text)
            }
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.exportClause
      const onlyTypeSpecifiers =
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((element) => element.isTypeOnly)
      if (!node.isTypeOnly && !onlyTypeSpecifiers) {
        // `export *` and `export * as x` pass on every export, the writing ones included.
        const exported =
          clause && ts.isNamedExports(clause)
            ? clause.elements
                .filter((element) => !element.isTypeOnly)
                .map((element) => (element.propertyName ?? element.name).text)
            : [...FS_WRITE_NAMES]
        // Re-exporting `fs`'s `promises` namespace, or a module's default, passes every write on.
        const whole = exported.includes('promises') || exported.includes('default')
        const names = whole ? [...FS_WRITE_NAMES] : exported
        const named = clause && ts.isNamedExports(clause) && !exported.includes('default')
        addRuntimeImport(node.moduleSpecifier.text, names, [], named ? exported : null)
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      addRuntimeImport(node.arguments[0].text, [], [], dynamicImportNames(node))
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      // CommonJS: `require('pg')`, `const fs = require('node:fs')`, `const { rm } = require('fs')`.
      const declaration = ts.isVariableDeclaration(node.parent) ? node.parent.name : null
      const names =
        declaration && ts.isObjectBindingPattern(declaration) ? bindingNames(declaration) : []
      const namespaces = declaration && ts.isIdentifier(declaration) ? [declaration.text] : []
      // `const { promises } = require('node:fs')` binds the promises namespace.
      if (declaration && ts.isObjectBindingPattern(declaration)) {
        for (const element of declaration.elements) {
          const property = element.propertyName ?? element.name
          if (
            (ts.isIdentifier(property) || ts.isStringLiteral(property)) &&
            property.text === 'promises' &&
            ts.isIdentifier(element.name)
          ) {
            namespaces.push(element.name.text)
          }
        }
      }
      const appNames = declaration && ts.isObjectBindingPattern(declaration) ? names : null
      addRuntimeImport(node.arguments[0].text, names, namespaces, appNames)
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isFsNamespace(node.initializer) &&
      bindingNames(node.name).some((name) => FS_WRITE_NAMES.has(name))
    ) {
      // `const { writeFile } = fs.promises`
      capabilities.add('fs-write')
    } else if (
      ts.isPropertyAccessExpression(node) &&
      FS_WRITE_NAMES.has(node.name.text) &&
      isFsNamespace(node.expression)
    ) {
      capabilities.add('fs-write')
    } else if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    ) {
      hasJsx = true
    } else if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'concurrent' &&
      ts.isIdentifier(node.expression) &&
      ['test', 'it', 'describe', 'suite'].includes(node.expression.text)
    ) {
      // Concurrent cases share the file's globals, so one's restoration would undo another's stubs.
      capabilities.add('concurrent-tests')
    } else if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'scope' &&
      ts.isStringLiteral(node.initializer) &&
      node.initializer.text === 'worker'
    ) {
      // A worker-scoped Vitest fixture tears down after the guard's last verdict.
      // TODO(#635): a scope given by a constant, and some other syntax forms, are not followed.
      capabilities.add('worker-fixture')
    }
    ts.forEachChild(node, visit)
  }

  // Imports are bound before any statement runs, so a use above its import still counts.
  for (const statement of tree.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      FS_MODULES.has(builtinName(statement.moduleSpecifier.text)) &&
      !statement.importClause?.isTypeOnly
    ) {
      for (const name of namespaceNames(statement.importClause)) {
        fsNamespaces.add(name)
      }
      const bindings = statement.importClause?.namedBindings
      for (const element of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
        if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'promises') {
          fsNamespaces.add(element.name.text)
        }
      }
    }
  }
  visit(tree)
  // A `.ts` file with JSX does not parse as TypeScript, so its JSX makes no JSX nodes; read it
  // again as TSX to find it.
  if (!hasJsx && !file.endsWith('.tsx') && tree.parseDiagnostics.length > 0) {
    hasJsx = containsJsx(
      ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
    )
  }
  return { source, imports, capabilities, hasJsx }
}

function containsJsx(node) {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
    return true
  }
  return ts.forEachChild(node, containsJsx) ?? false
}

/** The directory of the nearest package.json above a file. */
function packageRoot(file) {
  let directory = dirname(file)
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory)
    if (parent === directory) {
      return null
    }
    directory = parent
  }
  return directory
}

/** Resolve relative imports, source and test aliases, and shared test-kit exports. */
function resolveImport(fromFile, specifier) {
  let base
  if (specifier.startsWith('.')) {
    base = resolve(dirname(fromFile), specifier)
  } else if (specifier === TEST_KIT || specifier.startsWith(`${TEST_KIT}/`)) {
    return testKitExport(specifier)
  } else if (specifier.startsWith('#test/')) {
    const root = packageRoot(fromFile)
    if (!root) {
      return null
    }
    const target = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).imports?.['#test/*']
    if (typeof target !== 'string') {
      return null
    }
    base = resolve(
      root,
      target.replace('*', () => specifier.slice(6)),
    )
  } else if (specifier.startsWith('#/')) {
    const root = packageRoot(fromFile)
    if (!root) {
      return null
    }
    base = join(root, 'src', specifier.slice(2))
  } else {
    return null
  }
  const candidates = [base, ...SOURCE_EXTENSIONS.map((extension) => base + extension)]
  // `./database.js` names `./database.ts`, as the TypeScript runners resolve it.
  const compiled = /\.([cm]?)js(x?)$/.exec(base)
  if (compiled) {
    const stem = base.slice(0, -compiled[0].length)
    candidates.push(`${stem}.${compiled[1]}ts${compiled[2]}`)
  }
  candidates.push(...SOURCE_EXTENSIONS.map((extension) => join(base, `index${extension}`)))
  return (
    candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
  )
}

/** The file a `@invimport/test-kit` specifier names, from the kit's export map. */
function testKitExport(specifier) {
  const manifest = JSON.parse(readFileSync(join(TEST_KIT_DIRECTORY, 'package.json'), 'utf8'))
  const target = manifest.exports?.[`.${specifier.slice(TEST_KIT.length)}`]
  return typeof target === 'string' ? join(TEST_KIT_DIRECTORY, target) : null
}

/** Capabilities a module has directly or through the relative modules it imports at runtime. */
function capabilityMap() {
  // Each module's own scan is cached; what a file reaches is worked out over the whole graph
  // of support modules it imports, so an import cycle cannot hide a capability.
  const direct = new Map()

  function directOf(file) {
    if (!direct.has(file)) {
      const scanned = scanModule(file)
      const supportImports = scanned.imports
        .map((specifier) => resolveImport(file, specifier))
        .filter((target) => target && isSupportModule(target))
      direct.set(file, { scanned, supportImports })
    }
    return direct.get(file)
  }

  const results = new Map()

  return (file) => {
    if (results.has(file)) {
      return results.get(file)
    }
    const { scanned, supportImports } = directOf(file)
    const capabilities = new Set(scanned.capabilities)
    const seen = new Set([file])
    const pending = [...supportImports]
    while (pending.length > 0) {
      const support = pending.pop()
      if (seen.has(support)) {
        continue
      }
      seen.add(support)
      const reached = directOf(support)
      for (const capability of reached.scanned.capabilities) {
        capabilities.add(capability)
      }
      pending.push(...reached.supportImports)
    }
    const result = { capabilities, scanned, supportImports }
    results.set(file, result)
    return result
  }
}

function isSupportModule(file) {
  const parts = file.split(sep)
  const tests = parts.lastIndexOf('tests')
  // A test is a test wherever it sits: beside a support module, or in the test kit's source, which
  // is support for every other package's tests.
  if (tests >= 0 && (parts[tests + 1] === 'support' || parts[tests + 1] === 'fixtures')) {
    return !TEST_LIKE.test(file)
  }
  if (file.startsWith(join(TEST_KIT_DIRECTORY, 'src') + sep)) {
    return !TEST_LIKE.test(file)
  }
  const root = packageRoot(file)
  return root !== null && file.startsWith(join(root, 'src', 'test') + sep)
}

function recordAllowances(report, source, file, intake = false) {
  const { allowances, problems } = headerAllowances(source)
  for (const { capability, reason } of allowances) {
    if (intake) {
      report.add('intake-allow', file)
      continue
    }
    report.allowances.push({ file, capability, reason })
  }
  for (const problem of problems) {
    report.add('malformed-allow', `${file} ${problem}`)
  }
}

function isNodeTestFile(file) {
  return /\.test\.(?:ts|mts|mjs|cjs)$/.test(file)
}

// A file named like a test, whatever its runner.
const TEST_LIKE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

// The CI script that runs each tier's tests.
const TIER_SCRIPTS = {
  local: 'test',
  pg: 'test:pg',
  process: 'test:functional:parallel',
  serial: 'test:functional:serial',
}

// Intake has separate unit and policy owners. Other packages use their aggregate script.
// `tooling/tests/test-placement.test.mjs` checks each is named in a workflow.
const CI_TEST_SCRIPTS = [
  'test',
  'test:deep',
  'test:pg',
  'test:functional:parallel',
  'test:functional:serial',
]

// A deep test is too slow for the local loop: CI runs it through `test:deep`, and `test` leaves it out.
const DEEP_TEST = /\.deep\.test\.ts$/

const INTAKE_CI_SCRIPTS = [
  'test:unit',
  'test:policy',
  'test:pg',
  'test:functional:parallel',
  'test:functional:serial',
]

/**
 * The globs of the Vitest projects a script runs: those it names with `--project`, the project
 * a duration shard runner names, or every project of the package. A file kept on the built-in
 * runner is inside them and no project runs it, so `collectors` leaves it to the script that
 * names it.
 */
function vitestGlobs(script, packageName) {
  const projects = PROJECTS[packageName] ?? []
  const globs = []
  for (const command of script.split('&&')) {
    const parsed = words(command)
    const sharded = durationShardProject(parsed)
    if (sharded !== null) {
      // A refused shard command owns no file, the same as a Vitest argument the check cannot read.
      if (sharded.refused) {
        continue
      }
      const project = projects.find((candidate) => candidate.name === sharded.project)
      if (project) {
        globs.push(...project.include)
      }
      continue
    }
    if (!isVitestRun(parsed.tokens)) {
      continue
    }
    // An argument the collection check cannot read may narrow the run, so it owns no file here.
    const { named, refused } = vitestCommand(parsed, projects)
    if (refused.length > 0) {
      continue
    }
    for (const project of projects) {
      if (named.length === 0 || named.includes(project.name)) {
        globs.push(...project.include)
      }
    }
  }
  return globs
}

/** The test files each CI script selects, as patterns over package-relative paths. */
function collectedPatterns(directory, packageName) {
  const owners = packageName === 'intake-server' ? INTAKE_CI_SCRIPTS : CI_TEST_SCRIPTS
  const manifest = join(directory, 'package.json')
  if (!existsSync(manifest)) {
    return null
  }
  const scripts = JSON.parse(readFileSync(manifest, 'utf8')).scripts ?? {}
  const kept = keptOnNodeTest(packageName)
  const patterns = new Map()
  const add = (name, pattern) => patterns.set(name, [...(patterns.get(name) ?? []), pattern])
  for (const [name, own] of Object.entries(scripts)) {
    if (!owners.includes(name)) {
      continue
    }
    const script = withCalledScripts(own, scripts)
    for (const glob of vitestGlobs(script, packageName)) {
      add(name, { glob, kept })
    }
    for (const token of script.split(/\s+/)) {
      const quoted = /^['"]/.test(token)
      const path = token.replace(/^['"]|['"]$/g, '')
      if ((path.startsWith('tests/') || path.startsWith('src/')) && TEST_LIKE.test(path)) {
        // Unquoted, the shell expands it first, and its `**` matches one level, like `*`.
        add(name, { glob: quoted ? path : path.replaceAll('**', '*'), kept: [] })
      }
    }
  }
  return patterns
}

/** A script with each `pnpm run <name>` it makes replaced by that script, so its files count. */
function withCalledScripts(script, scripts, seen = []) {
  return script
    .split('&&')
    .map((command) => {
      const called = /^\s*pnpm run (\S+)\s*$/.exec(command)?.[1]
      return called && typeof scripts[called] === 'string' && !seen.includes(called)
        ? withCalledScripts(scripts[called], scripts, [...seen, called])
        : command
    })
    .join(' && ')
}

/** The CI scripts whose globs select a package-relative path. */
function collectors(patterns, path) {
  return [...patterns]
    .filter(([, globs]) =>
      globs.some(({ glob, kept }) => matchesGlob(path, glob) && !kept.includes(path)),
    )
    .map(([name]) => name)
}

function checkPackage(pkg, capabilitiesOf, report) {
  const testsDirectory = join(pkg.directory, 'tests')
  // Every file named like a test, anywhere in the package, must be one a CI script runs; any
  // other silently stops running.
  const patterns = collectedPatterns(pkg.directory, pkg.name)
  const candidates = walk(pkg.directory, (file) => TEST_LIKE.test(file), NOT_TESTS, {
    dotDirectories: true,
  })
  for (const candidate of candidates) {
    const path = relative(pkg.directory, candidate).split(sep).join('/')
    if (patterns && collectors(patterns, path).length === 0) {
      report.add('uncollected-test', path)
    } else if (!isNodeTestFile(candidate)) {
      // Only `*.test.ts` files are placed and tier-checked, so no other name may run.
      report.add('unknown-test-name', path)
    }
  }
  const intake = pkg.name === 'intake-server'
  const files = candidates.filter((file) => isNodeTestFile(file) && !isSupportModule(file))
  for (const file of files) {
    const relativeFile = relative(pkg.directory, file).split(sep).join('/')
    const segments = relativeFile.split('/').slice(1)
    const first = testKind(pkg.name, relativeFile)
    const tier = pkg.tierOf[first] ?? 'local'
    const { capabilities, scanned, supportImports } = capabilitiesOf(file)
    recordAllowances(report, scanned.source, relativeFile, intake)

    if (!pkg.kinds.includes(first)) {
      report.add('unknown-kind', relativeFile)
      continue
    }
    if (relativeFile.startsWith('tests/')) {
      // Directly in an area: `tests/<area>/<file>`.
      if (segments.length !== 2 || RETIRED_DIRECTORIES.has(segments[0])) {
        report.add('legacy-location', relativeFile)
      }
      if (pkg.kindsUnderTests && !pkg.kindsUnderTests.includes(first)) {
        report.add('belongs-in-src', relativeFile)
      }
    } else if (
      !relativeFile.startsWith('src/') ||
      !walk(dirname(file), (f) => f.endsWith('.ts') && !isNodeTestFile(f)).length
    ) {
      report.add('missing-source', relativeFile)
    }
    // A placed file runs in its tier's CI job and no other.
    const runBy = patterns ? collectors(patterns, relativeFile) : []
    // An intake file kept on the built-in runner is run by the script the serial job calls. The
    // intake server has a script for each local kind; another package's `test` runs them all.
    const collector =
      intake && keptOnNodeTest(pkg.name).includes(relativeFile)
        ? TIER_SCRIPTS.serial
        : intake && tier === 'local'
          ? 'test:' + first
          : !intake && DEEP_TEST.test(relativeFile)
            ? 'test:deep'
            : TIER_SCRIPTS[tier]
    if (runBy.length > 0 && !(runBy.length === 1 && runBy[0] === collector)) {
      report.add('wrong-tier-script', relativeFile)
    }
    // A local file may import the driver to stub it; reaching database support needs a server.
    const reachesDatabaseSupport = supportImports.some((support) =>
      capabilitiesOf(support).capabilities.has('db'),
    )
    if (tier === 'local' && reachesDatabaseSupport) {
      report.add('local-reaches-db', relativeFile)
    }
    // An intake integration test needs a real database or the assembled HTTP app.
    const assembled = pkg.subjectPlacement && capabilities.has('app')
    if (tier === 'pg' && !capabilities.has('db') && !assembled) {
      report.add('pg-without-db', relativeFile)
    }
    if (intake && tier === 'pg' && capabilities.has('process')) {
      report.add('integration-reaches-process', relativeFile)
    }
    if (first === 'unit' || first === 'policy') {
      const forbidden = intake ? ['process'] : UNIT_FORBIDDEN
      const effectful = supportImports.some((support) =>
        forbidden.some((capability) => capabilitiesOf(support).capabilities.has(capability)),
      )
      if (effectful) {
        report.add('unit-imports-effectful-support', relativeFile)
      }
      if (pkg.subjectPlacement && capabilities.has('app')) {
        report.add('unit-assembles-app', relativeFile)
      }
    }
  }
  if (pkg.subjectPlacement) {
    const underTests = files
      .map((file) => relative(pkg.directory, file).split(sep).join('/'))
      .filter((file) => file.startsWith('tests/'))
    checkPlacementRegister(pkg.directory, underTests, report)
  }
}

/** Whether a register entry gives a valid reason for its file to sit under `tests/`. */
function validPlacementEntry(entry, packageDirectory) {
  if (typeof entry.why !== 'string' || entry.why.trim() === '') {
    return false
  }
  if (entry.reason === 'vm-mounted') {
    return true
  }
  if (entry.reason === 'cross-area') {
    const areas = Array.isArray(entry.areas) ? entry.areas : []
    const source = join(packageDirectory, 'src')
    const real = areas.every(
      (area) =>
        area === '.' ||
        (typeof area === 'string' &&
          /^[a-z-]+$/.test(area) &&
          existsSync(join(source, area)) &&
          statSync(join(source, area)).isDirectory()),
    )
    return real && new Set(areas).size === areas.length && areas.length >= 2
  }
  if (entry.reason === 'outside-src' && typeof entry.subject === 'string') {
    const repository = dirname(packageDirectory)
    const subject = resolve(repository, entry.subject)
    const inside = subject.startsWith(repository + sep)
    const underSource = subject.startsWith(join(packageDirectory, 'src') + sep)
    return inside && !underSource && existsSync(subject)
  }
  return false
}

/** The register's entries, or null when the file is not a JSON list of objects. */
function readPlacementRegister(registerFile) {
  if (!existsSync(registerFile)) {
    return []
  }
  try {
    const entries = JSON.parse(readFileSync(registerFile, 'utf8'))
    const objects =
      Array.isArray(entries) && entries.every((entry) => entry && typeof entry === 'object')
    return objects ? entries : null
  } catch {
    return null
  }
}

/** A package's register: every test under its `tests/` is listed once, with a valid reason. */
function checkPlacementRegister(packageDirectory, testFiles, report) {
  const registerFile = join(packageDirectory, PLACEMENT_REGISTER)
  const entries = readPlacementRegister(registerFile)
  if (!entries) {
    report.add('invalid-placement-entry', PLACEMENT_REGISTER)
    return
  }
  const smokeDirectory = join(dirname(packageDirectory), SMOKE_SCRIPTS)
  const smokeFiles = existsSync(smokeDirectory)
    ? walk(smokeDirectory, (file) => file.endsWith('.sh'))
    : []
  const smokeScripts = smokeFiles.map((file) => readFileSync(file, 'utf8')).join('\n')
  const listed = new Map()
  for (const entry of entries) {
    listed.set(entry.file, [...(listed.get(entry.file) ?? []), entry])
  }
  for (const file of testFiles) {
    if (!listed.has(file)) {
      report.add('unlisted-tests-file', file)
    }
  }
  for (const [file, fileEntries] of listed) {
    if (!testFiles.includes(file)) {
      report.add('stale-placement-entry', String(file))
      continue
    }
    const [entry] = fileEntries
    if (fileEntries.length > 1 || !validPlacementEntry(entry, packageDirectory)) {
      report.add('invalid-placement-entry', file)
    } else if (entry.reason === 'vm-mounted' && !smokeScripts.includes(file)) {
      report.add('unmounted-vm-entry', file)
    }
  }
}

function checkFrontend(capabilitiesOf, report, frontend) {
  const files = walk(join(frontend, 'src'), (file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))
  for (const file of files) {
    const relativeFile = relative(frontend, file).split(sep).join('/')
    if (!FRONTEND_TEST_NAME.test(file)) {
      report.add('unknown-test-name', relativeFile)
      continue
    }
    const { scanned, supportImports } = capabilitiesOf(file)
    recordAllowances(report, scanned.source, relativeFile)
    const unitLike = extname(file) === '.ts'
    if (unitLike && scanned.hasJsx) {
      report.add('jsx-in-unit-file', relativeFile)
    }
    if (unitLike) {
      const effectful = supportImports.some((support) =>
        UNIT_FORBIDDEN.some((capability) => capabilitiesOf(support).capabilities.has(capability)),
      )
      if (effectful) {
        report.add('unit-imports-effectful-support', relativeFile)
      }
      if (capabilitiesOf(file).capabilities.has('worker-fixture')) {
        report.add('worker-fixture-in-guarded-file', relativeFile)
      }
    }
    if (capabilitiesOf(file).capabilities.has('concurrent-tests')) {
      report.add('concurrent-tests', relativeFile)
    }
  }
}

/**
 * Checks the given packages; the repository's packages and frontend when none are given.
 * `frontend` is a frontend directory to check, `true` for the repository's, or `false`.
 */
function checkPackages(packages = PACKAGES, { frontend = packages === PACKAGES } = {}) {
  const capabilitiesOf = capabilityMap()
  const report = {
    findings: [],
    allowances: [],
    add(rule, file) {
      this.findings.push({ rule, file })
    },
  }
  for (const pkg of packages) {
    checkPackage(pkg, capabilitiesOf, report)
  }
  if (frontend) {
    checkFrontend(capabilitiesOf, report, frontend === true ? FRONTEND : frontend)
  }
  return { findings: report.findings, allowances: report.allowances }
}

/**
 * The runner arguments of a package test script with its file arguments replaced, and its
 * `--import` paths made absolute, so a fixture can run exactly as the script does.
 */
function scriptRunnerArguments(script, packageDirectory, files) {
  // Optional `${VAR:+...}` arguments (CI reporters) are left out, and `${VAR:-default}` takes its
  // default, as with the variable unset.
  const tokens = script
    .replace(/\$\{[A-Z_]+:\+[^}]*\}/g, ' ')
    .replace(/\$\{[A-Z_]+:-([^}]*)\}/g, '$1')
    .trim()
    .split(/\s+/)
  if (tokens[0] === 'tsx' || tokens[0] === 'node') {
    tokens.shift()
  }
  const runnerArguments = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    // Fixtures supply their own reporter. Drop both members of every reporter pair.
    if (/^--test-reporter(?:-destination)?=/.test(token)) {
      continue
    }
    if (token === '--import') {
      runnerArguments.push(token, absoluteImport(tokens[index + 1], packageDirectory))
      index += 1
    } else if (token.startsWith('--import=')) {
      runnerArguments.push(`--import=${absoluteImport(token.slice(9), packageDirectory)}`)
    } else if (token.startsWith('-')) {
      runnerArguments.push(token)
    }
  }
  return [...runnerArguments, ...files]
}

function absoluteImport(specifier, packageDirectory) {
  return specifier.startsWith('.') ? resolve(packageDirectory, specifier) : specifier
}

function main() {
  const { findings, allowances } = checkPackages()
  for (const allowance of allowances) {
    console.log(`allowed: ${allowance.file} ${allowance.capability} (${allowance.reason})`)
  }
  for (const finding of findings) {
    console.error(`${finding.rule}: ${finding.file}`)
  }
  if (findings.length > 0) {
    console.error(`test placement: ${findings.length} finding(s). See TESTING.md, "Placement".`)
    process.exitCode = 1
    return
  }
  console.log('test placement: ok')
}

module.exports = {
  collectors,
  collectedPatterns,
  CI_TEST_SCRIPTS,
  INTAKE_CI_SCRIPTS,
  PACKAGES,
  capabilityMap,
  checkPackages,
  isSupportModule,
  validPlacementEntry,
  scriptRunnerArguments,
  scanModule,
}

if (require.main === module) {
  main()
}
