'use strict'

// Reads [{ kind, module, before, after }] as JSON on stdin and prints one boolean per pair:
// true when both versions parse cleanly and print the same with comments removed.
// The TypeScript module is loaded from CI_TYPESCRIPT, a path to the pinned package.

const ts = require(process.env.CI_TYPESCRIPT || 'typescript')

function printed(text, kind, module) {
  const sourceFile = ts.createSourceFile(
    kind === 'ts' ? 'file.ts' : 'file.js',
    text,
    {
      languageVersion: ts.ScriptTarget.Latest,
      impliedNodeFormat: module ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
    },
    true,
    kind === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  )
  if (sourceFile.parseDiagnostics.length > 0) {
    return null
  }
  return ts.createPrinter({ removeComments: true }).printFile(sourceFile)
}

function commentOnly({ kind, module, before, after }) {
  const old = printed(before, kind, module)
  if (old === null) {
    return false
  }
  return old === printed(after, kind, module)
}

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  input += chunk
})
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify(JSON.parse(input).map(commentOnly)))
})
