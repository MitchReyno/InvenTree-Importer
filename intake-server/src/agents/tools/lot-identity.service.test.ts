import type { MatchIdentityDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { PROPOSAL, storedMatch } from '#test/support/match-results.ts'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { lotIdentityCites, refuseChangedIdentity } from './lot-identity.service.ts'
import { ToolRefusal } from './refusal.ts'

const [AMENDMENT, EARLIER] = [testId('b', 2), testId('b', 3)]

describe('the identity a lot session works under', () => {
  const principal = sessionPrincipal()
  const lead = sessionPrincipal({ stage: 'examine' })
  const identity: MatchIdentityDto = {
    kind: 'examine',
    proposal_id: PROPOSAL,
    amendments: [AMENDMENT],
  }

  const database = (stale: string[] = []) =>
    fakePool([
      {
        match: 'from "processing_match"',
        reply: () => [Object.values(storedMatch(principal.subjectId!, identity))],
      },
      {
        match: 'processing_match_search',
        reply: ([, id]) => (id === EARLIER ? [{ '?column?': 1 }] : []),
      },
      { match: 'from "processing_attempt_mode"', reply: () => [] },
      // The session made the lot's revision itself, so it works under it
      { match: 'processing_identity_work', reply: () => [{ revision: '1' }] },
      {
        match: 'processing_proposal_stale',
        reply: () => stale.map((id) => ({ root: id, id })),
      },
    ])

  const refusal = (error: unknown) => {
    assert.instanceOf(error, ToolRefusal)
    return error.code
  }

  test('what it records is refused as stale while the identity isn’t current', async () => {
    const check = async (as = principal, stale: string[] = []) =>
      refuseChangedIdentity(await database(stale).pool.connect(), as, 'publishing').catch(refusal)
    assert.isUndefined(await check())
    assert.strictEqual(await check(principal, [AMENDMENT]), 'stale')
    assert.isUndefined(await check(lead, [AMENDMENT]))
  })

  test('it may cite the parts of the identity now, and an earlier part is stale', async () => {
    const cites = async (id: string, as = principal) =>
      lotIdentityCites(await database().pool.connect(), as, id).catch(refusal)
    assert.isTrue(await cites(PROPOSAL))
    assert.isTrue(await cites(AMENDMENT))
    assert.strictEqual(await cites(EARLIER), 'stale')
    assert.isFalse(await cites(testId('b', 4)))
    assert.isFalse(await cites(PROPOSAL, lead))
  })
})
