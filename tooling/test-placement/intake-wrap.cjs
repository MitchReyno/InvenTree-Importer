// Keep the original source text (including comments and raw template strings).
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const prettier = require('prettier')

function unsafe(node) {
  if (
    ts.isIdentifier(node) &&
    node.text === 'describe' &&
    !ts.isImportSpecifier(node.parent) &&
    ts.isDeclarationName(node)
  ) {
    return true
  }
  if (ts.isFunctionLike(node)) {
    return node.name?.text === 'describe'
  }
  return (
    ts.isAwaitExpression(node) ||
    (ts.isForOfStatement(node) && !!node.awaitModifier) ||
    ts.forEachChild(node, unsafe)
  )
}

async function wrap(code, file) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const imports = []
  const body = []
  let hasDescribe = false
  for (const statement of source.statements) {
    if (
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
      unsafe(statement)
    ) {
      return null
    }
    let text = statement.getFullText()
    if (!ts.isImportDeclaration(statement)) {
      body.push(text)
      continue
    }
    if (statement.moduleSpecifier.text === 'node:test') {
      const clause = statement.importClause
      if (clause?.name) {
        if (clause.name.text !== 'test' || clause.namedBindings) {
          return null
        }
        text = text.replace(/import\s+test\s+from/, 'import { describe, test } from')
        hasDescribe = true
      } else if (clause?.namedBindings?.elements?.some((e) => e.name.text === 'describe')) {
        hasDescribe = true
      }
    }
    imports.push(text)
  }
  if (!hasDescribe) {
    imports.push("\nimport { describe } from 'node:test'")
  }
  const subject = path
    .basename(file)
    .replace(/(?:\.policy|\.integration|\.functional(?:\.serial)?)?\.test\.ts$/, '')
  const content =
    imports.join('') +
    '\n\ndescribe(' +
    JSON.stringify(subject) +
    ', () => {\n' +
    body.join('') +
    source.endOfFileToken.getFullText() +
    '\n})\n'
  return prettier.format(content, { ...(await prettier.resolveConfig(file)), filepath: file })
}

async function main() {
  for (const { to } of require('./intake-classification.json')) {
    const file = path.join('intake-server', to)
    const result = await wrap(fs.readFileSync(file, 'utf8'), file)
    if (result === null) {
      console.error('Wrap manually:', file)
      process.exitCode = 1
    } else {
      fs.writeFileSync(file, result)
    }
  }
}
if (require.main === module) {
  void main()
}
module.exports = { wrap }
