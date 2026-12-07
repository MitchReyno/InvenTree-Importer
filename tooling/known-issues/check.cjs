#!/usr/bin/env node
// Known-issues check: every `TODO(KI-###)` in tracked files names an open entry of
// docs/KNOWN_ISSUES.md, and every entry has a unique ID and a valid status.
//
// Usage: node tooling/known-issues/check.cjs
'use strict'

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const REGISTER = 'docs/KNOWN_ISSUES.md'
const ENTRY = /^#{2,4} (KI-\d{3,}) — /
// A status stands alone or is followed by details in brackets or after a dash.
const STATUS = /^- \*\*Status:\*\* (Open|Planned|Fixed|Won't fix)(?:$| \(| — )/
const TODO = /TODO\((KI-\d{3,})\)/g
const OPEN = new Set(['Open', 'Planned'])

/** Entries by ID, with their status, and problems with the register itself. */
function parseRegister(text) {
  const entries = new Map()
  const problems = []
  let current
  for (const line of text.split('\n')) {
    const entry = ENTRY.exec(line)
    if (entry) {
      current = entry[1]
      if (entries.has(current)) {
        problems.push(`${REGISTER}: ${current} is listed twice`)
      }
      entries.set(current, undefined)
      continue
    }
    const status = STATUS.exec(line)
    if (current && status && entries.get(current) === undefined) {
      entries.set(current, status[1])
    }
  }
  for (const [id, status] of entries) {
    if (status === undefined) {
      problems.push(`${REGISTER}: ${id} has no valid status`)
    }
  }
  return { entries, problems }
}

/** Problems found in the register and in `files`, each `{ path, text }`. */
function checkKnownIssues(register, files) {
  const { entries, problems } = parseRegister(register)
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      for (const [, id] of line.matchAll(TODO)) {
        const status = entries.get(id)
        if (!entries.has(id)) {
          problems.push(`${path}:${index + 1}: TODO(${id}) names no entry in ${REGISTER}`)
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
  return listed.stdout.split('\0').filter((path) => path && path !== REGISTER)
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
  const problems = checkKnownIssues(readFileSync(join(root, REGISTER), 'utf8'), files)
  for (const problem of problems) {
    console.error(problem)
  }
  process.exitCode = problems.length ? 1 : 0
}

if (require.main === module) {
  main()
}

module.exports = { checkKnownIssues, parseRegister, readTracked }
