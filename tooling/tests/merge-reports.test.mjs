import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { mergeInventories, mergeJunit } = require('../test-placement/merge-reports.cjs')
const { keptOnNodeTest } = require('../test-placement/node-projects.cjs')

const root = resolve(import.meta.dirname, '../..')
const tool = join(root, 'tooling/test-placement/merge-reports.cjs')

const row = (file, name) =>
  JSON.stringify({ file, names: ['suite', name], type: 'case', outcome: 'pass' })

// As Vitest's and the built-in runner's JUnit reporters write them.
const VITEST_JUNIT = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="2" failures="1" errors="0" time="1.5">
    <testsuite name="src/a/x.functional.serial.test.ts" tests="2" failures="1" errors="0" skipped="0" time="1.5">
        <testcase classname="src/a/x.functional.serial.test.ts" name="suite > one" time="1"/>
        <testcase classname="src/a/x.functional.serial.test.ts" name="suite > two" time="0.5">
            <failure message="refused"/>
        </testcase>
    </testsuite>
</testsuites>
`
const NODE_JUNIT = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
\t<testsuite name="mounted" time="2" disabled="0" errors="0" tests="2" failures="1" skipped="0" hostname="h">
\t\t<testcase name="three" time="1" classname="mounted" file="/w/tests/agents/shared-vm.functional.test.ts"/>
\t\t<testcase name="four" time="1" classname="mounted" file="/w/tests/agents/shared-vm.functional.test.ts">
\t\t\t<failure type="testCodeFailure" message="no"/>
\t\t</testcase>
\t</testsuite>
</testsuites>
`

const cases = (junit) => [...junit.matchAll(/<testcase\b[^>]*\sname="([^"]+)"/g)].map((m) => m[1])

function reports(t, files) {
  const directory = mkdtempSync(join(tmpdir(), 'merge-reports-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(directory, name), text)
  }
  const run = () =>
    spawnSync(
      process.execPath,
      [tool, join(directory, 'inventory.jsonl'), join(directory, 'junit.xml')],
      { encoding: 'utf8' },
    )
  const read = (name) => readFileSync(join(directory, name), 'utf8')
  return { directory, run, read }
}

test('the case lists join row by row, whatever ends either file', () => {
  const [mounted] = keptOnNodeTest('intake-server')
  const own = row('src/a/x.functional.serial.test.ts', 'one')
  const extra = row(mounted, 'three')
  for (const [first, second] of [
    [own + '\n', extra + '\n'],
    [own, extra],
    [own + '\n\n', '\n' + extra],
  ]) {
    assert.equal(mergeInventories(first, second), own + '\n' + extra + '\n')
  }
  assert.equal(mergeInventories('', extra + '\n'), extra + '\n')
  assert.equal(mergeInventories(own + '\n', ''), own + '\n')
  assert.equal(mergeInventories(null, extra), extra + '\n')
})

test("the mounted suites join the job's JUnit report, and its counts", () => {
  const merged = mergeJunit(VITEST_JUNIT, NODE_JUNIT)
  assert.deepEqual(cases(merged), ['suite > one', 'suite > two', 'three', 'four'])
  assert.match(
    merged,
    /<testsuites name="vitest tests" tests="4" failures="2" errors="0" time="1.5">/,
  )
  assert.equal(merged.match(/<\/testsuites>/g).length, 1)
  assert.equal(merged.match(/<failure\b/g).length, 2)

  // A run that found no file writes an empty root; a report with none holds nothing to keep.
  const empty =
    '<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" tests="0" failures="0" errors="0" time="0"/>\n'
  assert.deepEqual(cases(mergeJunit(empty, NODE_JUNIT)), ['three', 'four'])
  assert.match(mergeJunit(empty, NODE_JUNIT), /tests="2" failures="1"/)
  assert.equal(mergeJunit('', NODE_JUNIT), NODE_JUNIT)
  assert.equal(mergeJunit(null, NODE_JUNIT), NODE_JUNIT)
})

test('the tool joins each mounted case exactly once, and a second call adds nothing', (t) => {
  const mounted = keptOnNodeTest('intake-server')
  const own = row('src/a/x.functional.serial.test.ts', 'one') + '\n'
  const extra = mounted.map((file) => row(file, 'case') + '\n').join('')
  const { directory, run, read } = reports(t, {
    'inventory.jsonl': own,
    'inventory.jsonl.mounted': extra,
    'junit.xml': VITEST_JUNIT,
    'junit.xml.mounted': NODE_JUNIT,
  })
  for (const expected of [/merged the mounted files' report/, /no mounted report to merge/]) {
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, expected)
    const files = read('inventory.jsonl')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).file)
    assert.deepEqual(files, ['src/a/x.functional.serial.test.ts', ...mounted])
    assert.deepEqual(cases(read('junit.xml')), ['suite > one', 'suite > two', 'three', 'four'])
    assert.equal(existsSync(join(directory, 'inventory.jsonl.mounted')), false)
    assert.equal(existsSync(join(directory, 'junit.xml.mounted')), false)
  }
})

test("with no report of the job's own, the mounted files' report is the report", (t) => {
  const { run, read } = reports(t, {
    'inventory.jsonl.mounted': row('tests/agents/shared-vm.functional.test.ts', 'three') + '\n',
    'junit.xml.mounted': NODE_JUNIT,
  })
  assert.equal(run().status, 0)
  assert.match(read('inventory.jsonl'), /shared-vm\.functional/)
  assert.equal(read('junit.xml'), NODE_JUNIT)
})

test('a mounted JUnit report cut short fails the join and is kept as it was written', (t) => {
  const cut = NODE_JUNIT.replace('</testsuites>\n', '')
  assert.throws(() => mergeJunit(VITEST_JUNIT, cut), /not a whole <testsuites> document/)
  assert.throws(() => mergeJunit(VITEST_JUNIT, ''), /not a whole <testsuites> document/)

  const mounted = row('tests/agents/shared-vm.functional.test.ts', 'three') + '\n'
  const { directory, run, read } = reports(t, {
    'inventory.jsonl': 'x\n',
    'inventory.jsonl.mounted': mounted,
    'junit.xml': VITEST_JUNIT,
    'junit.xml.mounted': cut,
  })
  const result = run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /merge-reports: the mounted JUnit report is not a whole/)
  // The case list still joined; the JUnit pair is untouched.
  assert.equal(read('inventory.jsonl'), 'x\n' + mounted)
  assert.equal(read('junit.xml'), VITEST_JUNIT)
  assert.equal(read('junit.xml.mounted'), cut)
  assert.equal(existsSync(join(directory, 'inventory.jsonl.mounted')), false)

  // With no JUnit of the job's own, a cut one is still refused and kept, not copied over.
  const alone = reports(t, { 'inventory.jsonl': 'x\n', 'junit.xml.mounted': cut })
  assert.equal(alone.run().status, 1)
  assert.equal(alone.read('junit.xml.mounted'), cut)
  assert.equal(existsSync(join(alone.directory, 'junit.xml')), false)
})

test('a shard with no mounted report is left as it is, and the tool needs both paths', (t) => {
  const { run, read } = reports(t, { 'inventory.jsonl': 'x\n', 'junit.xml': VITEST_JUNIT })
  const result = run()
  assert.equal(result.status, 0)
  assert.match(result.stdout, /no mounted report to merge/)
  assert.equal(read('inventory.jsonl'), 'x\n')
  assert.equal(read('junit.xml'), VITEST_JUNIT)
  assert.equal(spawnSync(process.execPath, [tool, 'only-one'], { encoding: 'utf8' }).status, 2)
})
