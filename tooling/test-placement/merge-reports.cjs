#!/usr/bin/env node
'use strict'

// Joins the report of the files kept on the built-in runner to the report of the Vitest run in
// the same job, so the job uploads one case list and one JUnit file. `test:functional:mounted`
// writes its reports beside the job's own, under the same names plus `.mounted`.
//
//   node tooling/test-placement/merge-reports.cjs <inventory.jsonl> <junit.xml>

const { existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')

const SUFFIX = '.mounted'

/** Appends the rows of the second case list to the first, each on its own line. */
function mergeInventories(own, mounted) {
  const rows = (text) => text.split('\n').filter((row) => row.trim() !== '')
  return [...rows(own ?? ''), ...rows(mounted)].map((row) => row + '\n').join('')
}

const CLOSE = '</testsuites>'

/** The `<testsuite>` elements of a JUnit report, as text. A report cut short is refused. */
function suites(junit) {
  const open = /<testsuites\b[^>]*>/.exec(junit)
  if (open?.[0].endsWith('/>')) {
    return ''
  }
  // TODO(#957): a closing tag inside a comment passes for the root's.
  const close = junit.lastIndexOf(CLOSE)
  if (!open || close < open.index) {
    throw new Error('the mounted JUnit report is not a whole <testsuites> document')
  }
  return junit.slice(open.index + open[0].length, close)
}

const count = (text, attribute) =>
  [...text.matchAll(new RegExp(`<testsuite\\b[^>]*\\s${attribute}="(\\d+)"`, 'g'))].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  )

/**
 * Adds the second report's suites to the first, and their counts to the counts on its root. With
 * no first report, `null`, the second is the report, once it has been read as a whole document.
 */
function mergeJunit(own, mounted) {
  const added = suites(mounted)
  if (own === null) {
    return mounted
  }
  // A report with no root holds nothing to keep: a run that stopped before writing it.
  const base = /<testsuites\b[^>]*\/>/.test(own)
    ? own.replace(/<testsuites\b([^>]*)\/>/, `<testsuites$1>${CLOSE}`)
    : own
  const close = base.lastIndexOf(CLOSE)
  if (close < 0) {
    return mounted
  }
  const joined = base.slice(0, close) + added.trim() + '\n' + base.slice(close)
  return joined.replace(/<testsuites\b[^>]*>/, (root) =>
    ['tests', 'failures', 'errors'].reduce(
      (text, attribute) =>
        text.replace(
          new RegExp(`(\\s${attribute}=")(\\d+)(")`),
          (_, before, value, after) => before + (Number(value) + count(added, attribute)) + after,
        ),
      root,
    ),
  )
}

/**
 * Joins `<path>.mounted` into `<path>` and removes it, so a second call adds nothing. With no
 * report of its own, the job's report is the mounted files' one.
 */
function mergeFile(path, merge) {
  const mounted = path + SUFFIX
  if (!existsSync(mounted)) {
    return false
  }
  const own = existsSync(path) ? readFileSync(path, 'utf8') : null
  writeFileSync(path, merge(own, readFileSync(mounted, 'utf8')))
  rmSync(mounted)
  return true
}

function main(argv) {
  const [inventory, junit] = argv
  if (!inventory || !junit || argv.length !== 2) {
    process.stderr.write('usage: merge-reports.cjs <inventory.jsonl> <junit.xml>\n')
    return 2
  }
  let merged
  try {
    merged = [
      mergeFile(inventory, mergeInventories) && inventory,
      mergeFile(junit, mergeJunit) && junit,
    ].filter(Boolean)
  } catch (error) {
    // The file that could not be joined stays where it is, and is uploaded as it was written.
    process.stderr.write(`merge-reports: ${error.message}\n`)
    return 1
  }
  process.stdout.write(
    merged.length > 0
      ? `merged the mounted files' report into ${merged.join(' and ')}\n`
      : 'no mounted report to merge\n',
  )
  return 0
}

module.exports = { SUFFIX, mergeFile, mergeInventories, mergeJunit }

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
