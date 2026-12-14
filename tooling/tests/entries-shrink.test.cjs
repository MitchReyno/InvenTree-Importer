'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { compare, main } = require('../data-layer/entries-shrink.cjs')

const legacy = (file, fingerprint, count = 1) => ({
  file,
  fingerprint,
  count,
  access: 'read',
  reads: ['t'],
  writes: [],
})
const joined = (file, fingerprint, count = 1) => ({
  file,
  fingerprint,
  count,
  tables: {},
  access: 'read',
})
const exempt = (file, fingerprint, count = 1) => ({ file, fingerprint, count, reason: 'r' })
const fragment = (producer, consumers, owner = 'media') => ({
  producer: {
    owner,
    file: `src/${owner}/removal.ts`,
    name: 'removed',
    fingerprint: producer,
  },
  constants: [],
  consumers: consumers.map(([file, fn, fingerprint, count = 1]) => ({
    file,
    function: fn,
    fingerprint,
    count,
  })),
})
const map = (lists) => ({ owners: {}, legacy: [], exempt: [], joined: [], fragments: [], ...lists })

test('the ownership exceptions may only shrink', async (t) => {
  const base = map({
    legacy: [legacy('src/a.ts', 'l1'), legacy('src/b.ts', 'l2', 2)],
    exempt: [exempt('src/operations/archive.ts', 'e1')],
    joined: [joined('src/review/x.repository.ts', 'j1')],
    fragments: [fragment('p1', [['src/review/x.ts', 'f', 'c1']])],
  })
  const cases = [
    ['an unchanged map passes', base, []],
    ['a removed legacy entry passes', map({ ...base, legacy: [legacy('src/b.ts', 'l2', 2)] }), []],
    [
      'an added legacy fingerprint fails',
      map({ ...base, legacy: [...base.legacy, legacy('src/c.ts', 'l3')] }),
      ['legacy l3: 0 -> 1 statement(s)'],
    ],
    [
      'an added exempt fingerprint fails',
      map({ ...base, exempt: [...base.exempt, exempt('src/x.ts', 'e2')] }),
      ['exempt e2: 0 -> 1 statement(s)'],
    ],
    [
      'a raised legacy count fails',
      map({ ...base, legacy: [legacy('src/a.ts', 'l1', 2), legacy('src/b.ts', 'l2', 2)] }),
      ['legacy l1: 1 -> 2 statement(s)'],
    ],
    [
      'a raised exempt count fails',
      map({ ...base, exempt: [exempt('src/operations/archive.ts', 'e1', 2)] }),
      ['exempt e1: 1 -> 2 statement(s)'],
    ],
    [
      'a legacy statement moved to another file passes',
      map({ ...base, legacy: [legacy('src/elsewhere.ts', 'l1'), legacy('src/b.ts', 'l2', 2)] }),
      [],
    ],
    [
      'a legacy statement split across files at the same total passes',
      map({
        ...base,
        legacy: [legacy('src/a.ts', 'l1'), legacy('src/b.ts', 'l2'), legacy('src/c.ts', 'l2')],
      }),
      [],
    ],
    [
      'a legacy-to-joined move passes',
      map({
        ...base,
        legacy: [legacy('src/b.ts', 'l2', 2)],
        joined: [...base.joined, joined('src/capture/y.repository.ts', 'l1')],
      }),
      [],
    ],
    [
      'a second occurrence under an existing joined fingerprint fails',
      map({ ...base, joined: [joined('src/review/x.repository.ts', 'j1', 2)] }),
      ['joined j1: 1 added and 0 legacy removed'],
    ],
    [
      'a joined move that keeps its legacy entry fails',
      map({ ...base, joined: [...base.joined, joined('src/capture/y.repository.ts', 'l1')] }),
      ['joined l1: 1 added and 0 legacy removed'],
    ],
    [
      'a new consumer of an existing producer fails',
      map({
        ...base,
        fragments: [
          fragment('p1', [
            ['src/review/x.ts', 'f', 'c1'],
            ['src/capture/z.ts', 'g', 'c2'],
          ]),
        ],
      }),
      ['fragment edge media:p1 -> c2: 0 -> 1'],
    ],
    [
      'a relocated fragment consumer passes',
      map({
        ...base,
        fragments: [fragment('p1', [['src/processing/sweep.repository.ts', 'f', 'c1']])],
      }),
      [],
    ],
    [
      'a consumer moved to another function or module scope passes',
      map({ ...base, fragments: [fragment('p1', [['src/review/x.ts', '(module)', 'c1']])] }),
      [],
    ],
    [
      'a moved consumer that leaves a copy behind fails',
      map({
        ...base,
        fragments: [
          fragment('p1', [
            ['src/review/x.ts', 'f', 'c1'],
            ['src/processing/sweep.repository.ts', 'f', 'c1'],
          ]),
        ],
      }),
      ['fragment edge media:p1 -> c1: 1 -> 2'],
    ],
    ['a removed fragment edge passes', map({ ...base, fragments: [] }), []],
    [
      'a producer copied into another module fails as a new producer',
      map({ ...base, fragments: [fragment('p1', [['src/review/x.ts', 'f', 'c1']], 'processing')] }),
      ['fragment edge processing:p1 -> c1: 0 -> 1'],
    ],
  ]
  for (const [name, head, expected] of cases) {
    await t.test(name, () => assert.deepEqual(compare(base, head), expected))
  }
})

test('the shrink check reads its base from git and fails closed', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-entries-shrink-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('config', 'user.name', 'Shrink test')
  git('config', 'user.email', 'shrink-test@example.invalid')
  writeFileSync(join(cwd, 'README'), 'x\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'without map')
  const withoutMap = git('rev-parse', 'HEAD')
  mkdirSync(join(cwd, 'intake-server'))
  const write = (value) =>
    writeFileSync(join(cwd, 'intake-server/table-ownership.json'), JSON.stringify(value))
  write(map({ legacy: [legacy('src/a.ts', 'l1')] }))
  git('add', '.')
  git('commit', '--quiet', '-m', 'with map')
  const withMap = git('rev-parse', 'HEAD')
  const quiet = (fn) => {
    const log = console.log
    console.log = () => {}
    try {
      return fn()
    } finally {
      console.log = log
    }
  }

  await t.test('a base with no map passes', () =>
    assert.equal(
      quiet(() => main([withoutMap], cwd)),
      0,
    ),
  )
  await t.test('an unchanged map passes', () =>
    assert.equal(
      quiet(() => main([withMap], cwd)),
      0,
    ),
  )
  await t.test('a grown map fails', () => {
    write(map({ legacy: [legacy('src/a.ts', 'l1', 2)] }))
    assert.equal(
      quiet(() => main([withMap], cwd)),
      1,
    )
  })
  await t.test('an unreadable base fails', () => {
    assert.throws(() => main(['0123456789abcdef0123456789abcdef01234567'], cwd), /cannot fetch/)
    assert.throws(() => main([], cwd), /not a commit SHA/)
  })
})
