import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  AGENT_LOT,
  EMPTY_CAPTURE,
  examineIdentity,
  OPERATOR_LOT,
  testId,
} from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, PROPOSAL } from '#test/support/match-results.ts'
import { identityNow } from './identity-now.service.ts'

const [STALE, CURRENT] = [testId('7', 1), testId('7', 2)]
const sources = [examineIdentity().sources[0]!]
const AMENDMENT = {
  schema_version: 'research-identity/1',
  subject_id: LOT,
  summary: 'The same part.',
  sources,
  relies_on: { fields: ['identity'], sources },
  resolution: 'resolved',
}

const snapshotOf = (...lots: object[]) =>
  ({
    ...EMPTY_CAPTURE,
    parts: [],
    lots: lots.map((lot) => ({ ...lot, id: LOT })),
  }) as unknown as CaptureSnapshotDto

/** A database where Examine's identity of the lot is `stable`, or none is current. */
function client(stable?: string) {
  const values = new Map<string, object>([
    [PROPOSAL, examineIdentity({ subject_id: LOT })],
    [STALE, AMENDMENT],
    [CURRENT, AMENDMENT],
  ])
  return fakePool([
    // `selectStableLotIdentity`
    {
      match: "AND j.stage='examine' AND j.batch_id=$1",
      reply: () => (stable ? [{ id: stable }] : []),
    },
    // `notCurrent` and `selectReliesOnMovedOutcome`
    {
      match: 'WITH RECURSIVE scoped',
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
    },
    { match: 'AS moved', reply: () => [{ moved: false }] },
    {
      match: 'processing_proposal',
      reply: ([id]) => [{ value_bytes: Buffer.from(canonicalRecord(values.get(String(id))!)) }],
    },
  ]).pool as unknown as PoolClient
}

describe('identity-now.service', () => {
  test('a lot is searched only once it is identified, and not once it is retired', async () => {
    const identified = client(PROPOSAL)
    assert.isUndefined(await identityNow(client(), snapshotOf(AGENT_LOT), LOT, undefined))
    const retired = snapshotOf({ ...AGENT_LOT, retired: true })
    assert.isUndefined(await identityNow(identified, retired, LOT, undefined))
    assert.isUndefined(await identityNow(identified, snapshotOf(), LOT, undefined))

    const first = await identityNow(identified, snapshotOf(AGENT_LOT), LOT, undefined)
    assert.deepEqual(first?.identity, { kind: 'examine', proposal_id: PROPOSAL })
    assert.isNotEmpty(first?.keys)
  })

  test('Research’s amendments stay with the identity they amended, but for a stale one', async () => {
    const amended = (proposal_id: string): MatchIdentityDto => ({
      kind: 'examine',
      proposal_id,
      amendments: [STALE, CURRENT],
    })
    const now = async (known: MatchIdentityDto) =>
      (await identityNow(client(PROPOSAL), snapshotOf(AGENT_LOT), LOT, matchRow(known)))?.identity
    assert.deepEqual(await now(amended(PROPOSAL)), {
      kind: 'examine',
      proposal_id: PROPOSAL,
      amendments: [CURRENT],
    })
    assert.deepEqual(await now(amended(testId('7', 3))), { kind: 'examine', proposal_id: PROPOSAL })
  })

  test('a lot the operator added is theirs, whatever it gives', async () => {
    const next = await identityNow(client(), snapshotOf(OPERATOR_LOT), LOT, undefined)
    assert.deepEqual([next?.identity.kind, next?.keys], ['operator', []])
  })
})
