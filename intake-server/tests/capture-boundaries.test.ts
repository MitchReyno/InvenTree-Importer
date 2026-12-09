import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const NON_LITERAL = '<non-literal>'

function moduleText(specifier: ts.Node | undefined): string {
  if (specifier && ts.isStringLiteralLike(specifier)) {
    return specifier.text
  }
  return NON_LITERAL
}

function isModuleCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) {
    return false
  }
  const isImportCall = node.expression.kind === ts.SyntaxKind.ImportKeyword
  const isRequireCall = ts.isIdentifier(node.expression) && node.expression.text === 'require'
  return isImportCall || isRequireCall
}

/** Every module a file loads: imports, re-exports, `import x = require()`, `import()` and `require()`. */
function importedModules(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const modules: string[] = []

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        modules.push(moduleText(node.moduleSpecifier))
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        modules.push(moduleText(node.moduleReference.expression))
      }
    } else if (isModuleCall(node)) {
      modules.push(moduleText(node.arguments[0]))
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return modules
}

function forbiddenModules(fileName: string, text: string): string[] {
  return importedModules(fileName, text).filter(
    (specifier) => specifier === NON_LITERAL || specifier.includes('operator-review'),
  )
}

test('every import form that reaches operator review fails the audit', () => {
  const forms = [
    "import { review } from '#/operator-review/repository.ts'",
    "import '#/operator-review/repository.ts'",
    "export { review } from '#/operator-review/repository.ts'",
    "import review = require('#/operator-review/repository.ts')",
    "const review = await import('#/operator-review/repository.ts')",
    "const review = require('#/operator-review/repository.ts')",
    'const review = await import(path)',
  ]
  for (const form of forms) {
    assert.equal(forbiddenModules('fixture.ts', `${form}\n`).length, 1, form)
  }
  const comment = "// import { review } from '#/operator-review/repository.ts'\n"
  assert.deepEqual(forbiddenModules('fixture.ts', comment), [])
})

test('record edits change review state through Part material, not by calling operator review', async () => {
  const path = new URL('../src/capture/repository.ts', import.meta.url)
  const text = await readFile(path, 'utf8')
  assert.ok(importedModules(path.pathname, text).length > 0)
  assert.deepEqual(forbiddenModules(path.pathname, text), [])
})
