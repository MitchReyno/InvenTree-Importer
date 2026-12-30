import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { checkNewCategory, requestLookup, settledLookup } from './ask.service.ts'
import { CATALOGUE_LOOKUPS_PER_ATTEMPT, type FoundCategory } from './lookup-model.ts'

useSystemClock()

const attempt = testId('a', 1)
const batch = testId('b', 1)
const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as ProcessingConfig

describe('asking the web process to look a record up', () => {
  /** `lookups.repository.ts`'s insert and count, over an attempt that has made `made` already. */
  async function asked(made: number, request: Parameters<typeof requestLookup>[3]) {
    const { pool, queries } = fakePool([
      { match: 'count(*)', reply: () => [[made, '2026-12-28 00:00:00.000+00']] },
      { match: 'INSERT INTO agent_catalogue_lookup', reply: () => [] },
    ])
    const id = await requestLookup(
      (await pool.connect()) as PoolClient,
      config,
      { attemptId: attempt, batchId: batch },
      request,
    )
    return { id, stored: queries.find(({ text }) => text.includes('INSERT'))?.values }
  }

  test('a request names its attempt, batch and scope, and only one of a search, an ID and a category', async () => {
    const search = await asked(0, { model: 'category', query: 'memory' })
    assert.deepEqual(search.stored?.slice(0, 9), [
      search.id,
      attempt,
      batch,
      config.actorId,
      config.targetId,
      config.targetContextId,
      'category',
      'memory',
      null,
    ])
    const read = await asked(CATALOGUE_LOOKUPS_PER_ATTEMPT - 1, {
      model: 'company',
      pk: '12',
    })
    assert.deepEqual(read.stored?.slice(6), [
      'company',
      null,
      '12',
      null,
      new Date('2026-12-28T00:00:15.000Z'),
    ])
    const listing = await asked(0, { model: 'category_parameter', category: '12' })
    assert.deepEqual(listing.stored?.slice(6, 10), ['category_parameter', null, null, '12'])
  })

  test('an attempt at its limit asks nothing', async () => {
    const { id, stored } = await asked(CATALOGUE_LOOKUPS_PER_ATTEMPT, {
      model: 'category',
      query: 'memory',
    })
    assert.isNull(id)
    assert.isUndefined(stored)
  })
})

describe('waiting for a lookup', () => {
  /**
   * A search that reads as each state in turn, then stays at the last; expiring sets `expired`.
   * Only an answered one has matches and a total (`0108_category_lookup.sql`).
   */
  function lookups(states: { state: string; late?: boolean }[]) {
    const left = [...states]
    let expired = false
    return fakePool([
      {
        match: /^update/i,
        reply: () => {
          expired = true
          return []
        },
      },
      {
        match: /^select/i,
        reply: () => {
          const now = left.length > 1 ? left.shift()! : left[0]
          const state = expired ? 'expired' : now?.state
          const found = state === 'answered' ? [[], 0] : [null, null]
          return now ? [[state, ...found, null, null, now.late ?? false]] : []
        },
      },
    ])
  }

  test('it is read until it is settled', async () => {
    const { pool, queries } = lookups([{ state: 'pending' }, { state: 'answered' }])
    assert.strictEqual((await settledLookup(pool, testId('c', 1))).state, 'answered')
    assert.strictEqual(queries.length, 2)
  })

  test('one still pending past its limit is given up', async () => {
    const { pool } = lookups([{ state: 'pending', late: true }])
    assert.strictEqual((await settledLookup(pool, testId('c', 1))).state, 'expired')
  })

  test('one that isn’t there is a fault', async () => {
    const failed = await settledLookup(lookups([]).pool, testId('c', 1)).catch(
      (error: Error) => error,
    )
    assert.propertyVal(failed, 'message', 'catalogue_lookup_missing')
  })
})

describe('checking a new category', () => {
  test('it goes by what the attempt’s searches found', async () => {
    const memory: FoundCategory = {
      pk: '12',
      name: 'Memory',
      path: 'ICs/Memory',
      structural: false,
    }
    const { pool, queries } = fakePool([{ match: /^select/i, reply: () => [['mem', [memory], 1]] }])
    const client = await pool.connect()
    assert.strictEqual(await checkNewCategory(client, attempt, 'memory'), 'name_exists')
    assert.strictEqual(await checkNewCategory(client, attempt, 'Memory cards'), 'checked')
    assert.strictEqual(await checkNewCategory(client, attempt, 'Diodes'), 'unchecked')
    // A company of that name says nothing about a category.
    assert.isTrue(queries.every(({ values }) => values.includes('category')))
  })
})
