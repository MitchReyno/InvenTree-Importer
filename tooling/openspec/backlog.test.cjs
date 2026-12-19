const test = require('node:test')
const assert = require('node:assert/strict')
const { validate, select } = require('./backlog.cjs')

const one = {
  name: 'one',
  legacyIds: ['BI-001', 'BI-002'],
  priority: 'High',
  completedTasks: 1,
  totalTasks: 1,
}
const two = { name: 'two', prerequisites: ['one'] }
test('multiple old IDs resolve to one owner without inferring delivery', () => {
  const rows = validate([two, one])
  assert.equal(select(rows, 'BI-002')[0].name, 'one')
  assert.equal(select(rows, 'one')[0].decision, undefined)
  assert.equal(rows[1].name, 'two')
})
test('rejects ambiguous or unsupported claims and cycles including replacements', () => {
  for (const fields of [
    { legacyIds: ['BI-001'] },
    { prerequisites: ['missing'] },
    { decision: 'Blocked' },
    { decision: 'Done' },
    { decision: 'Done', evidence: 'tasks checked' },
    { decision: 'Idea', blocker: 'stale' },
    { decision: 'Cancelled', replacement: 'two' },
  ]) {
    assert.throws(() => validate([one, { ...two, ...fields }]))
  }
  assert.throws(() => validate([{ ...one, prerequisites: ['two'] }, two]), /cycle/i)
})

test('the two cancelled legacy entries have different outcomes', () => {
  const rows = validate([
    {
      name: 'antigravity-agent-provider',
      legacyIds: ['BI-007'],
      decision: 'Cancelled',
      historical: true,
    },
    {
      name: 'improve-markdown-readability',
      legacyIds: ['BI-012'],
      decision: 'Cancelled',
      replacement: 'guide-documentation',
      historical: true,
    },
    { name: 'guide-documentation', legacyIds: ['BI-074'] },
  ])
  assert.equal(select(rows, 'BI-007')[0].decision, 'Cancelled')
  assert.equal(select(rows, 'BI-012').at(-1).name, 'guide-documentation')
  assert.equal(select(rows).length, 1)
})

test('a dependency cannot be satisfied by a cancellation', () => {
  assert.throws(() => validate([{ ...one, decision: 'Cancelled' }, two]), /cancelled/)
})

test('a merged plan cannot establish delivery even when it mentions acceptance', () => {
  const plan = {
    name: 'plan-only',
    decision: 'Done',
    evidence: 'Plan accepted and merged in #587. Implementation remains.',
  }
  assert.throws(() => validate([plan]), /acceptance evidence/)
  const delivery = {
    mergedImplementation: '#123',
    acceptance: 'Operator accepted the delivered workflow',
  }
  assert.equal(validate([{ ...plan, delivery }])[0].decision, 'Done')
  for (const invalid of [
    { ...delivery, acceptance: '' },
    { ...delivery, mergedImplementation: 'pending' },
    null,
  ]) {
    assert.throws(() => validate([{ ...plan, delivery: invalid }]), /acceptance evidence/)
  }
  assert.throws(
    () => validate([{ name: 'awaiting', decision: 'Planned', delivery }]),
    /acceptance evidence/,
  )
})
