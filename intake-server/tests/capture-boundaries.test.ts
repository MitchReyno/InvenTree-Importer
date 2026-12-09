import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

/** Module specifiers a file imports, re-exports or loads dynamically; comments are ignored. */
function importedModules(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const modules: string[] = []

  function visit(node: ts.Node): void {
    const isDeclaration = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
    if (isDeclaration && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      modules.push(node.moduleSpecifier.text)
    }
    const isDynamicImport =
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
    if (isDynamicImport) {
      const [specifier] = node.arguments
      modules.push(specifier && ts.isStringLiteral(specifier) ? specifier.text : '<dynamic>')
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return modules
}

test('record edits change review state through Part material, not by calling operator review', async () => {
  const path = new URL('../src/capture/repository.ts', import.meta.url)
  const modules = importedModules(path.pathname, await readFile(path, 'utf8'))
  assert.ok(modules.length > 0)
  assert.deepEqual(
    modules.filter((specifier) => /operator-review|<dynamic>/.test(specifier)),
    [],
  )
})
