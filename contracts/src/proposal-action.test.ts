import { assert, describe, test } from 'vitest'
import type { StageProposalDto } from './processing.ts'
import { proposalAction } from './proposal-action.ts'

/** Only the fields the action reads; the contract's other fields don't affect it. */
const action = (fields: object) => proposalAction(fields as StageProposalDto)

describe('proposalAction', () => {
  test('an identity is named by its likeliest candidate, and hedged when unsure', () => {
    const identity = (...candidates: object[]) =>
      action({ schema_version: 'examine-identity/2', candidates })

    assert.deepEqual(identity({ mpn: 'HEF4016BP', type: 'switch' }, { mpn: 'CD4016' }), {
      did: 'identified',
      what: 'HEF4016BP',
      named: true,
    })
    assert.strictEqual(identity({ mpn: 'HEF4016BP', confidence: 'low' }).did, 'suggested')
    assert.strictEqual(identity({ description: 'Red 5 mm LED' }).what, 'Red 5 mm LED')
    assert.deepEqual(identity(), { did: 'recorded', what: 'markings' })
  })

  test('facts are named by what was found, or by what could not be', () => {
    const unknown = { determined: false, why: 'Not visible' }
    const facts = (fields: object) => action({ schema_version: 'examine-facts/1', ...fields })

    assert.deepEqual(facts({ quantity: { value: '1' }, condition: unknown }), {
      did: 'recorded',
      what: 'quantity',
    })
    assert.deepEqual(facts({ quantity: unknown, condition: unknown }), {
      did: 'couldn’t determine',
      what: 'quantity and condition',
    })
  })

  test('later steps say what they did', () => {
    const identity = (fields: object) =>
      action({ schema_version: 'research-identity/1', ...fields })

    assert.deepEqual(identity({ resolution: 'resolved', mpn: 'BC547B' }), {
      did: 'confirmed',
      what: 'BC547B',
      named: true,
    })
    assert.strictEqual(
      identity({ resolution: 'unresolved', mpn: 'BC547B' }).did,
      'couldn’t confirm',
    )
    assert.strictEqual(action({ schema_version: 'research/1' }).what, 'Part details')
    assert.strictEqual(action({ schema_version: 'images/1', images: [{}] }).what, '1 image')
  })
})
