import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { validate, type RecordExistingValuesDto } from '@invimport/contracts'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { closedLookups, keepClosedLookups, keptLookupKey } from './closed-lookups'

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const SCOPE = {
  origin: 'http://127.0.0.1:4310',
  actorId: id(1),
  targetId: id(2),
  targetContextId: id(3),
}
const PREFIX = serverQueryKey(SCOPE, 'records-existing-lookup', id(4), '8')
const PART = 'part:1'

/** A lookup's answer for one record. */
function answer(name: string): RecordExistingValuesDto {
  const read: RecordExistingValuesDto = {
    target_context_id: id(3),
    records: [{ key: PART, status: 'found', fields: [{ name: 'name', value: name }] }],
    truncated: false,
  }
  validate('RecordExistingValues', read)

  return read
}

describe('closed-lookups', () => {
  let client: QueryClient
  beforeEach(() => {
    client = createServerQueryClient()
  })
  afterEach(() => client.clear())

  /** Caches a lookup's answer for one record, as read at this time. */
  function looked(selection: string, updatedAt: number, name: string, prefix = PREFIX) {
    client.setQueryData([...prefix, selection], answer(name), { updatedAt })
  }

  const kept = (prefix = PREFIX) => closedLookups(client).get(keptLookupKey(prefix, PART))

  it('holds each record’s newest read, whichever selection asked for it', () => {
    looked('a', 200, 'newer')
    looked('b', 100, 'older')

    expect(kept()).toMatchObject({ checkedAt: 200, targetContextId: id(3) })
    expect(kept()?.record).toEqual(answer('newer').records[0])
  })

  it('keeps another revision’s reads apart, and other reads out', () => {
    const later = serverQueryKey(SCOPE, 'records-existing-lookup', id(4), '9')
    looked('a', 100, 'at 8')
    looked('a', 200, 'at 9', later)
    looked('a', 300, 'other', serverQueryKey(SCOPE, 'something-else', id(4), '8'))

    expect(kept()?.checkedAt).toBe(100)
    expect(kept(later)?.checkedAt).toBe(200)
    expect(closedLookups(client).size).toBe(2)
  })

  it('stays as it was when it closed, whatever the cache does after', () => {
    looked('a', 100, 'first')
    keepClosedLookups(client)
    looked('a', 200, 'second')
    keepClosedLookups(client)
    expect(kept()?.checkedAt).toBe(100)
    client.clear()
    expect(kept()?.checkedAt).toBe(100)
  })
})
