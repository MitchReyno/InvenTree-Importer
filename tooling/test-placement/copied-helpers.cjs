'use strict'

// Refuses a test helper whose body already exists in another intake-server test or support file.
// See intake-server/TESTING.md, "Shared test helpers".

const { createHash } = require('node:crypto')
const { readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, relative, resolve, sep } = require('node:path')
const ts = require('typescript')

const ROOT = resolve(__dirname, '../..')
const ALLOWED = 'tooling/test-placement/copied-helpers.json'

/** Shorter bodies, such as `() => undefined`, say nothing worth sharing. */
const MIN_BODY_CHARACTERS = 60

/** Test files anywhere, and everything under `tests/`, which holds the support modules. */
function helperFiles(root) {
  return ['intake-server/src', 'intake-server/tests'].flatMap((directory) =>
    readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((file) => file.endsWith('.test.ts') || file.startsWith('intake-server/tests/')),
  )
}

/** The name and body of a function declaration, or of a variable that holds a function. */
function namedFunction(node) {
  if (ts.isFunctionDeclaration(node) && node.name && node.body) {
    return { name: node.name.text, body: node.body }
  }
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) {
    return null
  }
  const { initializer } = node
  if (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer)) {
    return null
  }
  return { name: node.name.text, body: initializer.body }
}

/** The code's tokens, so comments, indentation and where Prettier wrapped a line don't matter. */
function tokens(node, source) {
  const found = []
  const visit = (child) => {
    if (ts.isJSDoc(child)) {
      return
    }
    const children = child.getChildren(source)
    if (children.length > 0) {
      children.forEach(visit)
      return
    }
    const text = child.getText(source)
    if (text !== '') {
      found.push(text)
    }
  }
  visit(node)
  return found.filter((token, index) => token !== ',' || !/^[)\]}]$/.test(found[index + 1] ?? ''))
}

/** `{ return x }` and `=> x` are the same body. */
function bodyTokens(body, source) {
  const only = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : null
  let node = only && ts.isReturnStatement(only) && only.expression ? only.expression : body
  while (ts.isParenthesizedExpression(node)) {
    node = node.expression
  }
  return tokens(node, source)
}

/** Every body found in more than one file, keyed by its digest. */
function copiedHelpers(root = ROOT) {
  const bodies = new Map()
  for (const file of helperFiles(root)) {
    const source = ts.createSourceFile(
      file,
      readFileSync(join(root, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    const visit = (node) => {
      const found = namedFunction(node)
      const body = found ? bodyTokens(found.body, source) : []
      if (body.join('').length >= MIN_BODY_CHARACTERS) {
        const digest = createHash('sha256').update(body.join('\n')).digest('hex').slice(0, 16)
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
        const helper = bodies.get(digest) ?? { files: new Map() }
        // A file's repeats are closures over its own cases, so only other files count.
        if (!helper.files.has(file)) {
          helper.files.set(file, { name: found.name, line })
        }
        bodies.set(digest, helper)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return new Map([...bodies].filter(([, helper]) => helper.files.size > 1))
}

function places({ files }) {
  return [...files]
    .map(([file, { name, line }]) => `    ${name}  ${file}:${line}`)
    .sort()
    .join('\n')
}

/** What breaks the rule, given the copies that were there when the check was added. */
function findings(copies, allowed) {
  const listed = new Map(allowed.map((entry) => [entry.body, entry]))
  const added = [...copies]
    .filter(([body, helper]) => helper.files.size > (listed.get(body)?.files ?? 1))
    .map(
      ([, helper]) => `copied-helper: ${helper.files.size} files hold this body\n${places(helper)}`,
    )
  const stale = allowed
    .filter(({ body, files }) => (copies.get(body)?.files.size ?? 1) < files)
    .map(({ name }) => `stale-copied-helper: ${name} has fewer copies than ${ALLOWED} lists`)
  return { added, stale }
}

/** The list with cleared copies taken off. It never gains an entry or a copy. */
function shrunk(copies, allowed) {
  return allowed
    .map((entry) => ({
      ...entry,
      files: Math.min(entry.files, copies.get(entry.body)?.files.size ?? 1),
    }))
    .filter((entry) => entry.files > 1)
}

function serialized(allowed) {
  const rows = allowed.map(
    ({ name, files, body }) =>
      `  { "name": ${JSON.stringify(name)}, "files": ${files}, "body": ${JSON.stringify(body)} }`,
  )
  return rows.length > 0 ? `[\n${rows.join(',\n')}\n]\n` : '[]\n'
}

function main() {
  const path = join(ROOT, ALLOWED)
  const allowed = JSON.parse(readFileSync(path, 'utf8'))
  const copies = copiedHelpers()
  if (process.argv.includes('--update')) {
    writeFileSync(path, serialized(shrunk(copies, allowed)))
  }
  const { added, stale } = findings(copies, JSON.parse(readFileSync(path, 'utf8')))
  for (const finding of [...added, ...stale]) {
    console.error(finding)
  }
  if (added.length > 0) {
    console.error(
      'Keep one definition in the support module that owns it and import it: ' +
        'intake-server/TESTING.md, "Shared test helpers".',
    )
  }
  if (stale.length > 0) {
    console.error(
      'To take cleared copies off: node tooling/test-placement/copied-helpers.cjs --update',
    )
  }
  if (added.length + stale.length > 0) {
    process.exitCode = 1
    return
  }
  console.log('copied helpers: ok')
}

module.exports = { copiedHelpers, findings, serialized, shrunk }

if (require.main === module) {
  main()
}
