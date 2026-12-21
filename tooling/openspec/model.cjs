'use strict'
const { existsSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const priorities = ['Critical', 'High', 'Medium', 'Low', 'Unassessed']
const decisions = [
  'Idea',
  'Proposed',
  'Planned',
  'In progress',
  'Blocked',
  'In review',
  'Done',
  'Cancelled',
]
const text = (value) => typeof value === 'string' && value.trim().length > 0
const names = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function validateFields(rows) {
  const byName = new Map()
  const ids = new Set()
  for (const row of rows) {
    const fail = (reason) => {
      throw new Error(row.name + ': ' + reason)
    }
    if (!names.test(row.name) || byName.has(row.name)) {
      fail('ambiguous change name')
    }
    byName.set(row.name, row)
    for (const [field, choices] of Object.entries({
      type: ['Feature', 'Fix', 'Improvement', 'Maintenance'],
      priority: priorities,
      size: ['XS', 'S', 'M', 'L', 'XL', 'Unknown'],
      decision: decisions,
    })) {
      if (field in row && !choices.includes(row[field])) {
        fail('invalid ' + field)
      }
    }
    for (const field of ['legacyIds', 'prerequisites']) {
      if (field in row && (!Array.isArray(row[field]) || !row[field].every(text))) {
        fail('invalid ' + field)
      }
    }
    for (const id of row.legacyIds ?? []) {
      if (!/^BI-\d{3,}$/.test(id) || ids.has(id)) {
        fail('ambiguous legacy ID ' + id)
      }
      ids.add(id)
    }
    for (const key of [
      'blocker',
      'conditions',
      'replacement',
      'evidence',
      'intent',
      'priorChange',
    ]) {
      if (key in row && !text(row[key])) {
        fail('invalid ' + key)
      }
    }
    if ((row.decision === 'Blocked') !== Boolean(row.blocker)) {
      fail('blocked work requires a current blocker only while blocked')
    }
    // Narrative evidence can describe a plan merge, partial delivery or a
    // completed test run. Only an explicit delivery record can close a change.
    if (row.decision === 'Done' || 'delivery' in row) {
      const proof = row.delivery
      if (
        row.decision !== 'Done' ||
        !text(proof?.acceptance) ||
        !text(proof.mergedImplementation) ||
        !/^(?:#[1-9]\d*|[a-f0-9]{7,40})$/.test(proof.mergedImplementation) ||
        Object.keys(proof).some((k) => !['mergedImplementation', 'acceptance'].includes(k))
      ) {
        fail('supply merged implementation and acceptance evidence only for Done')
      }
    }
    if (row.replacement && row.decision !== 'Cancelled') {
      fail('only cancelled work can have a replacement')
    }
  }
  return byName
}

function validate(rows) {
  const byName = validateFields(rows)
  const visited = new Set()
  const stack = new Set()
  function visit(name) {
    if (stack.has(name)) {
      throw new Error('Planning cycle at ' + name)
    }
    if (visited.has(name)) {
      return
    }
    const row = byName.get(name)
    if (!row) {
      throw new Error('Unknown change ' + name)
    }
    stack.add(name)
    for (const dependency of row.prerequisites ?? []) {
      if (byName.get(dependency)?.decision === 'Cancelled') {
        throw new Error(row.name + ' depends on cancelled change ' + dependency)
      }
      visit(dependency)
    }
    if (row.successor) {
      visit(row.successor)
    }
    if (row.replacement) {
      visit(row.replacement)
    }
    stack.delete(name)
    visited.add(name)
  }
  for (const name of byName.keys()) {
    visit(name)
  }
  const rank = (r) => priorities.indexOf(r.priority ?? 'Unassessed')
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

function dirs(base) {
  if (!existsSync(base)) {
    return []
  }
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
}

function dirsFromPaths(paths, prefix, skip) {
  const names = new Set()
  for (const path of paths) {
    if (!path.startsWith(prefix)) {
      continue
    }
    const rest = path.slice(prefix.length)
    // Files such as `.gitkeep` sit beside change directories; only a nested path is a change.
    if (!rest.includes('/')) {
      continue
    }
    const name = rest.split('/')[0]
    if (name && name !== skip && !name.startsWith('.')) {
      names.add(name)
    }
  }
  return [...names]
}

function changePaths(root, paths) {
  const active = paths
    ? dirsFromPaths(paths, 'openspec/changes/', 'archive')
    : dirs(join(root, 'openspec/changes')).filter((n) => n !== 'archive')
  const archived = paths
    ? dirsFromPaths(paths, 'openspec/changes/archive/')
    : dirs(join(root, 'openspec/changes/archive'))
  return [...active, ...archived.map((n) => 'archive/' + n)].map((dir) => ({
    path: 'openspec/changes/' + dir,
    name: dir.replace(/^archive\/(?:\d{4}-\d\d-\d\d-)?/, ''),
    historical: dir.startsWith('archive/'),
  }))
}

module.exports = { changePaths, validate, validateFields, priorities }
