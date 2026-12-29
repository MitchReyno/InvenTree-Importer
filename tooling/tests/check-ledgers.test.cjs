'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const test = require('node:test')

const { FROZEN, LEDGERS, checkLedgers } = require('../ci/check-ledgers.cjs')

// Before any Git call, the script's own included: only the fixture's repository and settings count.
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' })
for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
  delete process.env[name]
}

const LEDGER = 'fixtures/levels.json'
const REQUEST = 'fixtures/request.json'
const CORPUS = 'fixtures/corpus'
const OLD = `${CORPUS}/old.json`
const PATHS = { ledgers: [LEDGER], frozen: [REQUEST, CORPUS] }
const FIRST = { level: 7, digest: 'a' }
const SECOND = { level: 8, digest: 'b' }

function write(root, files) {
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value))
  }
}

/** A repository whose one commit holds two ledger entries and two frozen files. */
function repository(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-ledgers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  write(root, { [LEDGER]: [FIRST, SECOND], [REQUEST]: '{}\n', [OLD]: '{}\n', ...files })
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'user.name', 'fixture')
  git('add', '--all')
  git('commit', '--quiet', '--message', 'base')
  git('tag', 'base')
  return root
}

/** The problems of committing the tree as it is on top of the base. */
function problems(root, paths = PATHS) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('add', '--all')
  git('commit', '--quiet', '--allow-empty', '--message', 'change')
  return checkLedgers(root, { base: 'base', head: 'HEAD' }, paths)
}

test('an unchanged tree, an appended entry and an added file pass', (t) => {
  const root = repository(t)
  assert.deepEqual(problems(root), [])
  write(root, {
    [LEDGER]: JSON.stringify([FIRST, SECOND, { level: 9, digest: 'c' }], null, 2),
    [`${CORPUS}/new.json`]: '{}\n',
  })
  assert.deepEqual(problems(root), [])
})

test('a ledger or a frozen file the base does not have yet passes', (t) => {
  const root = repository(t)
  write(root, { 'fixtures/new-ledger.json': [FIRST], 'fixtures/new-frozen.json': '{}\n' })
  const paths = { ledgers: ['fixtures/new-ledger.json'], frozen: ['fixtures/new-frozen.json'] }
  assert.deepEqual(problems(root, paths), [])
})

for (const [change, entries, entry] of [
  ['edited', [FIRST, { ...SECOND, digest: 'c' }], 2],
  ['removed', [FIRST], 2],
  ['removed from the start', [SECOND], 1],
  [
    'edited under an appended one',
    [FIRST, { ...SECOND, digest: 'c' }, { level: 9, digest: 'd' }],
    2,
  ],
  ['pushed down', [{ level: 6, digest: 'z' }, FIRST, SECOND], 1],
  ['given another field', [{ ...FIRST, note: 'x' }, SECOND], 1],
]) {
  test(`a ledger entry ${change} is refused`, (t) => {
    const root = repository(t)
    write(root, { [LEDGER]: entries })
    const found = problems(root)
    assert.equal(found.length, 1)
    assert.match(
      found[0],
      new RegExp(`${LEDGER}: entry ${entry}, .*entries back first and unchanged, then run`),
    )
  })
}

test('a missing or unreadable ledger is refused', (t) => {
  const root = repository(t)
  write(root, { [LEDGER]: '[' })
  assert.match(problems(root)[0], /is not a JSON array/)
  write(root, { [LEDGER]: {} })
  assert.match(problems(root)[0], /is not a JSON array/)
  rmSync(join(root, LEDGER))
  assert.match(problems(root)[0], /is missing/)
})

test('a base ledger that is listed but cannot be read fails the check', (t) => {
  const root = repository(t)
  const revision = ['rev-parse', `base:${LEDGER}`]
  const blob = execFileSync('git', revision, { cwd: root, encoding: 'utf8' }).trim()
  write(root, { [LEDGER]: [FIRST] })
  assert.equal(problems(root).length, 1)
  rmSync(join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true })
  const commits = { base: 'base', head: 'HEAD' }
  assert.throws(
    () => checkLedgers(root, commits, PATHS),
    new RegExp(`${LEDGER} at base can't be read`),
  )
})

test('a link to the same content in place of a ledger, a frozen file or its directory is refused', (t) => {
  for (const path of [LEDGER, REQUEST, CORPUS]) {
    const root = repository(t)
    renameSync(join(root, path), join(root, 'moved'))
    symlinkSync(join('..', 'moved'), join(root, path))
    const found = problems(root)
    assert.equal(found.length, 1, path)
    assert.ok(found[0].startsWith(path), found[0])
  }
})

test('a frozen file edited in place or removed is refused', (t) => {
  const root = repository(t)
  write(root, { [REQUEST]: '{ }\n', [OLD]: '{"a":1}\n' })
  assert.deepEqual(
    problems(root).map((problem) => problem.split(' ')[0]),
    [REQUEST, OLD],
  )
  rmSync(join(root, REQUEST))
  rmSync(join(root, OLD))
  write(root, { [`${CORPUS}/renamed.json`]: '{}\n' })
  assert.deepEqual(
    problems(root).map((problem) => problem.split(' ')[0]),
    [REQUEST, OLD],
  )
})

test('every path the check is configured with exists', () => {
  const root = resolve(__dirname, '../..')
  for (const path of [...LEDGERS, ...FROZEN]) {
    assert.ok(existsSync(join(root, path)), path)
  }
})
