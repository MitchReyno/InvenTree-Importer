#!/usr/bin/env node
// Known-issues check: every file in docs/known-issues is a well-formed entry, and every
// `TODO(KI-###)` in tracked files names an open entry. IDs may have gaps: an ID claimed for one
// branch can merge after a higher one claimed for another.
//
// Usage: node tooling/known-issues/check.cjs
'use strict'

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const { ENTRIES, OPEN, isRegisterPath, parseRegister, readRegister } = require('./register.cjs')

const TODO = /TODO\((KI-\d{3,})\)/g

/** Problems found in the register's files, each `{ name, text }`, and in `files`, each `{ path, text }`. */
function checkKnownIssues(registerFiles, files) {
  const { entries, problems } = parseRegister(registerFiles)
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      for (const [, id] of line.matchAll(TODO)) {
        const status = entries.get(id)?.status
        if (!entries.has(id)) {
          problems.push(`${path}:${index + 1}: TODO(${id}) names no entry in ${ENTRIES}`)
        } else if (status && !OPEN.has(status)) {
          problems.push(`${path}:${index + 1}: TODO(${id}) names an entry marked ${status}`)
        }
      }
    })
  }
  return problems
}

function trackedFiles(root) {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed: ${listed.stderr}`)
  }
  return listed.stdout.split('\0').filter((path) => path && !isRegisterPath(path))
}

function readTracked(root, paths) {
  return paths.flatMap((path) => {
    try {
      return [{ path, text: readFileSync(join(root, path), 'utf8') }]
    } catch (error) {
      // A tracked file deleted in the working tree, or a link to a directory, has nothing to check.
      if (error.code === 'ENOENT' || error.code === 'EISDIR') {
        return []
      }
      throw new Error(`cannot read ${path}: ${error.message}`)
    }
  })
}

function main() {
  const root = resolve(__dirname, '../..')
  const files = readTracked(root, trackedFiles(root))
  const problems = checkKnownIssues(readRegister(root), files)
  for (const problem of problems) {
    console.error(problem)
  }
  process.exitCode = problems.length ? 1 : 0
}

if (require.main === module) {
  main()
}

module.exports = { checkKnownIssues, readTracked }
