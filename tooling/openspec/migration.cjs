'use strict'
const fs = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { inventory, records } = require('./backlog.cjs')
const { register } = require('./retirement.cjs')
const { owners, parse, render, snapshot } = require('./planning.cjs')
function cancelled(row, source) {
  const section = source
    .split('#### ' + row.legacyIds[0] + ' — ')[1]
    ?.split(/^###/m)[0]
    ?.trim()
  if (!section?.includes('Status: Cancelled')) {
    throw Error('Missing cancellation ' + row.name)
  }
  return {
    intent: section.split('\n\n')[1],
    size: section.match(/^- Size: (.+)$/m)[1],
    evidence: section.match(/^- Status: (.+)$/m)[1],
    conditions: section.match(/^- Prerequisites: (.+)$/m)[1],
  }
}
function convert(row, map, date, source, root) {
  const { legacyIds = [], path, name, title, artifacts, historical, estimate, ...fields } = row
  if (legacyIds.length > 1) {
    throw Error('Ambiguous owner ' + name)
  }
  const canonical = map.get(name)
  const target =
    path === register
      ? 'openspec/changes/archive/' + date + '-' + canonical
      : path.slice(0, -name.length) + canonical
  const id = legacyIds[0]
  if (id) {
    Object.assign(fields, { id, previousName: name })
  }
  if (path === register) {
    Object.assign(fields, cancelled(row, source))
  }
  const resolve = (key) => {
    if (!map.has(key)) {
      throw Error('Unresolved ' + key)
    }
    return map.get(key)
  }
  if (fields.prerequisites) {
    fields.prerequisites = fields.prerequisites.map(resolve)
  }
  for (const key of ['priorChange', 'replacement']) {
    if (fields[key]) {
      fields[key] = resolve(fields[key])
    }
  }
  const mixed = ['automatic-qualification-cleanup', 'prepared-vm-guests']
  if (mixed.includes(name) && estimate) {
    const condition = estimate.match(
      /(?:once the open findings are settled|with the open findings resolved first)/,
    )?.[0]
    if (!condition) {
      throw Error('Reassess mixed estimate ' + name)
    }
    fields.conditions = [fields.conditions, condition].filter(Boolean).join(' ')
  }
  const original =
    path === register
      ? 'schema: bench-intake\ncreated: ' + date + '\n'
      : snapshot(join(root, path, '.openspec.yaml'))
  if (Object.keys(parse(original)).length) {
    throw Error('Already migrated ' + path)
  }
  const yaml =
    Object.keys(fields).length || estimate ? render(original, fields, estimate) : original
  return {
    from: path,
    to: target,
    name: canonical,
    historical,
    title,
    yaml,
    fields,
    comments: estimate ? { estimate } : {},
  }
}
function plan(root, date) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw Error('Expected migration date')
  }
  const source = fs.readFileSync(join(root, register), 'utf8')
  const rows = inventory(root, [], records(source))
  const names = new Map(
    rows.map((row) => [
      row.name,
      row.legacyIds?.length ? row.legacyIds[0].toLowerCase() + '-' + row.name : row.name,
    ]),
  )
  const moves = rows.map((row) => convert(row, names, date, source, root))
  owners(
    moves.map((move) => ({
      ...parse(move.yaml),
      name: move.name,
      historical: move.historical,
      legacyIds: move.fields.id ? [move.fields.id] : [],
    })),
  )
  return moves
}
function references(root, moves) {
  const terms = moves.filter((move) => move.fields.id).map((move) => move.fields.previousName)
  terms.push('planning.json', 'PLANNED_FUNCTIONALITY.md', 'register-retired.txt')
  const hits = execFileSync('git', ['grep', '-n', '-I', '-F', '-f', '-', '--', '.'], {
    cwd: root,
    input: terms.join('\n') + '\n',
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  return hits
    .trimEnd()
    .split('\n')
    .map((hit) => {
      const [, file, line, source] = hit.match(/^(.+?):(\d+):(.*)$/)
      const matches = moves.filter(
        (move) => move.fields.id && source.includes(move.fields.previousName),
      )
      return { file, line: Number(line), source, owners: matches.map((move) => move.name) }
    })
}
function preview(root, date) {
  const moves = plan(root, date)
  const review = references(root, moves)
  const result = { moves, review }
  if (
    JSON.stringify(result) !==
    JSON.stringify({ moves: plan(root, date), review: references(root, moves) })
  ) {
    throw Error('Inputs changed during rehearsal')
  }
  return result
}
if (require.main === module) {
  console.log(JSON.stringify(preview(process.cwd(), process.argv[2]), null, 2))
}
module.exports = { plan, preview }
