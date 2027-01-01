import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const {
  assignShards,
  fileSeconds,
  parseShard,
  projectFiles,
  selectedFiles,
} = require('../../intake-server/scripts/run-duration-shard.cjs')

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const runner = join(root, 'intake-server/scripts/run-duration-shard.cjs')

test('every file lands in one shard, and the longer files are spread', () => {
  const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts']
  const seconds = new Map([
    ['a.test.ts', 10],
    ['b.test.ts', 8],
    ['c.test.ts', 3],
    ['d.test.ts', 1],
  ])
  const shards = assignShards(files, seconds, 2)
  assert.deepEqual(shards.flat().sort(), files)
  assert.equal(new Set(shards.flat()).size, files.length)
  const totals = shards.map((shard) => shard.reduce((sum, file) => sum + seconds.get(file), 0))
  assert.deepEqual(totals, [11, 11])
  assert.deepEqual(shards[0], ['a.test.ts', 'd.test.ts'])
  assert.deepEqual(shards[1], ['b.test.ts', 'c.test.ts'])
})

test('a file with no recorded duration takes the median', () => {
  const seconds = fileSeconds(['known.test.ts', 'also.test.ts', 'new.test.ts'], {
    'known.test.ts': 10,
    'also.test.ts': 4,
    'gone.test.ts': 100,
  })
  assert.equal(seconds.get('new.test.ts'), 7)
  assert.equal(seconds.get('known.test.ts'), 10)
})

test('a shard name that is not index/total is refused', () => {
  assert.throws(() => parseShard('1'), /index/)
  assert.throws(() => parseShard('3/2'), /past the total/)
  assert.deepEqual(parseShard('2/4'), { index: 2, total: 4 })
})

const SHARDS = { integration: 5, functional: 3 }
const numbered = (total) => Array.from({ length: total }, (_, index) => index + 1)

test('the shards of each project list every file once', () => {
  for (const [project, total] of Object.entries(SHARDS)) {
    const listed = []
    for (const index of numbered(total)) {
      const output = execFileSync(process.execPath, [runner, project, '--list'], {
        cwd: join(root, 'intake-server'),
        encoding: 'utf8',
        env: { ...process.env, INTAKE_TEST_SHARD: `${index}/${total}` },
      })
      const files = output.trim().split('\n')
      assert.ok(files.length > 0, `${project} ${index}/${total}`)
      listed.push(...files)
    }
    // TODO(#1072): the expected files come from the runner helper.
    const expected = projectFiles(project, join(root, 'intake-server'))
    assert.deepEqual([...listed].sort(), expected)
    assert.equal(new Set(listed).size, listed.length)
  }
})

test('a deep run’s shards leave out exactly the files the Deep jobs run', () => {
  const packageRoot = join(root, 'intake-server')
  const deep = JSON.parse(readFileSync(join(packageRoot, 'tests/deep-files.json'), 'utf8'))
  const left = []
  for (const [project, total] of Object.entries(SHARDS)) {
    const all = projectFiles(project, packageRoot)
    const shards = numbered(total).flatMap((index) =>
      selectedFiles(
        project,
        { INTAKE_TEST_SHARD: `${index}/${total}`, INTAKE_TEST_DEEP_ELSEWHERE: '1' },
        packageRoot,
      ),
    )
    assert.deepEqual(
      shards.sort(),
      all.filter((file) => !deep.includes(file)),
    )
    left.push(...all.filter((file) => deep.includes(file)))
    assert.deepEqual(
      selectedFiles(project, { INTAKE_TEST_DEEP_ELSEWHERE: '1' }, packageRoot),
      shards,
    )
    // Empty is how the workflow spells off.
    assert.deepEqual(selectedFiles(project, { INTAKE_TEST_DEEP_ELSEWHERE: '' }, packageRoot), all)
  }
  // Every listed file is one of these tiers', so none is dropped from a job that has no Deep one.
  assert.deepEqual(left.sort(), [...deep].sort())
  assert.throws(
    () => selectedFiles('integration', { INTAKE_TEST_DEEP_ELSEWHERE: 'true' }, packageRoot),
    /must be 1 or unset/,
  )
})

test('an unset shard lists every file of the project', () => {
  const env = { ...process.env }
  delete env.INTAKE_TEST_SHARD
  const files = selectedFiles('integration', env, join(root, 'intake-server'))
  // TODO(#1072): the expected files come from the runner helper.
  assert.deepEqual(files, projectFiles('integration', join(root, 'intake-server')))
})

test('a duration that is not a number of seconds is refused', () => {
  assert.throws(
    () => fileSeconds(['a.test.ts'], { 'a.test.ts': 'slow' }),
    /not a number of seconds/,
  )
})
