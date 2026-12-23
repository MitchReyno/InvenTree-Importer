'use strict'

// Which source files owe an integration or a functional test, read from each file's name, calls
// and run-time imports. See TESTING.md, "What a change ships".

const { basename } = require('node:path')

const ts = require('typescript')

const { exportedCode } = require('./classify.cjs')
const { PACKAGES } = require('./inventory.cjs')
const { resolveImport, runtimeImports } = require('./imports.cjs')

// The kind of test each trigger owes.
const OWED = {
  sql: 'integration-test',
  route: 'integration-test',
  workflow: 'integration-test',
  transport: 'integration-test',
  process: 'functional-test',
}

// A file with one of these is left out of the written-lines rule: only a real database or an
// assembled app runs most of its lines.
const UNMEASURED_TRIGGERS = ['sql', 'route', 'workflow']

// The helpers of the intake server's `src/db/` that run a query. The register lists the rest.
const QUERY_HELPERS = ['queryDatabase', 'executeDatabaseQuery', 'transaction']

const DATABASE_DIRECTORY = 'src/db/'
const WORKFLOW_SDK = '@dbos-inc/dbos-sdk'
const PROCESS_MODULES = ['child_process', 'worker_threads']

const isRouteModule = (file) => /^(?:.+-)?routes\.ts$/.test(basename(file))
const isRepository = (file) => file.endsWith('.repository.ts')

/**
 * A file's static imports that load at run time: each `specifier` with the `names` it binds as
 * its module exports them. A default import is `default`, a namespace import `*`, and an import
 * for its effect binds none.
 */
function runtimeBindings(source) {
  const found = []
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) {
      continue
    }
    const clause = statement.importClause
    const names = []
    if (clause && !clause.isTypeOnly) {
      if (clause.name) {
        names.push('default')
      }
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) {
        names.push('*')
      } else if (bindings) {
        for (const element of bindings.elements.filter((named) => !named.isTypeOnly)) {
          names.push((element.propertyName ?? element.name).text)
        }
      }
    }
    if (!clause || names.length > 0) {
      found.push({ specifier: statement.moduleSpecifier.text, names })
    }
  }
  return found
}

/** Whether the file calls `.query(` on something: a client, a pool or a transaction. */
function callsQuery(source) {
  let found = false

  function visit(node) {
    const callee = ts.isCallExpression(node) ? node.expression : null
    if (callee && ts.isPropertyAccessExpression(callee) && callee.name.text === 'query') {
      found = true
    }
    if (!found) {
      ts.forEachChild(node, visit)
    }
  }

  visit(source)
  return found
}

/**
 * The triggers of one inventory file, in the order of `OWED`. `resolve(specifier)` gives the
 * package-relative file an import names, or null.
 *
 * A helper counts when a static import binds it by name. One reached through a namespace import
 * or an `import()` is not seen.
 */
function intakeTriggers(file, text, helpers, resolve) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
  const importsHelper = runtimeBindings(source).some(({ specifier, names }) => {
    const target = names.some((name) => helpers.has(name)) ? resolve(specifier) : null
    return target !== null && target.startsWith(DATABASE_DIRECTORY)
  })
  // Static imports, re-exports, and `import()` and `require()` of a literal.
  const loaded = runtimeImports(text, file).map((specifier) => specifier.replace(/^node:/, ''))
  const imports = (modules) => loaded.some((specifier) => modules.includes(specifier))
  const found = {
    sql: isRepository(file) || callsQuery(source) || importsHelper,
    route: isRouteModule(file),
    workflow: imports([WORKFLOW_SDK]),
    process: imports(PROCESS_MODULES),
  }
  return Object.keys(OWED).filter((trigger) => found[trigger] === true)
}

/**
 * Reads the triggers of a package's files. `triggersOf(file, text)` gives one file's, for a
 * package-relative path: the intake server's are detected, and `contracts`' transport files are
 * the ones the register lists.
 */
function triggerReader(root, name, register) {
  const { directory, aliases } = PACKAGES[name]
  const helpers = new Set([...QUERY_HELPERS, ...register.queryHelpers])
  const transport = new Set(register.transportFiles)

  function triggersOf(file, text) {
    if (transport.has(`${directory}/${file}`)) {
      return ['transport']
    }
    if (name !== 'intake-server') {
      return []
    }
    const resolve = (specifier) => resolveImport(`${root}/${directory}`, aliases, file, specifier)
    return intakeTriggers(file, text, helpers, resolve)
  }

  return { triggersOf }
}

/**
 * Whether an intake-server file with logic owes no unit test, because its integration test is the
 * one that can prove it. That is a repository, whose logic is its SQL, and a route module that
 * exports only `register…` functions, which a unit test may not import.
 */
function owesNoUnitTest(name, file, text) {
  if (name !== 'intake-server') {
    return false
  }
  if (isRepository(file)) {
    return true
  }
  const exported = isRouteModule(file) ? exportedCode(text, file) : []
  return exported.length > 0 && exported.every((item) => /^register[A-Z]/.test(item))
}

module.exports = { OWED, UNMEASURED_TRIGGERS, owesNoUnitTest, triggerReader }
