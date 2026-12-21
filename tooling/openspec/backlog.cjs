'use strict'
const { readFileSync, existsSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { parseArgs } = require('node:util')
const { register } = require('./retirement.cjs')
const { trackedFiles, readTrackedText } = require('../impact-analysis/git.cjs')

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
      'estimate',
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

function select(rows, key, history = false) {
  if (!key) {
    return rows.filter((r) => history || (!r.historical && r.decision !== 'Cancelled'))
  }
  const matches = []
  while (key) {
    const row = rows.find((r) => r.name === key || r.legacyIds?.includes(key))
    if (!row) {
      throw new Error('Unknown change or legacy ID ' + key)
    }
    matches.push(row)
    key = row.replacement
  }
  return matches
}

function dirs(base) {
  if (!existsSync(base)) {
    return []
  }
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
}

function indexTree(root) {
  const paths = trackedFiles(root, { kind: 'index' }).map((entry) => entry.path)
  return {
    paths,
    set: new Set(paths),
    read(path) {
      const text = readTrackedText(root, { kind: 'index' }, path)
      if (text === null) {
        throw new Error('Missing staged file ' + path)
      }
      return text
    },
  }
}

function changePaths(root, tree) {
  const dirsFromIndex = (prefix, skip) => {
    const names = new Set()
    for (const path of tree.paths) {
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
  const base = join(root, 'openspec/changes')
  const active = tree
    ? dirsFromIndex('openspec/changes/', 'archive')
    : dirs(base).filter((n) => n !== 'archive')
  const archived = tree ? dirsFromIndex('openspec/changes/archive/') : dirs(join(base, 'archive'))
  return [...active, ...archived.map((n) => 'archive/' + n)].map((dir) => ({
    path: 'openspec/changes/' + dir,
    name: dir.replace(/^archive\/(?:\d{4}-\d\d-\d\d-)?/, ''),
    historical: dir.startsWith('archive/'),
  }))
}

function change(root, location, progress, tree) {
  const folder = join(root, location.path)
  const has = (file) => {
    if (!tree) {
      return existsSync(join(folder, file))
    }
    const path = location.path + '/' + file
    return file === 'specs'
      ? tree.paths.some((entry) => entry.startsWith(path + '/'))
      : tree.set.has(path)
  }
  const read = (file) =>
    tree ? tree.read(location.path + '/' + file) : readFileSync(join(folder, file), 'utf8')
  const artifacts = [
    'README.md',
    'proposal.md',
    'design.md',
    'tasks.md',
    'specs',
    'notes.md',
  ].filter(has)
  const title =
    artifacts
      .filter((a) => ['README.md', 'proposal.md'].includes(a))
      .map((a) => read(a).match(/^# (.+)$/m)?.[1])
      .find(text) ?? location.name
  const data = has('planning.json') ? JSON.parse(read('planning.json')) : {}
  const fields = [
    'legacyIds',
    'type',
    'priority',
    'size',
    'decision',
    'delivery',
    'prerequisites',
    'conditions',
    'replacement',
    'blocker',
    'evidence',
    'estimate',
    'intent',
    'priorChange',
  ]
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !fields.includes(k))
  ) {
    throw new Error(location.path + ': invalid planning.json')
  }
  const counts = progress
    ? { completedTasks: progress.completedTasks, totalTasks: progress.totalTasks }
    : {}
  return { ...location, title, artifacts, ...counts, ...data }
}

// Transfers are independent of dependency order. Keep every prior owner in
// the archive so later follow-ups can prove the entire chain of custody.
function ownership(rows) {
  const archived = new Map(rows.filter((row) => row.historical).map((row) => [row.name, row]))
  const origins = new Map()
  for (const row of rows) {
    if (
      row.historical &&
      (row.decision || row.legacyIds?.length) &&
      !['Done', 'Cancelled'].includes(row.decision)
    ) {
      throw new Error('Unfinished ' + row.name + ' must retain an active owner')
    }
    const chain = new Set([row.name])
    let current = row
    while (current.priorChange !== undefined) {
      const name = current.priorChange
      if (chain.has(name)) {
        throw new Error('Ownership cycle at ' + name)
      }
      current = archived.get(name)
      if (!current) {
        throw new Error('Missing archived prior change ' + name + ' for ' + row.name)
      }
      chain.add(name)
    }
    origins.set(row.name, chain)
  }
  return origins
}

function inventory(root, progress, history, { staged = false } = {}) {
  const tree = staged ? indexTree(root) : null
  const tasks = new Map(progress.map((row) => [row.name, row]))
  const rows = changePaths(root, tree).map((loc) =>
    change(root, loc, loc.historical ? undefined : tasks.get(loc.name), tree),
  )
  for (const name of tasks.keys()) {
    if (!rows.some((r) => r.name === name && !r.historical)) {
      throw new Error('Missing active change ' + name)
    }
  }
  for (const row of rows) {
    if (!Array.isArray(row.legacyIds ?? [])) {
      throw new Error('Invalid legacy IDs for ' + row.name)
    }
    for (const id of row.legacyIds ?? []) {
      if (!history.some((record) => record.id === id)) {
        throw new Error('Unknown legacy ID ' + id)
      }
    }
  }
  const origins = ownership(rows)
  const missing = []
  for (const record of history) {
    const owner = rows.find((row) => row.legacyIds?.includes(record.id))
    if (owner) {
      if (
        record.cancelled ||
        (record.closed && owner.name !== record.name) ||
        !origins.get(owner.name).has(record.name)
      ) {
        throw new Error('Check reassignment of ' + record.id)
      }
      continue
    }
    if (record.source && !rows.some((row) => row.name === record.name)) {
      rows.push({
        name: record.name,
        title: record.title,
        path: record.source,
        historical: true,
        legacyIds: [record.id],
      })
      continue
    }
    if (record.cancelled) {
      rows.push({
        name: record.name,
        title: record.title,
        path: register,
        historical: true,
        legacyIds: [record.id],
        decision: 'Cancelled',
        ...(record.replacement ? { replacement: record.replacement } : {}),
      })
      continue
    }
    const archived = rows.find((row) => row.historical && row.name === record.name)
    if (!archived || !record.closed) {
      missing.push(record.id)
      continue
    }
    archived.legacyIds ??= []
    archived.legacyIds.push(record.id)
  }
  if (missing.length) {
    throw new Error('Missing active planning owner for ' + missing.join(', '))
  }
  return validate(rows)
}

// Read historical identities only. A historical status never becomes an active decision.
function records(source) {
  const rows = []
  for (const section of source
    .split(/^## Features$/m)
    .at(-1)
    .split(/^#### /m)
    .slice(1)) {
    const header = section.match(/^(BI-\d+) — (.+)/)
    const name = section.match(/^- Change: `([^`]+)`/m)?.[1]
    if (!header || !name || rows.some((r) => r.id === header[1])) {
      throw new Error('Invalid historical entry ' + section.split('\n')[0])
    }
    rows.push({
      id: header[1],
      title: header[2],
      name,
      closed: /^- Status: Done\b/m.test(section),
      cancelled: /^- Status: Cancelled\b/m.test(section),
      ...(header[1] === 'BI-012' ? { replacement: 'guide-documentation' } : {}),
    })
  }
  // This ID was assigned on #1092 before cutover. Its source is evidence of
  // identity only. No work or decision is inferred from an unmerged branch.
  const pending = rows.find((row) => row.id === 'BI-073')
  const name = 'read-proposals-per-lot'
  if (pending && pending.name !== name) {
    throw new Error('Conflicting historical owner for BI-073')
  }
  if (!pending) {
    rows.push({
      id: 'BI-073',
      name,
      title: 'Read proposal values per lot',
      source:
        'https://github.com/MitchReyno/InvenTree-Importer/blob/9336506bdbfe63f7a39048433d23b7fee86647c5/docs/PLANNED_FUNCTIONALITY.md#bi-073--read-proposal-values-per-lot',
    })
  }
  return rows
}

function display(row) {
  const progress = row.totalTasks ? row.completedTasks + '/' + row.totalTasks : 'no task count'
  return [
    [
      row.priority ?? 'Unassessed',
      row.name,
      row.title,
      row.decision ?? (row.historical ? 'Historical' : 'Unassessed'),
      progress,
    ].join(' | '),
    '  ' + [row.path, row.artifacts?.join(', ')].filter(Boolean).join(' · '),
    '  ' + [row.type ?? 'Unassessed', row.size ?? 'Unknown', ...(row.legacyIds ?? [])].join(' · '),
    '  Needs ' +
      ([...(row.prerequisites ?? []), row.conditions].filter(Boolean).join(', ') ||
        (row.prerequisites ? 'None' : 'Unknown')),
    ...(row.delivery
      ? ['  Implementation ' + row.delivery.mergedImplementation + ' · ' + row.delivery.acceptance]
      : []),
    ...['blocker', 'replacement', 'evidence', 'estimate', 'priorChange', 'intent']
      .filter((k) => row[k])
      .map((k) => '  ' + k + ' ' + row[k]),
  ].join('\n')
}

if (require.main === module) {
  const { values, positionals } = parseArgs({
    options: {
      'validate-only': { type: 'boolean' },
      staged: { type: 'boolean' },
      history: { type: 'boolean' },
      json: { type: 'boolean' },
    },
    allowPositionals: true,
  })
  if (positionals.length > 1) {
    throw new Error('Supply one legacy ID or name')
  }
  if (values.staged && !values['validate-only']) {
    throw new Error('Use --staged only with --validate-only')
  }
  const root = process.cwd()
  const progress = values['validate-only']
    ? []
    : JSON.parse(execFileSync('openspec', ['list', '--json'], { cwd: root, encoding: 'utf8' }))
        .changes
  const history = values.staged
    ? indexTree(root).read(register)
    : readFileSync(join(root, register), 'utf8')
  const rows = inventory(root, progress, records(history), { staged: values.staged })
  const result = select(rows, positionals[0], values.history)
  if (!values['validate-only']) {
    console.log(values.json ? JSON.stringify(result, null, 2) : result.map(display).join('\n'))
  }
}
module.exports = { inventory, select, validate, validateFields, records, changePaths }
