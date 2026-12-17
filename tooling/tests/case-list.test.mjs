import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { compare, parseCaseList } = require('../test-placement/case-list.cjs')

const root = resolve(import.meta.dirname, '../..')
const comparator = join(root, 'tooling/test-placement/case-list.cjs')
const nodeReporter = join(root, 'tooling/test-placement/inventory-reporter.mjs')
const vitestReporter = join(root, 'tooling/test-placement/vitest-inventory-reporter.mjs')

const FILE = 'tests/unit/local/owned.test.ts'

function row(names, outcome = 'pass', type = 'case', file = FILE) {
  return { file, names, type, outcome }
}

function lines(rows) {
  return rows.map((entry) => JSON.stringify(entry) + '\n').join('')
}

const PLAIN = [
  row(['owner', 'first']),
  row(['owner', 'nested', 'second']),
  row(['owner', 'nested'], 'pass', 'suite'),
  row(['owner', 'skipped'], 'skip'),
  row(['owner', 'broken'], 'fail'),
  row(['owner'], 'fail', 'suite'),
]

test('equal lists compare equal, whatever their order', () => {
  const result = compare(PLAIN, [...PLAIN].reverse())
  assert.equal(result.equal, true)
  assert.equal(result.summary, 'case lists equal: 4 cases in 1 file')
})

test('a renamed case with no mapping is one row missing and one extra', () => {
  const after = PLAIN.map((entry) =>
    entry.names.at(-1) === 'first' ? row(['owner', 'first, renamed']) : entry,
  )
  const result = compare(PLAIN, after)
  assert.equal(result.equal, false)
  assert.deepEqual(result.missing, [`${FILE} > owner > first [pass]`])
  assert.deepEqual(result.extra, [`${FILE} > owner > first, renamed [pass]`])
  assert.deepEqual(result.changed, [])
})

test('a case that keeps its name and changes outcome is an outcome change, skips included', () => {
  const after = PLAIN.map((entry) =>
    entry.names.at(-1) === 'skipped' ? row(['owner', 'skipped'], 'pass') : entry,
  )
  const result = compare(PLAIN, after)
  assert.equal(result.equal, false)
  assert.deepEqual(result.changed, [`${FILE} > owner > skipped: skip -> pass`])
  assert.deepEqual([result.missing, result.extra], [[], []])
})

test('the lists are multisets: a row listed twice on one side is a difference', () => {
  const twice = [...PLAIN, row(['owner', 'first'])]
  assert.deepEqual(compare(PLAIN, twice).extra, [`${FILE} > owner > first [pass]`])
  assert.deepEqual(compare(twice, PLAIN).missing, [`${FILE} > owner > first [pass]`])
  assert.equal(compare(twice, twice).equal, true)
})

test('the same name in another file is another case', () => {
  const moved = PLAIN.map((entry) => ({ ...entry, file: 'tests/unit/local/other.test.ts' }))
  const result = compare(PLAIN, moved)
  assert.equal(result.missing.length, 4)
  assert.equal(result.extra.length, 4)
})

// The built-in runner lists a parent case and each `t.test` subtest; the parent is a case, not a suite.
const WITH_SUBTESTS = [
  row(['owner', 'releases', 'on success']),
  row(['owner', 'releases', 'on failure']),
  row(['owner', 'releases']),
  row(['owner', 'plain']),
  row(['owner'], 'pass', 'suite'),
]

const CONVERTED = [
  row(['owner', 'releases', 'on success']),
  row(['owner', 'releases', 'when the test fails']),
  row(['owner', 'releases'], 'pass', 'suite'),
  row(['owner', 'plain']),
  row(['owner'], 'pass', 'suite'),
]

const MAPPING = {
  [FILE]: [
    { from: ['owner', 'releases'], to: null, reason: 'the parent only grouped its subtests' },
    { from: ['owner', 'releases', 'on success'], to: ['owner', 'releases', 'on success'] },
    { from: ['owner', 'releases', 'on failure'], to: ['owner', 'releases', 'when the test fails'] },
  ],
}

test('a reviewed mapping carries a parent and its subtests to their new cases', () => {
  assert.equal(compare(WITH_SUBTESTS, CONVERTED).equal, false)
  const result = compare(WITH_SUBTESTS, CONVERTED, MAPPING)
  assert.deepEqual(result.errors, [])
  assert.equal(result.equal, true)
  assert.equal(result.summary, 'case lists equal: 3 cases in 1 file, 3 mapping entries applied')
})

test('deleting a mapped case from the new list fails', () => {
  const deleted = CONVERTED.filter((entry) => entry.names.at(-1) !== 'when the test fails')
  const result = compare(WITH_SUBTESTS, deleted, MAPPING)
  assert.equal(result.equal, false)
  assert.deepEqual(result.missing, [`${FILE} > owner > releases > when the test fails [pass]`])
  assert.deepEqual(result.extra, [])
})

test('duplicating a mapped case in the new list fails', () => {
  const duplicated = [...CONVERTED, row(['owner', 'releases', 'when the test fails'])]
  const result = compare(WITH_SUBTESTS, duplicated, MAPPING)
  assert.equal(result.equal, false)
  assert.deepEqual(result.extra, [`${FILE} > owner > releases > when the test fails [pass]`])
  assert.deepEqual(result.missing, [])
})

test('a mapping entry that matches no old row, or more than one, is an error', () => {
  const unused = {
    [FILE]: [...MAPPING[FILE], { from: ['owner', 'gone'], to: ['owner', 'plain'] }],
  }
  const unusedResult = compare(WITH_SUBTESTS, CONVERTED, unused)
  assert.equal(unusedResult.equal, false)
  assert.deepEqual(unusedResult.errors, [`${FILE} > owner > gone: matches no row of the old list`])

  const otherFile = { 'tests/unit/local/absent.test.ts': MAPPING[FILE] }
  assert.equal(compare(WITH_SUBTESTS, CONVERTED, otherFile).errors.length, 3)

  const ambiguousBefore = [...WITH_SUBTESTS, row(['owner', 'releases', 'on failure'])]
  const ambiguous = compare(ambiguousBefore, CONVERTED, MAPPING)
  assert.equal(ambiguous.equal, false)
  assert.deepEqual(ambiguous.errors, [
    `${FILE} > owner > releases > on failure: matches 2 rows of the old list`,
  ])

  const twice = { [FILE]: [...MAPPING[FILE], MAPPING[FILE][1]] }
  assert.deepEqual(compare(WITH_SUBTESTS, CONVERTED, twice).errors, [
    `${FILE} > owner > releases > on success: mapped by more than one entry`,
  ])
})

test('dropping an old row needs a reason, and an entry needs a well-formed shape', () => {
  for (const reason of [undefined, '', '  ']) {
    const mapping = { [FILE]: [{ ...MAPPING[FILE][0], reason }, ...MAPPING[FILE].slice(1)] }
    const result = compare(WITH_SUBTESTS, CONVERTED, mapping)
    assert.equal(result.equal, false)
    assert.deepEqual(result.errors, [`${FILE} > owner > releases: "to": null needs a "reason"`])
  }
  for (const malformed of [
    { [FILE]: { from: ['a'], to: ['b'] } },
    { [FILE]: [{ from: 'a', to: ['b'] }] },
    { [FILE]: [{ from: ['a'], to: 'b' }] },
    { [FILE]: [{ from: [], to: ['b'] }] },
    { [FILE]: [{ from: null, to: null, reason: 'nothing' }] },
    { [FILE]: [{ from: ['a'] }] },
    [],
  ]) {
    const result = compare(WITH_SUBTESTS, CONVERTED, malformed)
    assert.equal(result.equal, false, JSON.stringify(malformed))
    assert.equal(result.errors.length, 1, JSON.stringify(malformed))
  }
})

test('an entry with "rows" drops that many old rows of one name, and no other number', () => {
  const step = ['owner', 'releases', 'step']
  const withSteps = [...WITH_SUBTESTS, row(step), row(step), row(step)]
  const dropping = (rows) =>
    mappingWith({ from: step, to: null, reason: 'a step, not a case', rows })

  const result = compare(withSteps, CONVERTED, dropping(3))
  assert.deepEqual(result.errors, [])
  assert.equal(result.equal, true)
  assert.equal(result.summary, 'case lists equal: 3 cases in 1 file, 4 mapping entries applied')

  for (const rows of [2, 4]) {
    const wrong = compare(withSteps, CONVERTED, dropping(rows))
    assert.equal(wrong.equal, false)
    assert.deepEqual(wrong.errors, [
      `${FILE} > ${step.join(' > ')}: matches 3 rows of the old list, not the ${rows} its entry drops`,
    ])
  }

  const single = mappingWith({ from: step, to: null, reason: 'a step, not a case' })
  assert.deepEqual(compare(withSteps, CONVERTED, single).errors, [
    `${FILE} > ${step.join(' > ')}: matches 3 rows of the old list`,
  ])

  const twice = mappingWith(...dropping(3)[FILE].slice(-1), ...dropping(3)[FILE].slice(-1))
  assert.deepEqual(compare(withSteps, CONVERTED, twice).errors, [
    `${FILE} > ${step.join(' > ')}: mapped by more than one entry`,
  ])

  for (const malformed of [
    { from: step, to: null, reason: 'a step', rows: 1 },
    { from: step, to: null, reason: 'a step', rows: 2.5 },
    { from: step, to: step, rows: 3 },
    { from: null, to: step, reason: 'added', rows: 3 },
  ]) {
    const refused = compare(withSteps, CONVERTED, mappingWith(malformed))
    assert.equal(refused.equal, false, JSON.stringify(malformed))
    assert.equal(refused.errors.length, 1, JSON.stringify(malformed))
    assert.match(refused.errors[0], /has "rows"/)
  }
})

const ADDED_CASE = ['owner', 'released by the end of the test before']

const WITH_ADDED = [...CONVERTED, row(ADDED_CASE)]

function mappingWith(...entries) {
  return { [FILE]: [...MAPPING[FILE], ...entries] }
}

test('a case the change adds passes only when the mapping declares it, with a reason', () => {
  const undeclared = compare(WITH_SUBTESTS, WITH_ADDED, MAPPING)
  assert.equal(undeclared.equal, false)
  assert.deepEqual(undeclared.extra, [`${FILE} > ${ADDED_CASE.join(' > ')} [pass]`])

  const declared = mappingWith({ from: null, to: ADDED_CASE, reason: 'a real test boundary' })
  const result = compare(WITH_SUBTESTS, WITH_ADDED, declared)
  assert.deepEqual(result.errors, [])
  assert.equal(result.equal, true)
  assert.equal(result.summary, 'case lists equal: 3 cases in 1 file, 4 mapping entries applied')

  for (const reason of [undefined, '', ' ']) {
    const withoutReason = mappingWith({ from: null, to: ADDED_CASE, reason })
    assert.deepEqual(compare(WITH_SUBTESTS, WITH_ADDED, withoutReason).errors, [
      `${FILE} > ${ADDED_CASE.join(' > ')}: "from": null needs a "reason"`,
    ])
  }
})

test('an added entry that matches no new row, or more than one, is an error', () => {
  const unused = mappingWith({ from: null, to: ['owner', 'never written'], reason: 'planned' })
  const unusedResult = compare(WITH_SUBTESTS, WITH_ADDED, unused)
  assert.equal(unusedResult.equal, false)
  assert.deepEqual(unusedResult.errors, [
    `${FILE} > owner > never written: matches no row of the new list`,
  ])

  const declared = mappingWith({ from: null, to: ADDED_CASE, reason: 'a real test boundary' })
  const ambiguous = compare(WITH_SUBTESTS, [...WITH_ADDED, row(ADDED_CASE)], declared)
  assert.equal(ambiguous.equal, false)
  assert.deepEqual(ambiguous.errors, [
    `${FILE} > ${ADDED_CASE.join(' > ')}: matches 2 rows of the new list`,
  ])

  const twice = mappingWith(declared[FILE].at(-1), declared[FILE].at(-1))
  assert.deepEqual(compare(WITH_SUBTESTS, WITH_ADDED, twice).errors, [
    `${FILE} > ${ADDED_CASE.join(' > ')}: mapped by more than one entry`,
  ])
})

test('an added entry cannot name a row the old list already carries', () => {
  const plain = mappingWith({ from: null, to: ['owner', 'plain'], reason: 'not new at all' })
  const kept = compare(WITH_SUBTESTS, CONVERTED, plain)
  assert.equal(kept.equal, false)
  assert.deepEqual(kept.errors, [
    `${FILE} > owner > plain: the old list has this row, so it is not added`,
  ])

  // The counterpart counts after the mapping: this row is where an old subtest went.
  const carried = ['owner', 'releases', 'when the test fails']
  const mapped = mappingWith({ from: null, to: carried, reason: 'not new either' })
  assert.deepEqual(compare(WITH_SUBTESTS, CONVERTED, mapped).errors, [
    `${FILE} > ${carried.join(' > ')}: the old list has this row, so it is not added`,
  ])
})

// The built-in runner lists a skipped describe alone; Vitest also lists each case inside it.
const SKIPPED_SUITE_NODE = [
  row(['owner', 'docker'], 'skip', 'suite'),
  row(['owner', 'plain']),
  row(['owner'], 'pass', 'suite'),
]

const SKIPPED_SUITE_VITEST = [
  row(['owner', 'docker', 'decodes'], 'skip'),
  row(['owner', 'docker', 'deep', 'decodes again'], 'skip'),
  row(['owner', 'docker', 'deep'], 'skip', 'suite'),
  row(['owner', 'docker'], 'skip', 'suite'),
  row(['owner', 'plain']),
  row(['owner'], 'pass', 'suite'),
]

test('a describe skipped whole compares as one row, however each runner lists its cases', () => {
  const result = compare(SKIPPED_SUITE_NODE, SKIPPED_SUITE_VITEST)
  assert.equal(result.equal, true, JSON.stringify(result))
  assert.equal(
    result.summary,
    'case lists equal: 1 case in 1 file, 1 suite skipped whole (2 cases inside not compared)',
  )
  assert.equal(compare(SKIPPED_SUITE_VITEST, SKIPPED_SUITE_NODE).equal, true)
})

test('a skipped describe that is lost, or that now runs, is a difference', () => {
  const lost = SKIPPED_SUITE_VITEST.filter((entry) => !entry.names.includes('docker'))
  assert.deepEqual(compare(SKIPPED_SUITE_NODE, lost).missing, [
    `${FILE} > owner > docker [skipped suite]`,
  ])

  const runs = SKIPPED_SUITE_VITEST.map((entry) =>
    entry.names.includes('docker') ? { ...entry, outcome: 'pass' } : entry,
  )
  const result = compare(SKIPPED_SUITE_NODE, runs)
  assert.equal(result.equal, false)
  assert.deepEqual(result.missing, [`${FILE} > owner > docker [skipped suite]`])
})

test('other suite rows are not compared: a suite of skipped cases passes in one runner and skips in the other', () => {
  const nodeList = [row(['owner', 'only'], 'skip'), row(['owner'], 'pass', 'suite')]
  const vitestList = [row(['owner', 'only'], 'skip'), row(['owner'], 'skip', 'suite')]
  assert.equal(compare(nodeList, vitestList).equal, true)

  // With its case gone too, the suite is one skipped whole, which the other list does not have.
  const emptied = compare(nodeList, [row(['owner'], 'skip', 'suite')])
  assert.equal(emptied.equal, false)
  assert.deepEqual(emptied.extra, [`${FILE} > owner [skipped suite]`])
})

// A path map, for a change that moves test files: old path to new path.

const MOVED_FILE = 'src/owned.test.ts'
const MOVED = PLAIN.map((entry) => ({ ...entry, file: MOVED_FILE }))

test('a moved file is one case missing and one extra for each case, without a path map', () => {
  const result = compare(PLAIN, MOVED)
  assert.equal(result.equal, false)
  assert.equal(result.missing.length, 4)
  assert.equal(result.extra.length, 4)
})

test('a moved file compares equal under a path map', () => {
  const result = compare(PLAIN, MOVED, null, { [FILE]: MOVED_FILE })
  assert.equal(result.equal, true, result.summary)
  assert.equal(result.summary, 'case lists equal: 4 cases in 1 file, 1 path mapped')
})

test('a case dropped in the move, and one that now runs twice, are still reported', () => {
  const dropped = MOVED.filter((entry) => entry.names.at(-1) !== 'first')
  const lost = compare(PLAIN, dropped, null, { [FILE]: MOVED_FILE })
  assert.deepEqual(lost.missing, [`${MOVED_FILE} > owner > first [pass]`])
  assert.deepEqual(lost.extra, [])

  const doubled = [...MOVED, row(['owner', 'first'], 'pass', 'case', MOVED_FILE)]
  const twice = compare(PLAIN, doubled, null, { [FILE]: MOVED_FILE })
  assert.deepEqual(twice.extra, [`${MOVED_FILE} > owner > first [pass]`])
  assert.deepEqual(twice.missing, [])
})

test('a file left where it was beside a moved one still compares by its own path', () => {
  const stays = row(['stays'], 'pass', 'case', 'tests/app/stays.test.ts')
  const result = compare([...PLAIN, stays], [...MOVED, stays], null, { [FILE]: MOVED_FILE })
  assert.equal(result.equal, true, result.summary)
})

test('a path map composes with a mapping, which names the old file', () => {
  const after = MOVED.map((entry) =>
    entry.names.at(-1) === 'first' ? { ...entry, names: ['owner', 'first, renamed'] } : entry,
  )
  const mapping = { [FILE]: [{ from: ['owner', 'first'], to: ['owner', 'first, renamed'] }] }
  const result = compare(PLAIN, after, mapping, { [FILE]: MOVED_FILE })
  assert.equal(result.equal, true, result.summary)
})

test('a mapping may declare a case added to a moved file, by the old path', () => {
  const added = ['owner', 'new case']
  const after = [...MOVED, row(added, 'pass', 'case', MOVED_FILE)]
  const mapping = { [FILE]: [{ from: null, to: added, reason: 'covers the new branch' }] }
  assert.equal(compare(PLAIN, after, null, { [FILE]: MOVED_FILE }).equal, false)
  const result = compare(PLAIN, after, mapping, { [FILE]: MOVED_FILE })
  assert.deepEqual(result.errors, [])
  assert.equal(result.equal, true, result.summary)
})

test('a mapping that names a moved file by its new path is refused', () => {
  // Keyed by the new path, a drop entry would claim the moved row and hide the lost case.
  const dropped = MOVED.filter((entry) => entry.names.at(-1) !== 'first')
  const mapping = { [MOVED_FILE]: [{ from: ['owner', 'first'], to: null, reason: 'not needed' }] }
  const result = compare(PLAIN, dropped, mapping, { [FILE]: MOVED_FILE })
  assert.equal(result.equal, false)
  assert.deepEqual(result.errors, [
    `${MOVED_FILE}: a mapping names a moved file by its old path, ${FILE}`,
  ])
})

test('a path map that names no file of the old list, or is not paths, is an error', () => {
  const absent = compare(PLAIN, MOVED, null, { 'tests/unit/local/absent.test.ts': MOVED_FILE })
  assert.equal(absent.equal, false)
  assert.deepEqual(absent.errors, [
    'tests/unit/local/absent.test.ts: the old list has no row in this file',
  ])
  assert.equal(absent.summary, 'case lists not compared: 1 path map error')

  for (const paths of [[], 'x', { [FILE]: 7 }, { [FILE]: '' }]) {
    const result = compare(PLAIN, MOVED, null, paths)
    assert.equal(result.equal, false, JSON.stringify(paths))
    assert.equal(result.errors.length, 1, JSON.stringify(paths))
  }
})

test('two old files may not end at one path, where one could stand in for the other', () => {
  const other = 'tests/unit/local/other.test.ts'
  const twin = PLAIN.map((entry) => ({ ...entry, file: other }))
  // The second file's cases are dropped and the first file's run twice: equal counts, one path.
  const doubled = [...MOVED, ...MOVED]
  const merged = compare([...PLAIN, ...twin], doubled, null, {
    [FILE]: MOVED_FILE,
    [other]: MOVED_FILE,
  })
  assert.equal(merged.equal, false)
  assert.deepEqual(merged.errors, [`${other}: ${FILE} already ends at ${MOVED_FILE}`])

  const alreadyThere = PLAIN.map((entry) => ({ ...entry, file: MOVED_FILE }))
  const onto = compare([...PLAIN, ...alreadyThere], doubled, null, { [FILE]: MOVED_FILE })
  assert.equal(onto.equal, false)
  assert.deepEqual(onto.errors, [`${FILE}: ${MOVED_FILE} already ends at ${MOVED_FILE}`])
})

test('a list line that is not a row is refused with its line number', () => {
  assert.deepEqual(parseCaseList(lines(PLAIN) + '\n', 'list.jsonl'), PLAIN)
  for (const bad of [
    'not json',
    JSON.stringify({ ...PLAIN[0], names: 'owner first' }),
    JSON.stringify({ ...PLAIN[0], names: [] }),
    JSON.stringify({ ...PLAIN[0], outcome: 'passed' }),
    JSON.stringify({ ...PLAIN[0], type: 'test' }),
    JSON.stringify({ ...PLAIN[0], file: '' }),
  ]) {
    assert.throws(() => parseCaseList(lines(PLAIN) + bad + '\n', 'list.jsonl'), /list\.jsonl:7: /)
  }
})

function temporaryDirectory(t, prefix) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function runComparator(args) {
  return spawnSync(process.execPath, [comparator, ...args], { encoding: 'utf8', timeout: 30_000 })
}

test('the command prints one line and exits 0 when equal, and lists every difference with counts and exits 1', (t) => {
  const directory = temporaryDirectory(t, 'case-list-')
  const before = join(directory, 'before.jsonl')
  const after = join(directory, 'after.jsonl')
  const mapping = join(directory, 'mapping.json')
  writeFileSync(before, lines(WITH_SUBTESTS))
  writeFileSync(after, lines(CONVERTED))
  writeFileSync(mapping, JSON.stringify(MAPPING))

  const equal = runComparator(['compare', before, after, '--mapping', mapping])
  assert.equal(equal.status, 0, equal.stderr)
  assert.equal(equal.stdout, 'case lists equal: 3 cases in 1 file, 3 mapping entries applied\n')

  const unmapped = runComparator(['compare', before, after])
  assert.equal(unmapped.status, 1)
  assert.equal(
    unmapped.stdout,
    [
      'case lists differ: 2 missing from after, 1 extra in after, 0 outcomes changed (4 cases before, 3 after)',
      '',
      'Missing from after (2):',
      `  ${FILE} > owner > releases > on failure [pass]`,
      `  ${FILE} > owner > releases [pass]`,
      '',
      'Extra in after (1):',
      `  ${FILE} > owner > releases > when the test fails [pass]`,
      '',
    ].join('\n'),
  )

  writeFileSync(
    after,
    lines([
      ...CONVERTED.map((entry) =>
        entry.names.at(-1) === 'plain' ? { ...entry, outcome: 'skip' } : entry,
      ),
      row(['owner', 'releases', 'on success']),
      row(['owner', 'releases', 'on success']),
    ]),
  )
  const changed = runComparator(['compare', before, after, '--mapping', mapping])
  assert.equal(changed.status, 1)
  assert.equal(
    changed.stdout,
    [
      'case lists differ: 0 missing from after, 2 extra in after, 1 outcome changed (3 cases before, 5 after)',
      '',
      'Extra in after (2):',
      `  ${FILE} > owner > releases > on success [pass] ×2`,
      '',
      'Outcome changed (1):',
      `  ${FILE} > owner > plain: pass -> skip`,
      '',
    ].join('\n'),
  )

  writeFileSync(mapping, JSON.stringify({ [FILE]: [{ from: ['owner', 'gone'], to: null }] }))
  const badMapping = runComparator(['compare', before, after, '--mapping', mapping])
  assert.equal(badMapping.status, 1)
  assert.match(
    badMapping.stdout,
    /^case lists not compared: 1 mapping error\n\nMapping errors \(1\):\n/,
  )
})

test('the command takes a path map with --paths', (t) => {
  const directory = temporaryDirectory(t, 'case-list-paths-')
  const before = join(directory, 'before.jsonl')
  const after = join(directory, 'after.jsonl')
  const paths = join(directory, 'paths.json')
  writeFileSync(before, lines(PLAIN))
  writeFileSync(after, lines(MOVED))
  writeFileSync(paths, JSON.stringify({ [FILE]: MOVED_FILE }))
  const plain = spawnSync(process.execPath, [comparator, 'compare', before, after], {
    encoding: 'utf8',
  })
  assert.equal(plain.status, 1, plain.stdout)
  const mapped = spawnSync(
    process.execPath,
    [comparator, 'compare', before, after, '--paths', paths],
    { encoding: 'utf8' },
  )
  assert.equal(mapped.status, 0, mapped.stdout + mapped.stderr)
  assert.equal(mapped.stdout, 'case lists equal: 4 cases in 1 file, 1 path mapped\n')
  writeFileSync(paths, '{')
  const broken = spawnSync(
    process.execPath,
    [comparator, 'compare', before, after, '--paths', paths],
    { encoding: 'utf8' },
  )
  assert.equal(broken.status, 2, broken.stdout)
  // `null` and `false` are JSON, and would otherwise read as no map given.
  for (const flag of ['--paths', '--mapping']) {
    for (const content of ['null', 'false', '[]']) {
      writeFileSync(paths, content)
      const empty = spawnSync(
        process.execPath,
        [comparator, 'compare', before, before, flag, paths],
        { encoding: 'utf8' },
      )
      assert.equal(empty.status, 2, `${flag} ${content}: ${empty.stdout}`)
      assert.match(empty.stderr, /does not hold an object/)
    }
  }
})

test('the command exits 2 for a wrong call or a list it cannot read', (t) => {
  const directory = temporaryDirectory(t, 'case-list-')
  const list = join(directory, 'list.jsonl')
  writeFileSync(list, lines(PLAIN))
  const broken = join(directory, 'broken.jsonl')
  writeFileSync(broken, '{"file":\n')

  for (const args of [
    [],
    ['compare', list],
    ['compare', list, list, '--mapping'],
    ['compare', list, list, '--unknown', 'x'],
    ['compare', list, join(directory, 'absent.jsonl')],
    ['compare', list, broken],
  ]) {
    const result = runComparator(args)
    assert.equal(result.status, 2, JSON.stringify(args) + result.stdout + result.stderr)
    assert.equal(result.stdout, '')
    assert.notEqual(result.stderr, '')
  }
})

// One body for both runners: a passing case in a describe, a nested describe, cases skipped each
// way, a failing case, a todo, a describe skipped whole and a describe of skipped cases.
const FIXTURE_BODY = `
describe('owner', () => {
  test('passes', () => {})
  describe('nested', () => {
    test('passes inside', () => {})
  })
  test('skipped by option', { skip: true }, () => {})
  test.skip('skipped by modifier', () => {})
  test('skips itself', (t) => {
    t.skip()
  })
  test.todo('to do')
  test('fails', () => {
    throw new Error('expected failure')
  })
  describe.skip('skipped whole', () => {
    test('inside', () => {})
  })
  describe('all skipped', () => {
    test.skip('only', () => {})
  })
})
`

const FIXTURE_FILE = 'tests/unit/local/sample.test.mjs'

/** A package directory holding the fixture for one runner, with the repository's modules in reach. */
function fixturePackage(base, name, runner) {
  const cwd = join(base, name)
  mkdirSync(join(cwd, 'tests/unit/local'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}')
  writeFileSync(
    join(cwd, FIXTURE_FILE),
    `import { describe, test } from '${runner}'\n${FIXTURE_BODY}`,
  )
  return cwd
}

function runnerEnvironment(extra) {
  // CI asks for colour, which would put escape codes inside the lines read here.
  const env = { ...process.env, NO_COLOR: '1', ...extra }
  delete env.FORCE_COLOR
  delete env.NODE_TEST_CONTEXT
  if (!('TEST_INVENTORY' in extra)) {
    delete env.TEST_INVENTORY
  }
  return env
}

function runVitest(cwd, env) {
  writeFileSync(
    join(cwd, 'vitest.config.mjs'),
    `export default { test: { include: ['tests/**/*.test.mjs'], reporters: ['default', ${JSON.stringify(vitestReporter)}] } }\n`,
  )
  const result = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run'], {
    cwd,
    env: runnerEnvironment(env),
    encoding: 'utf8',
    timeout: 120_000,
  })
  assert.ifError(result.error)
  return result
}

test('the Vitest reporter writes the lines the built-in reporter writes, for a real run of each', (t) => {
  const base = temporaryDirectory(t, 'case-list-runners-')
  symlinkSync(join(root, 'node_modules'), join(base, 'node_modules'), 'dir')
  const nodeList = join(base, 'node.jsonl')
  const vitestList = join(base, 'lists/vitest.jsonl')

  const nodeRun = spawnSync(
    process.execPath,
    [
      '--test',
      `--test-reporter=${nodeReporter}`,
      `--test-reporter-destination=${nodeList}`,
      FIXTURE_FILE,
    ],
    {
      cwd: fixturePackage(base, 'on-node-test', 'node:test'),
      env: runnerEnvironment({}),
      encoding: 'utf8',
      timeout: 120_000,
    },
  )
  assert.ifError(nodeRun.error)
  assert.equal(nodeRun.status, 1, nodeRun.stdout + nodeRun.stderr)

  const vitestCwd = fixturePackage(base, 'on-vitest', 'vitest')
  const vitestRun = runVitest(vitestCwd, { TEST_INVENTORY: vitestList })
  assert.equal(vitestRun.status, 1, vitestRun.stdout + vitestRun.stderr)
  assert.match(vitestRun.stdout, /1 failed \| 2 passed \| 5 skipped \| 1 todo/)

  const compared = runComparator(['compare', nodeList, vitestList])
  assert.equal(
    compared.stdout + compared.stderr,
    [
      'case lists equal: 8 cases in 1 file, 1 suite skipped whole (1 case inside not compared)',
      '',
    ].join('\n'),
  )
  assert.equal(compared.status, 0)

  const written = parseCaseList(readFileSync(vitestList, 'utf8'), vitestList)
  const cases = written
    .filter((entry) => entry.type === 'case')
    .map((entry) => [entry.file, entry.names.join(' > '), entry.outcome])
  assert.deepEqual(cases, [
    [FIXTURE_FILE, 'owner > passes', 'pass'],
    [FIXTURE_FILE, 'owner > nested > passes inside', 'pass'],
    [FIXTURE_FILE, 'owner > skipped by option', 'skip'],
    [FIXTURE_FILE, 'owner > skipped by modifier', 'skip'],
    [FIXTURE_FILE, 'owner > skips itself', 'skip'],
    [FIXTURE_FILE, 'owner > to do', 'todo'],
    [FIXTURE_FILE, 'owner > fails', 'fail'],
    [FIXTURE_FILE, 'owner > skipped whole > inside', 'skip'],
    [FIXTURE_FILE, 'owner > all skipped > only', 'skip'],
  ])
  const suites = written
    .filter((entry) => entry.type === 'suite')
    .map((entry) => [entry.names.join(' > '), entry.outcome])
  assert.deepEqual(suites, [
    ['owner > nested', 'pass'],
    ['owner > skipped whole', 'skip'],
    ['owner > all skipped', 'skip'],
    ['owner', 'fail'],
  ])
})

test('the Vitest reporter writes nothing when TEST_INVENTORY is unset', (t) => {
  const base = temporaryDirectory(t, 'case-list-runners-')
  symlinkSync(join(root, 'node_modules'), join(base, 'node_modules'), 'dir')
  const cwd = fixturePackage(base, 'on-vitest', 'vitest')
  const result = runVitest(cwd, {})
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout, /1 failed \| 2 passed/)
  assert.deepEqual(readdirSync(base).sort(), ['node_modules', 'on-vitest'])
  // Vitest keeps its own cache under the package's node_modules.
  const left = readdirSync(cwd).filter((name) => name !== 'node_modules')
  assert.deepEqual(left.sort(), ['package.json', 'tests', 'vitest.config.mjs'])
})
