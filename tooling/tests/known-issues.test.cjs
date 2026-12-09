'use strict'

const assert = require('node:assert/strict')
const { chmodSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const { checkKnownIssues, issueFromNode, readTracked } = require('../known-issues/check.cjs')

// Built at runtime so this file is not itself a live TODO.
function todo(number) {
  return ['TODO', `(#${number})`].join('')
}

function oldTodo(id) {
  return ['TODO', `(${id})`].join('')
}

function issue(number, { state = 'OPEN', labels = ['known-issue'], priority = 'Medium' } = {}) {
  return { number, state, priority, labels: labels.map((name) => ({ name })) }
}

const issues = [
  issue(1, { priority: 'High' }),
  issue(2, { state: 'CLOSED' }),
  issue(3, { priority: 'Low', state: 'open' }),
]

test('TODOs naming open known issues pass', () => {
  const files = [{ path: 'a.ts', text: `// ${todo(1)}: wrong\n// ${todo(3)}: later` }]

  assert.deepEqual(checkKnownIssues(issues, files), [])
})

test('a TODO naming a missing or closed issue fails with its location', () => {
  const text = ['x', todo(2), todo(9)].join('\n')

  assert.deepEqual(checkKnownIssues(issues, [{ path: 'a.ts', text }]), [
    `a.ts:2: ${todo(2)} names a closed issue`,
    `a.ts:3: ${todo(9)} names no known-issue`,
  ])
})

test('a TODO in the old file-id form fails', () => {
  const text = `// ${oldTodo('KI-018')}: still the file id`

  assert.deepEqual(checkKnownIssues(issues, [{ path: 'a.ts', text }]), [
    `a.ts:1: ${oldTodo('KI-018')} is not an issue number; use TODO(#n)`,
  ])
})

test('a known issue needs the known-issue label and a Priority field, not a priority label', () => {
  const files = [
    issue(10, { labels: ['priority: High'], priority: 'High' }),
    issue(11, { priority: null }),
    issue(12, { labels: ['known-issue', 'priority: Low'], priority: 'Low' }),
    issue(13, { priority: 'Urgent' }),
    issue(14),
    issue(14),
  ]

  assert.deepEqual(checkKnownIssues(files, []), [
    '#10 has no known-issue label',
    '#10 has a priority label (priority: High)',
    '#11 has Priority none',
    '#12 has a priority label (priority: Low)',
    '#13 has Priority "Urgent"',
    '#14 is listed more than once',
  ])
})

test('string labels are accepted', () => {
  const listed = [{ number: 4, state: 'OPEN', labels: ['known-issue'], priority: 'Critical' }]

  assert.deepEqual(checkKnownIssues(listed, [{ path: 'a.ts', text: todo(4) }]), [])
})

test('a GraphQL issue node keeps the Priority field and its labels', () => {
  const node = {
    number: 7,
    state: 'OPEN',
    labels: { nodes: [{ name: 'known-issue' }] },
    issueFieldValues: {
      nodes: [
        {},
        { name: 'High', field: { name: 'Priority' } },
        { name: 'Low', field: { name: 'Effort' } },
      ],
    },
  }

  assert.deepEqual(issueFromNode(node), {
    number: 7,
    state: 'OPEN',
    labels: ['known-issue'],
    priority: 'High',
  })
  assert.equal(
    issueFromNode({
      number: 8,
      state: 'CLOSED',
      labels: { nodes: [] },
      issueFieldValues: { nodes: [] },
    }).priority,
    null,
  )
})

test('a tracked file missing from the working tree is skipped, but an unreadable one fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'known-issues-'))
  try {
    writeFileSync(join(root, 'kept.ts'), 'kept')
    writeFileSync(join(root, 'locked.ts'), 'unseen')
    assert.deepEqual(readTracked(root, ['kept.ts', 'deleted.ts']), [
      { path: 'kept.ts', text: 'kept' },
    ])
    chmodSync(join(root, 'locked.ts'), 0o000)
    assert.throws(() => readTracked(root, ['locked.ts']), /cannot read locked\.ts/)
  } finally {
    chmodSync(join(root, 'locked.ts'), 0o600)
    rmSync(root, { recursive: true })
  }
})
