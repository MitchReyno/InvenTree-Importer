'use strict'

// The report and acknowledgement records. Each lists the staged changes it was made for, one
// entry per path naming the exact staged content, so any later edit to a file leaves that file
// uncovered. Records live in the worktree's own git directory and are never committed.

const { mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { gitPath } = require('./git.cjs')

const RECORD_VERSION = 2
const STATE_DIRECTORY = 'impact-analysis'

/** One entry per change: the path, mapped to the whole change, its old and its new content. */
function entriesOf(changes) {
  // fromEntries defines own properties, so a path such as `__proto__` is kept like any other.
  return Object.fromEntries(
    changes.map((change) => {
      const from = change.oldPath ?? 'nothing'
      const before = `${change.oldBlob ?? 'absent'} ${change.oldMode}`
      const after = `${change.newBlob ?? 'deleted'} ${change.newMode}`
      return [change.path, `${change.status} from ${from} ${before} to ${after}`]
    }),
  )
}

/**
 * Paths in `entries` that `record` does not cover: missing from it, or covered for different
 * content. A record may cover more paths than are staged now.
 */
function uncoveredEntries(record, entries) {
  const covered = record ? record.entries : {}
  const uncovered = []
  for (const [path, entry] of Object.entries(entries)) {
    if (!Object.hasOwn(covered, path)) {
      uncovered.push({ path, why: 'not covered' })
    } else if (covered[path] !== entry) {
      uncovered.push({ path, why: 'changed since' })
    }
  }
  return uncovered
}

function recordPath(root, name) {
  return join(gitPath(root, STATE_DIRECTORY), `${name}.json`)
}

function readRecord(root, name) {
  try {
    const record = JSON.parse(readFileSync(recordPath(root, name), 'utf8'))
    return record.version === RECORD_VERSION ? record : null
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

/** Replace the record atomically, so a reader never sees half of one. */
function writeRecord(root, name, fields) {
  const path = recordPath(root, name)
  mkdirSync(gitPath(root, STATE_DIRECTORY), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  const record = { version: RECORD_VERSION, createdAt: new Date().toISOString(), ...fields }
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`)
  renameSync(temporary, path)
  return record
}

module.exports = { entriesOf, readRecord, recordPath, uncoveredEntries, writeRecord }
