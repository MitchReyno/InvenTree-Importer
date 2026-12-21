'use strict'
const { readFileSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { parseArgs } = require('node:util')
const { changePaths, validate, priorities } = require('./model.cjs')
const { readPlanning, lookup } = require('./planning.cjs')
function change(root, location, progress) {
  const folder = join(root, location.path)
  const has = (file) => existsSync(join(folder, file))
  const read = (file) => readFileSync(join(folder, file), 'utf8')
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
      .find((value) => value?.trim()) ?? location.name
  const counts = progress
    ? { completedTasks: progress.completedTasks, totalTasks: progress.totalTasks }
    : {}
  return { ...location, title, artifacts, ...counts }
}

function inventory(root, progress = [], { staged = false } = {}) {
  const tasks = new Map(progress.map((row) => [row.name, row]))
  const rows = readPlanning(root, { staged }).map((row) =>
    change(root, row, row.historical ? undefined : tasks.get(row.name)),
  )
  for (const name of tasks.keys()) {
    if (!rows.some((row) => row.name === name && !row.historical)) {
      throw Error('Unknown active change ' + name)
    }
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
    ...['blocker', 'replacement', 'evidence', 'previousName', 'successor', 'priorChange', 'intent']
      .filter((k) => row[k])
      .map((k) => '  ' + k + ' ' + row[k]),
  ].join('\n')
}

if (require.main === module) {
  const { values, positionals } = parseArgs({
    options: {
      'validate-only': { type: 'boolean' },
      staged: { type: 'boolean' },
      priority: { type: 'string' },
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
  if (values.priority !== undefined && !priorities.includes(values.priority)) {
    throw Error('Unknown priority')
  }
  const rows = inventory(root, progress, { staged: values.staged })
  const result = lookup(rows, positionals[0], values)
  if (!values['validate-only']) {
    console.log(values.json ? JSON.stringify(result, null, 2) : result.map(display).join('\n'))
  }
}
module.exports = { inventory, select: lookup, validate, changePaths }
