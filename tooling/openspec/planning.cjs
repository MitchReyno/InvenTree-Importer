'use strict'
const fs = require('node:fs')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const YAML = require('yaml')
const { changePaths, validate, validateFields } = require('./model.cjs')
const { identifier, proofCheck, slugCheck } = require('./allocation.cjs')
const { trackedFiles, readTrackedText } = require('../impact-analysis/git.cjs')
const fields = new Set(
  'id allocation previousName type priority size conditions intent evidence decision blocker delivery prerequisites priorChange replacement'.split(
    ' ',
  ),
)
const limit = 128 * 1024
function document(source) {
  if (Buffer.byteLength(source) > limit) {
    throw Error('Oversized metadata')
  }
  const doc = YAML.parseDocument(source, { version: '1.2' })
  if (doc.errors.length || doc.warnings.length || !YAML.isMap(doc.contents)) {
    throw Error('Invalid YAML')
  }
  YAML.visit(doc, (_, node, path) => {
    if (path.length > 32 || YAML.isAlias(node) || node?.tag) {
      throw Error('Unsafe YAML')
    }
  })
  return doc
}
function snapshot(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > limit) {
    throw Error('Invalid metadata file')
  }
  return fs.readFileSync(file, 'utf8')
}
function planning(data) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !fields.has(key))
  ) {
    throw Error('Invalid planning fields')
  }
  if ('id' in data) {
    if (
      typeof data.id !== 'string' ||
      !/^BI-\d+$/.test(data.id) ||
      data.id !== identifier(0, Number(data.id.slice(3)))
    ) {
      throw Error('Invalid ID')
    }
  } else if ('allocation' in data || 'previousName' in data) {
    throw Error('Missing ID')
  }
  if ('allocation' in data) {
    proofCheck(data.allocation)
    if ('previousName' in data) {
      throw Error('Ambiguous ID origin')
    }
  }
  const local = { ...data, name: 'candidate', legacyIds: data.id ? [data.id] : [] }
  validateFields([local])
  return data
}
function parse(source) {
  const doc = document(source)
  return doc.has('x-planning') ? planning(doc.get('x-planning').toJSON()) : {}
}
function render(source, next, estimate) {
  const doc = document(source)
  const previous = parse(source)
  const key = 'x-planning'
  if (!doc.has(key)) {
    doc.set(key, doc.createNode({}))
  }
  const map = doc.get(key)
  for (const field of Object.keys(previous)) {
    if (!(field in next)) {
      const pair = map.items.find((item) => item.key.value === field)
      const retained = []
      YAML.visit(pair, (_, node) => {
        if (node) {
          retained.push(node.commentBefore, node.comment)
        }
      })
      doc.comment = [doc.comment, ...retained].filter(Boolean).join('\n')
      map.delete(field)
    }
  }
  for (const [field, value] of Object.entries(planning(next))) {
    if (!isDeepStrictEqual(value, previous[field])) {
      const old = map.get(field, true)
      const replacement = doc.createNode(value)
      if (old) {
        const nested = []
        YAML.visit(old, (_, node) => {
          if (node && node !== old) {
            nested.push(node.commentBefore, node.comment)
          }
        })
        replacement.commentBefore =
          [old.commentBefore, ...nested].filter(Boolean).join('\n') || undefined
        replacement.comment = old.comment
      }
      map.set(field, replacement)
    }
  }
  if (estimate && estimate !== 'None.') {
    const target = map.items.find((item) => item.key.value === 'size')?.key ?? map
    target.commentBefore = [
      target.commentBefore,
      ' planning.json estimate: ' + estimate.replaceAll('\n', '\n '),
    ]
      .filter(Boolean)
      .join('\n')
  }
  const original = doc.toJS()
  const output = String(doc)
  if (!isDeepStrictEqual(document(output).toJS(), original)) {
    throw Error('Lossy document edit')
  }
  if (!isDeepStrictEqual(parse(output), next)) {
    throw Error('Lossy metadata edit')
  }
  return output
}
function edit(file, expected, next) {
  const before = parse(expected)
  for (const field of ['id', 'allocation', 'previousName', 'priorChange']) {
    if (!isDeepStrictEqual(before[field], next[field])) {
      throw Error('Immutable identity or provenance')
    }
  }
  const output = render(expected, next)
  const lock = file + '.lock'
  fs.mkdirSync(lock)
  const temp = join(lock, randomUUID())
  try {
    fs.writeFileSync(temp, output, { flag: 'wx' })
    if (snapshot(file) !== expected) {
      throw Error('Stale metadata')
    }
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
    fs.rmdirSync(lock)
  }
}
function owners(rows) {
  const slugs = new Set()
  const successors = new Map()
  const byName = new Map(rows.map((r) => [r.name, r]))
  for (const row of rows) {
    const prefix = row.id ? row.id.toLowerCase() + '-' : ''
    const slug = row.name.slice(prefix.length)
    slugCheck(slug)
    if (
      !row.name.startsWith(prefix) ||
      slugs.has(slug) ||
      ('previousName' in row && row.previousName !== slug)
    ) {
      throw Error('Ambiguous name ' + row.name)
    }
    slugs.add(slug)
    if (row.priorChange) {
      const prior = byName.get(row.priorChange)
      if (!prior?.historical || prior.decision || successors.has(prior.name)) {
        throw Error('Invalid transfer ' + row.priorChange)
      }
      successors.set(prior.name, row.name)
    }
  }
  for (const row of rows) {
    if (row.historical && row.decision && !['Cancelled', 'Done'].includes(row.decision)) {
      throw Error('Unfinished archive')
    }
    const successor = successors.get(row.name)
    if (successor) {
      row.successor = successor
    }
  }
  return validate(rows)
}
function indexTree(root) {
  const entries = trackedFiles(root, { kind: 'index' })
  const byPath = new Map(entries.map((entry) => [entry.path, entry]))
  return {
    paths: entries.map((entry) => entry.path),
    has(path) {
      return byPath.has(path)
    },
    read(path) {
      const entry = byPath.get(path)
      if (!entry || (entry.mode !== '100644' && entry.mode !== '100755')) {
        throw Error('Invalid metadata file')
      }
      const text = readTrackedText(root, { kind: 'index' }, path)
      if (text === null || Buffer.byteLength(text) > limit) {
        throw Error('Invalid metadata file')
      }
      return text
    },
  }
}

function readPlanning(root, { staged = false } = {}) {
  const tree = staged ? indexTree(root) : null
  const present = (path) =>
    tree ? tree.has(path) : Boolean(fs.lstatSync(join(root, path), { throwIfNoEntry: false }))
  for (const file of ['docs/PLANNED_FUNCTIONALITY.md', 'openspec/register-retired.txt']) {
    if (present(file)) {
      throw Error('Obsolete ' + file)
    }
  }

  return owners(
    changePaths(root, tree?.paths).map((loc) => {
      if (present(loc.path + '/planning.json')) {
        throw Error('Obsolete planning.json')
      }
      const file = loc.path + '/.openspec.yaml'
      const data = parse(tree ? tree.read(file) : snapshot(join(root, file)))
      return { ...loc, ...data, legacyIds: data.id ? [data.id] : [] }
    }),
  )
}
function lookup(rows, key, { history = false, priority } = {}) {
  if (!key) {
    return rows.filter(
      (r) =>
        (history || (!r.historical && r.decision !== 'Cancelled')) &&
        (!priority || (r.priority ?? 'Unassessed') === priority),
    )
  }
  const result = []
  while (key) {
    const row = rows.find((r) => [r.id, r.name, r.previousName].includes(key))
    if (!row || result.includes(row)) {
      throw Error('Unknown or cyclic reference ' + key)
    }
    result.push(row)
    key = row.successor ?? row.replacement
  }
  return result
}
module.exports = { readPlanning, lookup, owners, parse, render, edit, snapshot }
