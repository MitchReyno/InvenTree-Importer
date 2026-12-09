'use strict'

// Reads [{ kind, module, before, after }] as JSON on stdin and prints one boolean per pair:
// true when both versions parse cleanly, have no compiler directives and have the same tokens, spelled exactly, with the
// same line breaks before each. `--version` prints the loaded compiler's version instead.
// CI_TYPESCRIPT is the path to the pinned typescript package; there is no fallback.

const ts = require(process.env.CI_TYPESCRIPT)

const LINE_BREAK = /[\n\r\u2028\u2029]/

function isJsDoc(node) {
  return node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode
}

/** Comments the compiler acts on: pragmas, triple-slash references and `@ts-` directives. */
function hasDirectives(sourceFile) {
  const lists = [
    sourceFile.referencedFiles,
    sourceFile.typeReferenceDirectives,
    sourceFile.libReferenceDirectives,
    sourceFile.amdDependencies,
    sourceFile.commentDirectives,
  ]
  const listed = lists.some((list) => list !== undefined && list.length > 0)
  const pragmas = sourceFile.pragmas !== undefined && sourceFile.pragmas.size > 0
  return listed || pragmas || sourceFile.checkJsDirective !== undefined
}

const SCRIPT_KINDS = {
  ts: [ts.ScriptKind.TS, 'file.ts'],
  tsx: [ts.ScriptKind.TSX, 'file.tsx'],
  js: [ts.ScriptKind.JS, 'file.js'],
}

/** Each non-comment token's exact text, and whether a line break precedes it (for ASI). */
function tokens(text, kind, module) {
  const script = SCRIPT_KINDS[kind]
  if (script === undefined) {
    return null
  }
  const [scriptKind, fileName] = script
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    {
      languageVersion: ts.ScriptTarget.Latest,
      impliedNodeFormat: module ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
    },
    true,
    scriptKind,
  )
  if (sourceFile.parseDiagnostics.length > 0 || hasDirectives(sourceFile)) {
    return null
  }
  const found = []

  function visit(node) {
    if (isJsDoc(node)) {
      return
    }
    const children = node.getChildren(sourceFile)
    if (children.length === 0) {
      const lineBreak = LINE_BREAK.test(text.slice(node.getFullStart(), node.getStart(sourceFile)))
      found.push([node.kind, node.getText(sourceFile), lineBreak])
      return
    }
    for (const child of children) {
      visit(child)
    }
  }

  visit(sourceFile)
  return JSON.stringify(found)
}

function commentOnly({ kind, module, before, after }) {
  const old = tokens(before, kind, module)
  if (old === null) {
    return false
  }
  return old === tokens(after, kind, module)
}

if (process.argv.includes('--version')) {
  process.stdout.write(ts.version)
} else {
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    input += chunk
  })
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify(JSON.parse(input).map(commentOnly)))
  })
}
