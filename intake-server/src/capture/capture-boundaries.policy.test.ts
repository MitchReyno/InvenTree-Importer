import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import ts from 'typescript'
import { describe } from 'node:test'

describe('capture-boundaries', () => {
  const NON_LITERAL = '<non-literal>'
  // A loader made by createRequire can take any alias, so the boundary forbids the factory itself.
  const LOADER_FACTORY = '<createRequire>'
  const LOADER_MODULES = new Set(['module', 'node:module'])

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

  /** Every module a file loads: imports, re-exports, `import x = require()`, `import()`, `require()` and `createRequire`. */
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
      } else if (ts.isIdentifier(node) && node.text === 'createRequire') {
        modules.push(LOADER_FACTORY)
      }
      ts.forEachChild(node, visit)
    }

    visit(source)
    return modules
  }

  function forbiddenModules(fileName: string, text: string): string[] {
    return importedModules(fileName, text).filter(
      (specifier) =>
        specifier === NON_LITERAL ||
        specifier === LOADER_FACTORY ||
        LOADER_MODULES.has(specifier) ||
        specifier.includes('operator-review'),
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
    const aliased = [
      "import { createRequire } from 'node:module'",
      'const load = createRequire(import.meta.url)',
      "load('#/operator-review/repository.ts')",
    ].join('\n')
    assert.ok(forbiddenModules('fixture.ts', aliased).length > 0, aliased)
    const factory = "const load = (await import('node:module')).createRequire(import.meta.url)"
    assert.ok(forbiddenModules('fixture.ts', factory).length > 0, factory)
    const comment = "// import { review } from '#/operator-review/repository.ts'\n"
    assert.deepEqual(forbiddenModules('fixture.ts', comment), [])
  })

  test('record edits change review state through Part material, not by calling operator review', async () => {
    // The record-edit path runs through capture's services and the repositories they call; the
    // dispatch (`applyLockedCaptureEdit`) and its handler (`applyRecordEdit`) are in capture.service.ts.
    const directory = new URL('./', import.meta.url)
    const files = (await readdir(directory, { recursive: true }))
      .filter((name) => /\.(service|repository)\.ts$/.test(name))
      .sort()
    assert.ok(files.includes('capture.service.ts'))
    for (const name of files) {
      const path = new URL(name, directory)
      const text = await readFile(path, 'utf8')
      assert.ok(importedModules(path.pathname, text).length > 0, name)
      assert.deepEqual(forbiddenModules(path.pathname, text), [], name)
    }
  })
})
