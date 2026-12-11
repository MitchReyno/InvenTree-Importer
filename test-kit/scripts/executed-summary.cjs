#!/usr/bin/env node
// Prints the executed lines in test logs as a Markdown table, for a workflow summary, and with
// --jsonl writes every line whole, one JSON object a line, for comparing corpora.
// Usage: node test-kit/scripts/executed-summary.cjs [--jsonl <file>] <log>...
// It reads src/executed.ts through Node's native type stripping, so the parser has one source.
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

async function main(args) {
  const jsonlAt = args.indexOf('--jsonl')
  const jsonl = jsonlAt >= 0 ? args[jsonlAt + 1] : undefined
  if (jsonlAt >= 0 && !jsonl) {
    throw new Error('executed_summary_usage: --jsonl needs a file')
  }
  const logs =
    jsonlAt >= 0 ? args.filter((_, index) => index !== jsonlAt && index !== jsonlAt + 1) : args
  const { executedTable, parseExecuted } = await import(
    pathToFileURL(join(__dirname, '..', 'src', 'executed.ts')).href
  )
  const executed = logs.flatMap((file) => parseExecuted(readFileSync(file, 'utf8')))
  if (jsonl) {
    writeFileSync(jsonl, executed.map((line) => `${JSON.stringify(line)}\n`).join(''))
  }
  process.stdout.write(executedTable(executed))
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
