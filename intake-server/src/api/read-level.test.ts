import { assert, describe, test } from 'vitest'
import { READ_LEVEL_HEADER } from '@invimport/contracts'
import { forReadLevel } from './read-level.ts'

const at = (level: string | string[]) => ({ [READ_LEVEL_HEADER]: level })

function read() {
  return {
    id: 'batch',
    details: { authorship: {}, cited_observations: [], revision_source: {}, change_kinds: [] },
    continuation: { state: 'open' },
    read_underway: false,
    refused_tool: { event: 'item' },
    undelivered: 'unconfirmed',
    moved_from: 'attempt',
    moved_to: null,
    lot_briefs: [],
    sessions: [
      { id: 'one', continuation: null, parked: true, resume_unavailable: true },
      { id: 'two', archived_batch: true, match_work: { queued: 1 }, match_batches: ['b'] },
    ],
  }
}

describe('read-level', () => {
  test('the latest level gets the read itself', () => {
    const value = read()
    assert.strictEqual(forReadLevel(at('6'), value), value)
    assert.strictEqual(forReadLevel(at('9999'), value), value)
  })

  test('each older level loses exactly the fields added after it, at any depth', () => {
    const {
      undelivered: _undelivered,
      moved_from: _from,
      moved_to: _to,
      lot_briefs: _briefs,
      ...five
    } = read()
    assert.deepEqual(forReadLevel(at('5'), read()) as unknown, five)
    const { refused_tool: _added, ...four } = five
    assert.deepEqual(forReadLevel(at('4'), read()) as unknown, four)
    assert.deepEqual(forReadLevel(at('3'), read()) as unknown, { ...four, details: {} })
    assert.deepEqual(forReadLevel(at('2'), read()) as unknown, {
      id: 'batch',
      details: {},
      continuation: { state: 'open' },
      sessions: read().sessions,
    })
    assert.deepEqual(forReadLevel(at('1'), read()) as unknown, {
      id: 'batch',
      details: {},
      continuation: { state: 'open' },
      sessions: [{ id: 'one', continuation: null }, { id: 'two' }],
    })
    assert.deepEqual(forReadLevel(at('0'), read()) as unknown, {
      id: 'batch',
      details: {},
      sessions: [{ id: 'one' }, { id: 'two' }],
    })
  })

  test('a missing or unreadable level is a build from before levels', () => {
    const oldest = forReadLevel(at('0'), read())
    for (const headers of [{}, at(''), at('-1'), at('3.0'), at('12345'), at('three'), at(['3'])]) {
      assert.deepEqual(forReadLevel(headers, read()), oldest, JSON.stringify(headers))
    }
  })

  test('values that are not objects pass through, and the read is not changed in place', () => {
    const value = read()
    forReadLevel(at('0'), value)

    assert.deepEqual(value, read())
    assert.isNull(forReadLevel(at('0'), null))
    assert.strictEqual(forReadLevel(at('0'), 'text'), 'text')
    assert.deepEqual(forReadLevel(at('0'), [1, null, 'a']), [1, null, 'a'])
  })
})
