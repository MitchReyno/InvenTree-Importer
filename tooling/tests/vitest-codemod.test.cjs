'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { convert } = require('../vitest-codemod/to-vitest.cjs')

const IMPORT = "import { describe, test } from 'node:test'\n"

/** The body a file converts to, after its import line. */
function converted(body, importLine = IMPORT) {
  const { source, notes } = convert(importLine + body)
  const [first, ...rest] = source.split('\n')
  return { importLine: first, body: rest.join('\n'), notes }
}

test('imports become named Vitest imports', () => {
  const cases = [
    ["import test from 'node:test'\n", "import { test } from 'vitest'"],
    ["import { describe, it } from 'node:test'\n", "import { describe, it } from 'vitest'"],
    [
      "import test, { describe, type TestContext } from 'node:test'\n",
      "import { test, describe, type TestContext } from 'vitest'",
    ],
  ]
  for (const [importLine, expected] of cases) {
    assert.equal(converted('', importLine).importLine, expected)
  }
})

test('suite hooks are renamed, and other calls named before or after are left', () => {
  const { importLine, body } = converted(
    'before(() => {})\nafter(async () => {})\nclock.after(5)\nrunBefore()\n',
    "import { after, before, beforeEach, describe } from 'node:test'\n",
  )
  assert.equal(importLine, "import { afterAll, beforeAll, beforeEach, describe } from 'vitest'")
  assert.equal(body, 'beforeAll(() => {})\nafterAll(async () => {})\nclock.after(5)\nrunBefore()\n')
})

test("a file's own helper named before or after keeps its name", () => {
  const { importLine, body } = converted(
    'function after(event) {}\nafter(1)\nbefore(() => {})\n',
    "import { before, describe, test } from 'node:test'\n",
  )
  assert.equal(importLine, "import { beforeAll, describe, test } from 'vitest'")
  assert.equal(body, 'function after(event) {}\nafter(1)\nbeforeAll(() => {})\n')
})

test("a test's cleanup hooks keep their order through testCleanup", () => {
  const kit = "import { testCleanup } from '@invimport/test-kit'\n"
  assert.equal(
    converted('t.after(() => close())\nt.after(() => stop())\n').body,
    `${kit}testCleanup(t).after(() => close())\ntestCleanup(t).after(() => stop())\n`,
  )
  // An import the file already has takes the name; one that names it is left.
  assert.equal(
    converted("import { ownedResources } from '@invimport/test-kit'\nt.after(close)\n").body,
    "import { ownedResources, testCleanup } from '@invimport/test-kit'\ntestCleanup(t).after(close)\n",
  )
  const named =
    "import { testCleanup } from '@invimport/test-kit'\ntestCleanup(t).after(a)\nt.after(b)\n"
  assert.equal(converted(named).body, named.replace('t.after(b)', 'testCleanup(t).after(b)'))
  assert.equal(converted('time.clock.after(1)\n').body, 'time.clock.after(1)\n')
})

test('a mocked method becomes a spy with the same implementation', () => {
  const { importLine, body } = converted(
    [
      "t.mock.method(client, 'query', async (text: string, values = [a, b]) => rows(text))",
      "const spy = mock.method(fs, 'readFileSync')",
      "mock.method(store, 'load', () => first, { times: 1 })",
      '',
    ].join('\n'),
    "import { describe, mock, test } from 'node:test'\n",
  )
  assert.equal(importLine, "import { describe, test, vi } from 'vitest'")
  assert.equal(
    body,
    [
      "vi.spyOn(client, 'query').mockImplementation(async (text: string, values = [a, b]) => rows(text))",
      "const spy = vi.spyOn(fs, 'readFileSync')",
      "vi.spyOn(store, 'load').mockImplementationOnce(() => first)",
      '',
    ].join('\n'),
  )
})

test('a mocked method with options the table lacks is left and named', () => {
  const { body, notes } = converted("mock.method(store, 'load', () => 1, { times: 2 })\n")
  assert.equal(body, "mock.method(store, 'load', () => 1, { times: 2 })\n")
  assert.deepEqual(notes, ['a mock call with no table row'])
})

test('restoring a spy and reading its calls use the Vitest names', () => {
  assert.equal(
    converted(
      'spy.mock.restore()\nconst first = spy.mock.calls[0].arguments\nspy.mock.callCount()\n',
    ).body,
    'spy.mockRestore()\nconst first = spy.mock.calls[0]\nspy.mock.calls.length\n',
  )
})

// The built-in runner fakes `clearTimeout` whenever it fakes `setTimeout`; Vitest fakes what is listed.
test("a faked timer's clear function is faked with it, once", () => {
  const { body } = converted(
    [
      't.mock.timers.enable({ apis: ["setInterval", \'setImmediate\'] })',
      "t.mock.timers.enable({ apis: ['setTimeout', 'clearTimeout'] })",
      "t.mock.timers.enable({ apis: ['Date'] })",
      '',
    ].join('\n'),
  )
  assert.equal(
    body,
    [
      'vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", \'setImmediate\', \'clearImmediate\'] })',
      "vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })",
      "vi.useFakeTimers({ toFake: ['Date'] })",
      '',
    ].join('\n'),
  )
})

test('fake timers use the Vitest clock', () => {
  const { importLine, body } = converted(
    [
      "t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })",
      't.mock.timers.tick(50)',
      'mock.timers.setTime(2000)',
      't.mock.timers.reset()',
      'mock.timers.enable()',
      '',
    ].join('\n'),
  )
  assert.equal(importLine, "import { describe, test, vi } from 'vitest'")
  assert.equal(
    body,
    [
      "vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1000 })",
      'vi.advanceTimersByTime(50)',
      'vi.setSystemTime(2000)',
      'vi.useRealTimers()',
      'vi.useFakeTimers()',
      '',
    ].join('\n'),
  )
})

test('a timeout stays, a skip reason becomes a comment, and concurrency goes', () => {
  assert.equal(
    converted(
      [
        "test('a', { timeout: 5_000 }, () => {})",
        "test('b', { skip: 'needs Docker' }, () => {})",
        "describe('c', { concurrency: true }, () => {})",
        "describe('d', { concurrency: 4, timeout: 9 }, () => {})",
        "describe('e', { timeout: 9, concurrency: false }, () => {})",
        '',
      ].join('\n'),
    ).body,
    [
      "test('a', { timeout: 5_000 }, () => {})",
      "test('b', { skip: true /* 'needs Docker' */ }, () => {})",
      "describe('c', () => {})",
      "describe('d', { timeout: 9 }, () => {})",
      "describe('e', { timeout: 9 }, () => {})",
      '',
    ].join('\n'),
  )
})

test('subtests and unknown context members are left and named', () => {
  const subtests = converted("await t.test('inner', () => {})\n")
  assert.equal(subtests.body, "await t.test('inner', () => {})\n")
  assert.deepEqual(subtests.notes, ['subtests'])

  assert.deepEqual(converted("t.diagnostic('x')\n").notes, [
    'a test-context member with no table row',
  ])
  assert.deepEqual(converted('const all = spy.mock.calls.map((c) => c.arguments)\n').notes, [
    'a mock-call record with no table row',
  ])
  assert.deepEqual(converted("test('plain', () => {})\n").notes, [])
})

test('a file with no node:test import is left alone and named', () => {
  const { source, notes } = convert("import { test } from 'vitest'\n")
  assert.equal(source, "import { test } from 'vitest'\n")
  assert.deepEqual(notes, ['no single-line value import from node:test'])
})

test('a context of another name converts as `t` does', () => {
  const { body, importLine, notes } = converted(
    [
      'test("x", async (context) => {',
      '  context.mock.method(globalThis, "fetch", async () => reply)',
      '  context.mock.timers.enable({ apis: ["Date"] })',
      '  context.after(() => close())',
      '  context.mock.restoreAll()',
      '})',
    ].join('\n'),
  )
  assert.equal(
    body,
    [
      "import { testCleanup } from '@invimport/test-kit'",
      'test("x", async (context) => {',
      '  vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply)',
      '  vi.useFakeTimers({ toFake: ["Date"] })',
      '  testCleanup(context).after(() => close())',
      '  vi.restoreAllMocks()',
      '})',
    ].join('\n'),
  )
  assert.equal(importLine, "import { describe, test, vi } from 'vitest'")
  assert.deepEqual(notes, [])
})

test('a tracker call with no row is left and named, whatever its receiver', () => {
  for (const call of ['t.mock.reset()', 'context.mock.module("x")', 'this.mock.getter(a, "b")']) {
    const { body, notes } = converted(call)
    assert.equal(body, call)
    assert.deepEqual(notes, ['a mock call with no table row'], call)
  }
  // A mock function's own record is not a tracker.
  assert.deepEqual(converted('spy.mock.calls.length').notes, [])
  assert.deepEqual(converted('context.todo("later")').notes, [
    'a test-context member with no table row',
  ])
})

test('several import lines become one, so the file imports one runner', () => {
  const { source, notes } = convert(
    [
      "import assert from 'node:assert/strict'",
      "import { describe } from 'node:test'",
      "import { mock, test } from 'node:test'",
      "import { thing } from './thing.ts'",
      'describe("x", () => { test("y", () => { mock.fn() }) })',
      '',
    ].join('\n'),
  )
  assert.equal(
    source,
    [
      "import assert from 'node:assert/strict'",
      "import { describe, test, vi } from 'vitest'",
      "import { thing } from './thing.ts'",
      'describe("x", () => { test("y", () => { vi.fn() }) })',
      '',
    ].join('\n'),
  )
  assert.deepEqual(notes, [])
})

test('a type-only import line leaves the file for a person', () => {
  const original =
    "import { test } from 'node:test'\nimport type { TestContext } from 'node:test'\n"
  const { source, notes } = convert(original)
  assert.equal(source, original)
  assert.deepEqual(notes, ['no single-line value import from node:test'])
})

test("an option of the same name on another call is the test's own and stays", () => {
  const body = [
    "describe('drain', { concurrency: 1 }, () => {",
    "  test('one slot', { concurrency: 2, timeout: 5 }, async (t) => {",
    '    const fixture = await drainFixture(t, { concurrency: 1 })',
    "    await run({ skip: 'later', concurrency: 4 })",
    '  })',
    '})',
    '',
  ].join('\n')
  assert.equal(
    converted(body).body,
    [
      "describe('drain', () => {",
      "  test('one slot', { timeout: 5 }, async (t) => {",
      '    const fixture = await drainFixture(t, { concurrency: 1 })',
      "    await run({ skip: 'later', concurrency: 4 })",
      '  })',
      '})',
      '',
    ].join('\n'),
  )
})

test('a skip reason chosen by a condition is left and named', () => {
  const body = "test('needs the image', { skip: image ? false : 'no decoder image' }, () => {})\n"
  const result = converted(body)
  assert.equal(result.body, body)
  assert.deepEqual(result.notes, ['a skip reason the table has no row for'])
  assert.deepEqual(converted("test('a', { skip: 'later' }, () => {})\n").notes, [])
  assert.deepEqual(
    converted("test('a', { skip: !ready }, () => { run({ skip: 'x' }) })\n").notes,
    [],
  )
})
