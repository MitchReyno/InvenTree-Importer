#!/usr/bin/env node
// Known-issue check: every `TODO(#n)` in tracked files names an open issue with the
// `known-issue` label, and every such issue has a Priority field of Critical, High,
// Medium, or Low. A `priority:` label is redundant with that field, so one is a failure.
// The issue list is current GitHub state, not a copy committed with the tree.
//
// Usage: node tooling/known-issues/check.cjs
'use strict'

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const TODO = /TODO\(#(\d+)\)/g
const OLD_TODO = /TODO\((KI-\d+)\)/g
const PRIORITIES = new Set(['Critical', 'High', 'Medium', 'Low'])
const PRIORITY_LABEL = /^priority: /
const PAGE_LIMIT = 1000
const ISSUES_QUERY = `
  query($owner: String!, $name: String!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      issues(
        first: 100
        states: [OPEN, CLOSED]
        filterBy: { labels: ["known-issue"] }
        after: $cursor
      ) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number
          state
          labels(first: 20) { nodes { name } }
          issueFieldValues(first: 20) {
            nodes {
              ... on IssueFieldSingleSelectValue {
                name
                field { ... on IssueFieldSingleSelect { name } }
              }
            }
          }
        }
      }
    }
  }
`

function labelNames(issue) {
  return issue.labels.map((label) => (typeof label === 'string' ? label : label.name))
}

/** One issue record from a GraphQL node, with `priority` taken from the Priority field. */
function issueFromNode(node) {
  const values = node.issueFieldValues.nodes.filter(Boolean)
  const priority = values.find((value) => value.field && value.field.name === 'Priority')
  return {
    number: node.number,
    state: node.state,
    labels: node.labels.nodes.map((label) => label.name),
    priority: priority ? priority.name : null,
  }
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
    const priorityLabels = names.filter((name) => PRIORITY_LABEL.test(name))
    if (priorityLabels.length > 0) {
      problems.push(`#${issue.number} has a priority label (${priorityLabels.join(', ')})`)
    }
    if (!PRIORITIES.has(issue.priority)) {
      const shown = issue.priority ? JSON.stringify(issue.priority) : 'none'
      problems.push(`#${issue.number} has Priority ${shown}`)
    }
  }
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      const where = `${path}:${index + 1}`
      for (const [, id] of line.matchAll(OLD_TODO)) {
        problems.push(`${where}: TODO(${id}) is not an issue number; use TODO(#n)`)
      }
    })
  }
  for (const { where, number } of todoReferences(files)) {
    const issue = byNumber.get(number)
    if (!issue) {
      problems.push(`${where}: TODO(#${number}) names no known-issue`)
    } else if (String(issue.state).toUpperCase() !== 'OPEN') {
      problems.push(`${where}: TODO(#${number}) names a ${String(issue.state).toLowerCase()} issue`)
    }
  }
  return problems
}

/** Every `TODO(#n)` in `files`, each `{ path, text }`, as `{ where, number }` with `where` at path:line. */
function todoReferences(files) {
  const references = []
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      for (const [, raw] of line.matchAll(TODO)) {
        references.push({ where: `${path}:${index + 1}`, number: Number(raw) })
      }
    })
  }
  return references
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
  const parts = repo.split('/')
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
    throw new Error(`repository must be owner/name, got ${repo}`)
  }
  const [owner, name] = parts
  const issues = []
  let cursor = null
  for (;;) {
    const args = [
      'api',
      'graphql',
      '-f',
      `query=${ISSUES_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
    ]
    if (cursor) {
      args.push('-f', `cursor=${cursor}`)
    }
    const listed = spawnSync('gh', args, { encoding: 'utf8' })
    if (listed.status !== 0) {
      throw new Error(`gh api graphql failed: ${listed.stderr}`)
    }
    const payload = JSON.parse(listed.stdout)
    if (payload.errors) {
      throw new Error(`gh api graphql failed: ${JSON.stringify(payload.errors)}`)
    }
    const connection = payload.data.repository.issues
    for (const node of connection.nodes) {
      issues.push(issueFromNode(node))
    }
    if (issues.length >= PAGE_LIMIT) {
      throw new Error(
        `the known-issue list reached ${PAGE_LIMIT} issues; raise the limit before any are missed`,
      )
    }
    if (!connection.pageInfo.hasNextPage) {
      return issues
    }
    cursor = connection.pageInfo.endCursor
  }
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

module.exports = {
  checkKnownIssues,
  issueFromNode,
  readTracked,
  repository,
  todoReferences,
  trackedFiles,
}
