import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import ts from 'typescript'

/** The initializer of the top-level `const name` in a source file, parsed so comments cannot match. */
export async function declaredConstant(path: string, name: string): Promise<ts.Expression> {
  const text = await readFile(path, 'utf8')
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue
    }
    for (const declaration of statement.declarationList.declarations) {
      const matches = ts.isIdentifier(declaration.name) && declaration.name.text === name
      if (matches && declaration.initializer) {
        return declaration.initializer
      }
    }
  }
  assert.fail(`${path} declares ${name}`)
}

/** The runtime value of a string constant written as a quoted string or plain template. */
export async function declaredString(path: string, name: string): Promise<string> {
  const initializer = await declaredConstant(path, name)
  const isPlainString =
    ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)
  assert.ok(isPlainString, `${name} is a plain string in ${path}`)
  return initializer.text
}
