import { assert, describe, test } from 'vitest'
import type { StageProposalDto } from './processing.ts'
import { proposalAction } from './proposal-action.ts'

/** Only the fields the action reads; the contract's other fields don't affect it. */
const action = (fields: object) => proposalAction(fields as StageProposalDto)

describe('proposalAction', () => {
  test('an identity is named by its likeliest candidate, and hedged when unsure', () => {
    const identity = (...candidates: object[]) =>
      action({ schema_version: 'examine-identity/2', candidates })

    assert.deepEqual(
      identity(
        { mpn: 'HEF4016BP', type: 'switch', confidence: 'high' },
        { mpn: 'CD4016', confidence: 'low' },
      ),
      {
        did: 'identified',
        what: 'HEF4016BP',
        named: true,
      },
    )
    assert.strictEqual(identity({ mpn: 'HEF4016BP', confidence: 'low' }).did, 'suggested')
    assert.strictEqual(identity({ mpn: 'HEF4016BP', confidence: 'medium' }).did, 'suggested')
    assert.strictEqual(
      identity({ description: 'Red 5 mm LED', confidence: 'high' }).what,
      'Red 5 mm LED',
    )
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

  test('research proposes details only when it gives the Part some', () => {
    const research = (fields: object) => action({ schema_version: 'research/1', ...fields })
    const gap = { config_gaps: [{}] }

    assert.strictEqual(research({ ...gap, parameters: [{}] }).what, 'Part details')
    assert.strictEqual(research({ datasheet: {} }).what, 'Part details')
    assert.strictEqual(research(gap).did, 'reported')
    assert.strictEqual(research({ conflicts: [{}], notes: [{}] }).what, 'conflicting values')
    assert.deepEqual(research({ tags: [{}] }), { did: 'suggested', what: 'tags' })
    assert.deepEqual(research({ match_notes: [{}] }), { did: 'recorded', what: 'notes' })
    assert.deepEqual(research({ notes: [{}] }), { did: 'recorded', what: 'notes' })
    assert.strictEqual(research({}).what, 'no Part details')
  })

  test('an MPN is confirmed only when its source was read plainly', () => {
    const identity = (fields: object) =>
      action({ schema_version: 'research-identity/1', ...fields })
    const mpn = (confidence: string) =>
      identity({ resolution: 'resolved', mpn: 'BC547B', mpn_evidence: { confidence } })

    assert.deepEqual(mpn('high'), { did: 'confirmed', what: 'BC547B', named: true })
    assert.strictEqual(mpn('medium').did, 'suggested')
    assert.strictEqual(mpn('low').did, 'suggested')
    assert.strictEqual(identity({ resolution: 'resolved' }).did, 'checked')
    assert.strictEqual(identity({ resolution: 'unresolved' }).did, 'couldn’t confirm')
  })

  test('images are counted', () => {
    assert.strictEqual(action({ schema_version: 'images/1', images: [{}] }).what, '1 image')
  })

  test('an output carried over is earlier work, whatever it holds', () => {
    const images = { schema_version: 'images/1', images: [{}] } as unknown as StageProposalDto
    const kept_from = '20000000-0000-4000-8000-000000000001'

    assert.strictEqual(proposalAction(images, { kept_from }).did, 'kept')
    assert.strictEqual(proposalAction(images, { kept_from, patched_fields: [] }).did, 'kept')
    assert.strictEqual(
      proposalAction(images, { kept_from, patched_fields: ['images'] }).did,
      'updated',
    )
  })
})
