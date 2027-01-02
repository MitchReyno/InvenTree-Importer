import { assert, describe, test } from 'vitest'
import type { StageProposalDto } from '@invimport/contracts'
import { proposalTitle } from './proposal-title.ts'

const LONG =
  'Loose DIP-14 chip printed HEF4016BP. Type number read from the body; no maker visible.'
const sources = ['source-1']

/** Only the fields the title reads; the contract's other fields don't affect it. */
const proposal = (fields: object) =>
  ({ summary: LONG, sources: [], ...fields }) as unknown as StageProposalDto

const title = (fields: object, lot: string | undefined = 'Packet B') =>
  proposalTitle(proposal(fields), lot)

describe('proposalTitle', () => {
  test('an identity is named by its likeliest candidate, never by the agent’s summary', () => {
    const identity = (candidates: object[]) => ({
      schema_version: 'examine-identity/2',
      candidates,
    })
    const cases: [object[], string][] = [
      [
        [{ mpn: 'HEF4016BP', type: 'switch', confidence: 'high' }, { mpn: 'CD4016' }],
        'Identified HEF4016BP',
      ],
      [[{ mpn: 'HEF4016BP', confidence: 'low' }], 'Suggested HEF4016BP'],
      [[{ type: 'Ceramic capacitor', confidence: 'high' }], 'Identified Ceramic capacitor'],
      [[{ description: 'Red 5 mm LED', confidence: 'high' }], 'Identified Red 5 mm LED'],
      [[{ manufacturer: 'Philips' }], 'Recorded markings for Packet B'],
      [[], 'Recorded markings for Packet B'],
    ]
    for (const [candidates, expected] of cases) {
      assert.strictEqual(title(identity(candidates)), expected)
    }
  })

  test('facts are named by what was found, or by what could not be', () => {
    const facts = (fields: object) => title({ schema_version: 'examine-facts/1', ...fields })
    const unknown = { determined: false, why: 'Not visible' }

    assert.strictEqual(
      facts({
        quantity: { value: '1', sources },
        packaging: { value: { kind: 'loose' } },
        date_code: { value: '8427' },
        condition: unknown,
      }),
      'Recorded quantity, packaging and date code for Packet B',
    )
    assert.strictEqual(facts({ quantity: { value: '1' } }), 'Recorded quantity for Packet B')
    assert.strictEqual(
      facts({ quantity: unknown, condition: unknown }),
      'Couldn’t determine quantity and condition for Packet B',
    )
  })

  test('later steps say what they did', () => {
    const identity = (fields: object) => title({ schema_version: 'research-identity/1', ...fields })

    assert.strictEqual(
      identity({ resolution: 'resolved', mpn: 'BC547B', mpn_evidence: { confidence: 'high' } }),
      'Proposed BC547B',
    )
    assert.strictEqual(identity({ resolution: 'resolved' }), 'Checked the identity for Packet B')
    assert.strictEqual(
      identity({ resolution: 'unresolved', mpn: 'BC547B' }),
      'Couldn’t confirm the identity for Packet B',
    )
    assert.strictEqual(title({ schema_version: 'research/1' }), 'Researched Packet B')
    assert.strictEqual(title({ schema_version: 'images/1' }), 'Chose images for Packet B')
  })

  test('a proposal whose lot is gone still reads as a sentence', () => {
    assert.strictEqual(
      proposalTitle(proposal({ schema_version: 'research/1' })),
      'Researched the Part',
    )
    assert.strictEqual(proposalTitle(proposal({ schema_version: 'images/1' })), 'Chose images')
  })

  test('work kept from before says so, in place of what it holds', () => {
    const kept_from = '20000000-0000-4000-8000-000000000001'
    for (const fields of [
      { schema_version: 'images/1', images: [{}] },
      { schema_version: 'research/1' },
    ]) {
      assert.strictEqual(
        proposalTitle(proposal(fields), 'Packet B', { kept_from }),
        'Reused its earlier work for Packet B',
      )
    }
  })
})
