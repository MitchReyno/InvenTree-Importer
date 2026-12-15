'use strict'

// `node tooling/data-layer/entries-shrink.cjs <base-sha>`: the ownership map's exception lists may
// only shrink against the pull request's base. See the intake-services-and-repositories design.

const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const MAP_PATH = 'intake-server/table-ownership.json'

function counts(entries, keyOf) {
  const total = new Map()
  for (const entry of entries ?? [])
    total.set(keyOf(entry), (total.get(keyOf(entry)) ?? 0) + entry.count)
  return total
}

const byFingerprint = (entry) => entry.fingerprint

/** What a statement touches, so a changed statement can replace the one it was. */
const legacyShape = (entry) =>
  `${entry.access} ${[...new Set([...(entry.reads ?? []), ...(entry.writes ?? [])])].sort().join(',')}`
const joinedShape = (entry) =>
  `${entry.access} ${Object.keys(entry.tables ?? {})
    .sort()
    .join(',')}`

/** Every count that is not a positive integer, since a negative one would hide growth. */
function badCounts(map) {
  const failures = []
  const check = (list, fingerprint, count) => {
    if (!Number.isInteger(count) || count < 1)
      failures.push(`${list} ${fingerprint}: count ${count} is not a positive integer`)
  }
  for (const list of ['legacy', 'exempt', 'joined'])
    for (const entry of map[list] ?? []) check(list, entry.fingerprint, entry.count)
  for (const entry of map.fragments ?? [])
    for (const consumer of entry.consumers ?? [])
      check('fragment consumer', consumer.fingerprint, consumer.count)
  return failures
}

/** A one-statement producer's fingerprint, as the ownership analyser computes it. */
const producerOf = (fingerprint) =>
  crypto.createHash('sha256').update(fingerprint).digest('hex').slice(0, 16)

/** The owning module of a source file: the longest owner whose directory holds it. */
function moduleOf(file, owners) {
  let found
  for (const owner of owners)
    if (file.startsWith(`src/${owner}/`) && owner.length > (found?.length ?? -1)) found = owner
  return found
}

/**
 * Consumer counts by producer owner and fingerprint, with the producer's name. A consumer in a
 * repository of the producer's own module, once that module has moved, is the owner reusing its
 * own SQL, not an exception, so it is not counted.
 */
function producers(map) {
  const total = new Map()
  const owners = Object.keys(map.owners ?? {})
  const migrated = new Set(map.migratedModules ?? [])
  const ownUse = (owner, file) =>
    migrated.has(owner) && /\.repository\.ts$/.test(file ?? '') && moduleOf(file, owners) === owner
  for (const entry of map.fragments ?? []) {
    const key = `${entry.producer.owner}:${entry.producer.fingerprint}`
    const found = total.get(key) ?? {
      name: `${entry.producer.owner}:${entry.producer.name}`,
      count: 0,
      inRepository: true,
    }
    // An extracted statement must sit in its owner's repository.
    found.inRepository &&= new RegExp(
      `^src/${entry.producer.owner}/(.+/)?[^/]+\\.repository\\.ts$`,
    ).test(entry.producer.file ?? '')
    for (const consumer of entry.consumers ?? [])
      if (!ownUse(entry.producer.owner, consumer.file)) found.count += consumer.count
    total.set(key, found)
  }
  return total
}

/** Every way `head` adds an exception that `base` lacks. */
function compare(base, head) {
  const failures = badCounts(head)
  if (failures.length > 0) return failures
  const legacyBase = counts(base.legacy, byFingerprint)
  const legacyHead = counts(head.legacy, byFingerprint)
  for (const [list, before, after] of [
    ['legacy', legacyBase, legacyHead],
    ['exempt', counts(base.exempt, byFingerprint), counts(head.exempt, byFingerprint)],
  ]) {
    for (const [fingerprint, count] of after) {
      const was = before.get(fingerprint) ?? 0
      if (count > was) failures.push(`${list} ${fingerprint}: ${was} -> ${count} statement(s)`)
    }
  }

  const removed = new Map()
  for (const [fingerprint, count] of legacyBase) {
    const gone = count - (legacyHead.get(fingerprint) ?? 0)
    if (gone > 0) removed.set(fingerprint, gone)
  }

  // A producer's consumers may change or move, but their total may not rise. A changed producer
  // replaces a removed one with the same owner and name. A legacy statement extracted unchanged
  // into its owner's repository as a producer moves too: each removed occurrence covers one consumer.
  // The owner must be the same in base and head, so a reassignment cannot fund a producer.
  const ownersIn = (map) => {
    const ownerOf = new Map()
    for (const [owner, { tables = [] }] of Object.entries(map.owners ?? {}))
      for (const table of tables) ownerOf.set(table, owner)
    return ownerOf
  }
  const baseOwner = ownersIn(base)
  const headOwner = ownersIn(head)
  const ownerOf = new Map([...headOwner].filter(([table, owner]) => baseOwner.get(table) === owner))
  // TODO(#874): credit trusts the analyser's normalised fingerprint, not byte-identical SQL.
  // TODO(#875): same-fingerprint producers are grouped under one name, hiding a replacement.
  // TODO(#876): a standalone copy left beside the extracted producer is not subtracted.
  const legacyBehind = new Map()
  for (const entry of base.legacy ?? []) {
    if (!removed.has(entry.fingerprint)) continue
    const owners = new Set(
      [...(entry.reads ?? []), ...(entry.writes ?? [])].map((t) => ownerOf.get(t)),
    )
    if (owners.size !== 1 || owners.has(undefined)) continue
    legacyBehind.set(`${[...owners][0]}:${producerOf(entry.fingerprint)}`, entry.fingerprint)
  }
  const producersBase = producers(base)
  const producersHead = producers(head)
  const replaceable = new Map()
  for (const [key, { name, count }] of producersBase)
    if (!producersHead.has(key)) replaceable.set(name, (replaceable.get(name) ?? 0) + count)
  for (const [key, { name, count, inRepository }] of producersHead) {
    let was = producersBase.get(key)?.count
    // Only a new producer can be an extracted statement; a listed one keeps its base cap.
    const fresh = was === undefined && !replaceable.has(name)
    if (was === undefined) {
      was = replaceable.get(name) ?? 0
      replaceable.set(name, 0)
    }
    const statement = fresh && inRepository ? legacyBehind.get(key) : undefined
    if (count > was && statement !== undefined) {
      const moved = Math.min(removed.get(statement), count - was)
      removed.set(statement, removed.get(statement) - moved)
      was += moved
    }
    if (count > was)
      failures.push(`fragment producer ${key} (${name}): ${was} -> ${count} consumer(s)`)
  }

  // A joined entry is a legacy statement that moved, or one changed as it moved: each added
  // occurrence needs one removed legacy occurrence, of the same fingerprint or else the same shape.
  const removedByShape = new Map()
  const joinedBase = counts(base.joined, byFingerprint)
  const unmatched = []
  for (const entry of head.joined ?? []) {
    const fingerprint = entry.fingerprint
    let added = entry.count
    const earlier = Math.min(joinedBase.get(fingerprint) ?? 0, added)
    joinedBase.set(fingerprint, (joinedBase.get(fingerprint) ?? 0) - earlier)
    added -= earlier
    const same = Math.min(removed.get(fingerprint) ?? 0, added)
    removed.set(fingerprint, (removed.get(fingerprint) ?? 0) - same)
    added -= same
    if (added > 0) unmatched.push({ entry, added })
  }
  for (const entry of base.legacy ?? []) {
    const left = Math.min(removed.get(entry.fingerprint) ?? 0, entry.count)
    if (left <= 0) continue
    removed.set(entry.fingerprint, removed.get(entry.fingerprint) - left)
    const shape = legacyShape(entry)
    removedByShape.set(shape, (removedByShape.get(shape) ?? 0) + left)
  }
  for (const { entry, added } of unmatched) {
    const shape = joinedShape(entry)
    const replaced = Math.min(removedByShape.get(shape) ?? 0, added)
    removedByShape.set(shape, (removedByShape.get(shape) ?? 0) - replaced)
    if (added > replaced)
      failures.push(
        `joined ${entry.fingerprint}: ${added} added and ${replaced} legacy (${shape}) removed`,
      )
  }
  return failures
}

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

/** The map at `base`, or null when that commit has none. Throws when the commit cannot be read. */
function baseMap(cwd, base) {
  if (!/^[0-9a-f]{7,64}$/i.test(base ?? '')) throw new Error(`not a commit SHA: ${base}`)
  if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status !== 0) {
    const fetched = git(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', base])
    if (fetched.status !== 0) throw new Error(`cannot fetch ${base}: ${fetched.stderr.trim()}`)
    if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status !== 0)
      throw new Error(`cannot read ${base}`)
  }
  if (git(cwd, ['cat-file', '-e', `${base}:${MAP_PATH}`]).status !== 0) return null
  const shown = git(cwd, ['show', `${base}:${MAP_PATH}`])
  if (shown.status !== 0)
    throw new Error(`cannot read ${MAP_PATH} at ${base}: ${shown.stderr.trim()}`)
  return JSON.parse(shown.stdout)
}

function main(argv, cwd = process.cwd()) {
  const base = baseMap(cwd, argv[0])
  if (base === null) {
    console.log(`${argv[0]} has no ${MAP_PATH}; nothing to compare`)
    return 0
  }
  const head = JSON.parse(fs.readFileSync(path.join(cwd, MAP_PATH), 'utf8'))
  const failures = compare(base, head)
  failures.forEach((failure) => console.log(failure))
  console.log(
    failures.length === 0
      ? 'The ownership exceptions did not grow.'
      : `${failures.length} exception(s) added`,
  )
  return failures.length === 0 ? 0 : 1
}

module.exports = { compare, main }

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
