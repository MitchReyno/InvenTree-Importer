import { assert, describe, test } from 'vitest'
import { conforms } from './index.ts'
import { TEST_IDS } from './testing/ids.ts'

const research = (mode: string, rest: object = {}) => ({ stage: 'research', mode, ...rest })
const images = (mode: string, rest: object = {}) => ({ stage: 'images', mode, ...rest })
const CLEAR = {
  schema_version: 'bench-intake-match-outcome/1',
  lot_id: TEST_IDS.lot,
  revision: '1',
  basis: { kind: 'clear' },
  research: research('full'),
  images: images('full'),
}
const outcome = (change: object = {}) => conforms('MatchOutcome', { ...CLEAR, ...change })

describe('match-outcome', () => {
  test('a settled lot’s stages work in full, on what is missing, or not at all', () => {
    const basis = { kind: 'decision', decision: 'fill_gaps' }

    assert.isTrue(outcome())
    assert.isTrue(outcome({ images: images('waiting') }))
    assert.isTrue(
      outcome({
        basis,
        research: research('gaps', { fields: ['datasheet', 'parameters'] }),
        images: images('stock', { part_image: false }),
      }),
    )
    assert.isTrue(outcome({ basis, research: research('skipped'), images: images('skipped') }))
    assert.isFalse(outcome({ basis: { kind: 'decision', decision: 'merge' } }))
    assert.isFalse(outcome({ basis: { kind: 'decision' } }))
  })

  test('a lot being identified has Research identify it while Images waits', () => {
    const identify = {
      basis: { kind: 'identify' },
      research: research('identify'),
      images: images('waiting'),
    }

    assert.isTrue(outcome(identify))
    assert.isFalse(outcome({ ...identify, research: research('full') }))
    assert.isFalse(outcome({ ...identify, images: images('full') }))
    assert.isFalse(outcome({ ...identify, basis: { kind: 'clear' } }))
  })

  test('a stage works in one mode, and gaps names each field once', () => {
    const mode = (value: object) => conforms('StageMode', value)

    assert.isTrue(mode(research('gaps', { fields: ['datasheet'] })))
    for (const fields of [[], ['datasheet', 'datasheet'], ['image']]) {
      assert.isFalse(mode(research('gaps', { fields })), JSON.stringify(fields))
    }
    assert.isTrue(mode(images('stock', { part_image: true })))
    assert.isFalse(mode(images('stock')))
    // These two hold a stage back, so no session works in them.
    assert.isFalse(mode(research('skipped')))
    assert.isFalse(mode(images('waiting')))
  })

  test('an input seals the outcome it was queued under, or that there was none', () => {
    const sealed = {
      outcome: null,
      mode: research('full'),
      binding: { part_subject_id: null, part_pk: '4', operator: true, draft: 'a'.repeat(64) },
    }

    assert.isTrue(conforms('SealedMatch', sealed))
    assert.isTrue(
      conforms('SealedMatch', { ...sealed, outcome: { revision: '2', basis: { kind: 'clear' } } }),
    )
    assert.isFalse(conforms('SealedMatch', { mode: sealed.mode }))
    assert.isFalse(conforms('SealedMatch', { ...sealed, binding: { operator: true } }))
  })
})
