import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  matchReadDigest,
  matchValidationDigest,
  type MatchReadReceipt,
} from './match-receipts.service.ts'

const hex = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

function receipt(sequence: number, outcome = 'found'): MatchReadReceipt {
  return {
    id: `read-${sequence}`,
    sequence,
    intent: hex(`intent ${sequence}`),
    outcome,
    result: hex(`${outcome} ${sequence}`),
  }
}

interface Validation {
  lot: string
  reads?: MatchReadReceipt[]
  /** False when only its reads were retained. */
  validated?: boolean
  /** Reads the journal holds, when they differ from what the findings were computed from. */
  journal?: (MatchReadReceipt & { valid?: boolean })[]
  result?: string
  localValid?: boolean
  findings?: string
}

function digest(...validations: Validation[]) {
  const { pool } = fakePool([
    {
      match: 'manual_match_validation',
      reply: () =>
        validations
          .filter(({ validated = true }) => validated)
          .map(({ lot, reads = [], result = 'passed', localValid = true, findings }) => {
            const bytes = Buffer.from(JSON.stringify({ read_digest: hex(canonicalRecord(reads)) }))
            return {
              lot_id: lot,
              kind: 'search',
              search_generation: '1',
              identity_revision: '1',
              outcome_revision: '1',
              keys: hex('keys'),
              local: hex('local'),
              result,
              findings: findings ?? hex(bytes),
              findings_bytes: bytes,
              local_valid: localValid,
            }
          }),
    },
    {
      match: 'manual_list_read',
      reply: () =>
        validations.flatMap(({ lot, reads = [], journal = reads }) =>
          journal.map((row) => ({ valid: true, ...row, lot_id: lot })),
        ),
    },
  ])
  return matchValidationDigest(pool as unknown as PoolClient, 'batch', 'command')
}

describe('match-receipts.service', () => {
  test('the read digest depends on every receipt and its order', () => {
    const pair = [receipt(1), receipt(2)]

    assert.strictEqual(matchReadDigest([]), hex('[]'))
    assert.strictEqual(matchReadDigest(pair), matchReadDigest([receipt(1), receipt(2)]))
    assert.notStrictEqual(matchReadDigest(pair), matchReadDigest([...pair].reverse()))
    assert.notStrictEqual(matchReadDigest(pair), matchReadDigest(pair.slice(0, 1)))
  })

  test('a passed validation is bound with its reads, or with an explicitly empty journal', async () => {
    const whole = await digest({ lot: 'a', reads: [receipt(1), receipt(2)] }, { lot: 'b' })
    const same = await digest({ lot: 'a', reads: [receipt(1), receipt(2)] }, { lot: 'b' })
    const fewer = await digest({ lot: 'a', reads: [receipt(1)] }, { lot: 'b' })

    assert.lengthOf(whole, 32)
    assert.isTrue(whole.equals(same))
    assert.isFalse(whole.equals(fewer))
  })

  test('evidence that no longer supports the validation is corrupt, never accepted', async () => {
    const reads = [receipt(1), receipt(2)]
    const corrupt: Validation[] = [
      { lot: 'a', reads, journal: [receipt(1)] },
      { lot: 'a', reads: [], journal: [receipt(1)] },
      { lot: 'a', reads: [receipt(1), receipt(3)] },
      { lot: 'a', reads, journal: [{ ...receipt(1), valid: false }, receipt(2)] },
      { lot: 'a', reads: [receipt(1, 'unavailable')] },
      { lot: 'a', reads, validated: false },
      { lot: 'a', result: 'blocked' },
      { lot: 'a', localValid: false },
      { lot: 'a', findings: hex('other') },
    ]
    for (const validation of corrupt) {
      await expect(digest(validation), JSON.stringify(validation)).rejects.toMatchObject({
        code: 'retained_preparation_corrupt',
        statusCode: 409,
      })
    }
  })
})
