#!/usr/bin/env node
// Refuses a change to recorded contract history: a ledger may only gain entries at its end, and a
// frozen file may not change or go once the base branch has it.
//
// It reads commits, so commit a change before checking it.
//
// Usage: node tooling/ci/check-ledgers.cjs [--comparison first-parent|merge-base]
'use strict'

const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')
const { isDeepStrictEqual, parseArgs } = require('node:util')

const { MODES, comparisonCommit, fileAt } = require('../test-obligations/comparison.cjs')

/** Each a JSON array whose entries never change once merged. */
const LEDGERS = ['contracts/tests/fixtures/client-write-levels.json']

/** Files, or directories of files, that never change once merged. New files may be added. */
const FROZEN = [
  'contracts/tests/fixtures/inbox-replay-request.json',
  'contracts/tests/fixtures/inbox-receipt-response.json',
]

function parseLedger(text) {
  try {
    const entries = JSON.parse(text)
    return Array.isArray(entries) ? entries : null
  } catch {
    return null
  }
}

/** The blob ID of each file at or under the path in the commit, by the file's path. */
function blobsAt(root, commit, path) {
  const args = ['ls-tree', '-r', '-z', '--full-tree', commit, '--', path]
  const listed = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (listed.status !== 0) {
    throw new Error(`git ls-tree of ${path} at ${commit} failed: ${listed.stderr.trim()}`)
  }
  const rows = listed.stdout.split('\0').filter((row) => row !== '')
  return new Map(
    rows.map((row) => {
      const [details, file] = row.split('\t')
      return [file, details.split(' ')[2]]
    }),
  )
}

/** The text of a file the commit lists, so one that can't be read is a fault, not an absence. */
function textAt(root, commit, path) {
  const text = fileAt(root, commit, path)
  if (text === null) {
    throw new Error(`${path} at ${commit} can't be read`)
  }
  return text
}

function ledgerProblems(root, { base, head }, path) {
  if (!blobsAt(root, head, path).has(path)) {
    return [`${path} is missing. Restore it: later checks compare with its entries.`]
  }
  const entries = parseLedger(textAt(root, head, path))
  if (entries === null) {
    return [`${path} is not a JSON array.`]
  }
  if (!blobsAt(root, base, path).has(path)) {
    return []
  }
  const baseEntries = parseLedger(textAt(root, base, path))
  if (baseEntries === null) {
    return [`${path} at ${base} is not a JSON array.`]
  }
  const changed = baseEntries.findIndex((entry, index) => !isDeepStrictEqual(entry, entries[index]))
  return changed === -1
    ? []
    : [
        `${path}: entry ${changed + 1}, ${JSON.stringify(baseEntries[changed])}, was edited, moved or removed. ` +
          "Put the base branch's entries back as they were. If this branch changes a write, set CLIENT_LEVEL " +
          "to the level after the base's last entry and append an entry for it; contracts' " +
          'client-level.contract.test.ts prints the entry.',
      ]
}

function frozenProblems(root, { base, head }, path) {
  const current = blobsAt(root, head, path)
  if (current.size === 0) {
    return [`${path} is missing. Restore it: a frozen file stays as it was merged.`]
  }
  return [...blobsAt(root, base, path)]
    .filter(([file, blob]) => current.get(file) !== blob)
    .map(([file]) => `${file} was edited or removed. A frozen file stays as it was merged.`)
}

/**
 * What the `head` commit changed in the history the `base` commit holds. Both sides are read from
 * Git, so a link in place of a file is seen as the change it is.
 */
function checkLedgers(root, commits, { ledgers = LEDGERS, frozen = FROZEN } = {}) {
  return [
    ...ledgers.flatMap((path) => ledgerProblems(root, commits, path)),
    ...frozen.flatMap((path) => frozenProblems(root, commits, path)),
  ]
}

function main() {
  const { values } = parseArgs({
    options: { comparison: { type: 'string', default: 'merge-base' } },
  })
  if (!Object.hasOwn(MODES, values.comparison)) {
    throw new Error(`--comparison takes ${Object.keys(MODES).join(' or ')}`)
  }
  const root = resolve(__dirname, '../..')
  const { ref, commit } = comparisonCommit(root, values.comparison)
  const problems =
    commit === null
      ? [`${ref} can't be read, so the ledgers have nothing to be compared with.`]
      : checkLedgers(root, { base: commit, head: 'HEAD' })
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`)
  }
  if (problems.length > 0) {
    process.exitCode = 1
    return
  }
  process.stdout.write(`Ledgers and frozen files keep what ${commit} holds.\n`)
}

module.exports = { FROZEN, LEDGERS, checkLedgers }

if (require.main === module) {
  main()
}
