import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { matchListPath } from '#/inventory/transport.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { journalledReader, parameterRows } from './match-gate.service.ts'

useSystemClock()

describe('match-gate-budgets', () => {
  const scope = {
    batchId: '00000000-0000-4000-8000-000000000010',
    commandId: '00000000-0000-4000-8000-000000000011',
    subjectKind: 'lot',
    subjectId: '00000000-0000-4000-8000-000000000020',
  } as const

  test('journalledReader.list floors fractional monotonic remaining budget for matchListPath', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const timeouts: number[] = []
    const receipts: unknown[][] = []
    const fake = fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
      { match: /^insert into "manual_list_read_intent"/i, reply: () => [] },
      {
        match: /^insert into "manual_list_read_result"/i,
        reply: (values) => {
          receipts.push([...values])
          return []
        },
      },
    ])
    const reader: MatchReader = {
      targetContextId: 'ctx-1',
      async list(operation, timeoutMs) {
        matchListPath(operation, timeoutMs)
        timeouts.push(timeoutMs!)
        return { kind: 'found', count: 0, rows: [] }
      },
      async category() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async part() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async stock() {
        return { kind: 'unavailable', reason: 'transport' }
      },
    }
    const deadline = manual.clock.now() + 251
    manual.stepNow(0.2)
    const journal = journalledReader(fake.pool, reader, scope, deadline)
    const result = await journal.reader.list({
      kind: 'search_parts',
      search: 'LM358',
      limit: 10,
      offset: 0,
    })
    assert.deepEqual(result, { kind: 'found', count: 0, rows: [] })
    assert.deepEqual(timeouts, [250])
    assert.equal(journal.anyUnavailable(), false)
    assert.equal(receipts.length, 1)
  })

  test('journalledReader.list refuses with zero transport calls when clock advances past < 1 ms during intent commit', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    let listCalls = 0
    const resultParams: unknown[][] = []
    const fake = fakePool([
      { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
      {
        match: /^insert into "manual_list_read_intent"/i,
        reply: () => {
          manual.stepNow(99.6)
          return []
        },
      },
      {
        match: /^insert into "manual_list_read_result"/i,
        reply: (values) => {
          resultParams.push([...values])
          return []
        },
      },
    ])
    const reader: MatchReader = {
      targetContextId: 'ctx-1',
      async list() {
        listCalls += 1
        return { kind: 'found', count: 0, rows: [] }
      },
      async category() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async part() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async stock() {
        return { kind: 'unavailable', reason: 'transport' }
      },
    }
    const deadline = manual.clock.now() + 100
    const journal = journalledReader(fake.pool, reader, scope, deadline)
    const result = await journal.reader.list(
      { kind: 'search_parts', search: 'LM358', limit: 10, offset: 0 },
      100,
    )
    assert.deepEqual(result, { kind: 'unavailable', reason: 'transport' })
    assert.equal(listCalls, 0)
    assert.equal(journal.anyUnavailable(), true)
    assert.equal(resultParams.length, 1)
    assert.ok(resultParams[0].includes('unavailable'))
  })

  test('parameterRows floors fractional remaining budget and returns undefined below 1 ms', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const timeouts: number[] = []
    const reader: MatchReader = {
      targetContextId: 'ctx-1',
      async list(operation, timeoutMs) {
        matchListPath(operation, timeoutMs)
        timeouts.push(timeoutMs!)
        return { kind: 'found', count: 0, rows: [] }
      },
      async category() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async part() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async stock() {
        return { kind: 'unavailable', reason: 'transport' }
      },
    }
    const deadline = manual.clock.now() + 124
    manual.stepNow(0.3)
    const found = await parameterRows(reader, '42', deadline)
    assert.deepEqual(found, [])
    assert.deepEqual(timeouts, [123])

    manual.stepNow(123.3)
    const exhausted = await parameterRows(reader, '42', deadline)
    assert.equal(exhausted, undefined)
    assert.deepEqual(timeouts, [123])
  })
})
