import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import ts from 'typescript'

/** The browser APIs that send a request or open a socket from script. */
export const REQUEST_APIS = ['fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource']

/** The global objects a request API can be reached through, as in `window.fetch`. */
const GLOBALS = new Set(['window', 'globalThis', 'self', 'navigator'])

export type RequestApiUse = { file: string; line: number; api: string }

/** Whether an identifier only names a type, a property key or an import, and calls nothing. */
function namesNothingCallable(node: ts.Identifier) {
  const parent = node.parent
  if (ts.isTypeQueryNode(parent) || ts.isTypeReferenceNode(parent)) {
    return true
  }
  if (ts.isQualifiedName(parent)) {
    return true
  }
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.name === node
  ) {
    return true
  }
  return false
}

/**
 * Every use of a request API in one source file: a bare `fetch`, `new WebSocket`, or one reached
 * through `window`, `globalThis`, `self` or `navigator`. A method of another object, such as the
 * write gate's `gate.fetch`, is not the browser API.
 */
export function requestApiUses(file: string, source: string): RequestApiUse[] {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const uses: RequestApiUse[] = []

  const record = (node: ts.Node, api: string) => {
    const { line } = parsed.getLineAndCharacterOfPosition(node.getStart())
    uses.push({ file, line: line + 1, api })
  }

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && REQUEST_APIS.includes(node.text)) {
      const parent = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        const owner = parent.expression
        if (node.text === 'sendBeacon' || (ts.isIdentifier(owner) && GLOBALS.has(owner.text))) {
          record(node, node.text)
        }
      } else if (!namesNothingCallable(node)) {
        record(node, node.text)
      }
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      REQUEST_APIS.includes(node.argumentExpression.text)
    ) {
      record(node, node.argumentExpression.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(parsed)
  return uses
}

/** The app's runtime source files under `root`: tests and test support are left out. */
export function runtimeSources(root: string, directory = root): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'test' && directory === root ? [] : runtimeSources(root, path)
    }
    const runtime =
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.test\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name) &&
      entry.name !== 'test-setup.ts'
    return runtime ? [path] : []
  })
}

/** Every request API use in the app's runtime source, with paths relative to `root`. */
export function requestApiUsesUnder(root: string) {
  return runtimeSources(root).flatMap((path) =>
    requestApiUses(relative(root, path), readFileSync(path, 'utf8')),
  )
}
