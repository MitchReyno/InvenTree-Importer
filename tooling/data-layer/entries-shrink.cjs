'use strict'

// `node tooling/data-layer/entries-shrink.cjs <base-sha>`: the ownership map's exception lists may
// only shrink against the pull request's base. See the intake-services-and-repositories design.

const { spawnSync } = require('node:child_process')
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

/** Fragment edges by producer owner and fingerprint and consumer fingerprint; files may change. */
function edges(fragments) {
  const total = new Map()
  for (const entry of fragments ?? []) {
    for (const consumer of entry.consumers ?? []) {
      const key = `${entry.producer.owner}:${entry.producer.fingerprint} -> ${consumer.fingerprint}`
      total.set(key, (total.get(key) ?? 0) + consumer.count)
    }
  }
  return total
}

/** Every way `head` adds an exception that `base` lacks. */
function compare(base, head) {
  const failures = []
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
  // A joined entry is a legacy statement that moved; each added occurrence needs one removed.
  const joinedBase = counts(base.joined, byFingerprint)
  for (const [fingerprint, count] of counts(head.joined, byFingerprint)) {
    const added = count - (joinedBase.get(fingerprint) ?? 0)
    const removed = (legacyBase.get(fingerprint) ?? 0) - (legacyHead.get(fingerprint) ?? 0)
    if (added > Math.max(removed, 0)) {
      failures.push(
        `joined ${fingerprint}: ${added} added and ${Math.max(removed, 0)} legacy removed`,
      )
    }
  }
  const edgesBase = edges(base.fragments)
  for (const [edge, count] of edges(head.fragments)) {
    const was = edgesBase.get(edge) ?? 0
    if (count > was) failures.push(`fragment edge ${edge}: ${was} -> ${count}`)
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
