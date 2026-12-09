#!/usr/bin/env node
// Known-issue check: every `TODO(#n)` in tracked files names an open issue with the
// `known-issue` label, and every such issue carries exactly one priority label.
// The issue list is current GitHub state, not a copy committed with the tree.
//
// Usage: node tooling/known-issues/check.cjs
'use strict'

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const TODO = /TODO\(#(\d+)\)/g
const OLD_TODO = /TODO\((KI-\d+)\)/g
const PRIORITY = /^priority: (Critical|High|Medium|Low)$/
const PAGE_LIMIT = 1000

function labelNames(issue) {
  return issue.labels.map((label) => (typeof label === 'string' ? label : label.name))
}

/** Problems in `issues` (the known-issue list) and in `files`, each `{ path, text }`. */
function checkKnownIssues(issues, files) {
  const problems = []
  const byNumber = new Map()
  for (const issue of issues) {
    if (byNumber.has(issue.number)) {
      problems.push(`#${issue.number} is listed more than once`)
    }
    byNumber.set(issue.number, issue)
    const names = labelNames(issue)
    if (!names.includes('known-issue')) {
      problems.push(`#${issue.number} has no known-issue label`)
    }
    const priorities = names.filter((name) => PRIORITY.test(name))
    if (priorities.length !== 1) {
      const listed = priorities.length ? priorities.join(', ') : 'none'
      problems.push(`#${issue.number} has ${priorities.length} priority labels (${listed})`)
    }
  }
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      const where = `${path}:${index + 1}`
      for (const [, id] of line.matchAll(OLD_TODO)) {
        problems.push(`${where}: TODO(${id}) is not an issue number; use TODO(#n)`)
      }
      for (const [, raw] of line.matchAll(TODO)) {
        const number = Number(raw)
        const issue = byNumber.get(number)
        if (!issue) {
          problems.push(`${where}: TODO(#${number}) names no known-issue`)
        } else if (String(issue.state).toUpperCase() !== 'OPEN') {
          problems.push(
            `${where}: TODO(#${number}) names a ${String(issue.state).toLowerCase()} issue`,
          )
        }
      }
    })
  }
  return problems
}

function repository() {
  if (process.env.GITHUB_REPOSITORY) {
    return process.env.GITHUB_REPOSITORY
  }
  const viewed = spawnSync(
    'gh',
    ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
    { encoding: 'utf8' },
  )
  if (viewed.status !== 0) {
    throw new Error(`gh repo view failed: ${viewed.stderr}`)
  }
  return viewed.stdout.trim()
}

function fetchKnownIssues(repo) {
  const listed = spawnSync(
    'gh',
    [
      'issue',
      'list',
      '--repo',
      repo,
      '--label',
      'known-issue',
      '--state',
      'all',
      '--limit',
      String(PAGE_LIMIT),
      '--json',
      'number,state,labels',
    ],
    { encoding: 'utf8' },
  )
  if (listed.status !== 0) {
    throw new Error(`gh issue list failed: ${listed.stderr}`)
  }
  const issues = JSON.parse(listed.stdout)
  if (issues.length >= PAGE_LIMIT) {
    throw new Error(
      `the known-issue list reached ${PAGE_LIMIT} issues; raise the limit before any are missed`,
    )
  }
  return issues
}

function trackedFiles(root) {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed: ${listed.stderr}`)
  }
  return listed.stdout.split('\0').filter(Boolean)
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
  const issues = fetchKnownIssues(repository())
  const files = readTracked(root, trackedFiles(root))
  const problems = checkKnownIssues(issues, files)
  for (const problem of problems) {
    console.error(problem)
  }
  process.exitCode = problems.length ? 1 : 0
}

if (require.main === module) {
  main()
}

module.exports = { checkKnownIssues, readTracked }
