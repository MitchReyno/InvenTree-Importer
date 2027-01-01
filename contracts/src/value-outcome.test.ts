import { assert, describe, test } from 'vitest'
import type { AgentDecisionSettingsDto } from './agents.ts'
import type { LotField } from './lot-fields.ts'
import { valueOutcome, type ValueOutcome } from './value-outcome.ts'

const PROVISIONAL: AgentDecisionSettingsDto = {
  low_confidence: 'provisional',
  important_fields: ['quantity'],
}
const HOLDING: AgentDecisionSettingsDto = {
  low_confidence: 'holding',
  important_fields: ['quantity'],
}
const NOTHING_IMPORTANT: AgentDecisionSettingsDto = {
  low_confidence: 'holding',
  important_fields: [],
}

/** An Examine quantity of 50 at High with one source, changed by `overrides`. */
function field(overrides: Partial<LotField> = {}): LotField {
  return {
    key: 'quantity',
    field: 'quantity',
    step: 'examine',
    proposal_id: '00000000-0000-4000-8000-000000000001',
    value: '50',
    text: '50',
    confidence: 'high',
    sources: 1,
    path: 'examine-facts/1:quantity',
    editable: true,
    determined: true,
    conflict: false,
    alternatives: [],
    asks: true,
    operator: false,
    notImportable: [],
    ...overrides,
  }
}

const undetermined = { value: null, text: '', determined: false, sources: 0 } as const
const identity = (name: 'mpn' | 'manufacturer') =>
  ({ key: name, field: name, value: 'LM317T', text: 'LM317T' }) as const
const research = { step: 'research', asks: false } as const

function outcome(
  value: Partial<LotField>,
  settings = PROVISIONAL,
): Pick<ValueOutcome, 'used' | 'asked'> & Partial<ValueOutcome> {
  return valueOutcome(field(value), settings)
}

describe('rule 1: the operator gave the field', () => {
  test.each([
    ['a High value', {}],
    ['a Low value', { confidence: 'low' as const }],
    ['a field Examine could not determine', undetermined],
    ['a value that cannot be imported as given', { notImportable: ['unsearched' as const] }],
    ['a value only shown', { shownOnly: 'identity_incomplete' as const }],
    ['a value whose level can’t be found', { confidence: undefined, sources: 0 }],
  ])('takes precedence over %s and ends its question', (_name, value) => {
    for (const settings of [PROVISIONAL, HOLDING]) {
      assert.deepEqual(outcome({ ...value, operator: true }, settings), {
        used: 'accepted',
        from: 'operator',
        reasons: [],
        asked: false,
      })
    }
  })
})

describe('rule 2: values no operator action can import', () => {
  test.each([
    'no_import_target',
    'agent_tag',
    'gap_fill_unconfirmed',
    'identity_incomplete',
    'existing_part',
  ] as const)('a %s value is shown at any level', (shownOnly) => {
    for (const confidence of ['high', 'medium', 'low'] as const) {
      const result = outcome({ shownOnly, confidence, ...research }, HOLDING)
      assert.strictEqual(result.used, 'shown', confidence)
      assert.strictEqual(result.holds, undefined)
    }
  })

  test('a blank identity once Match settled is blank, and still asked', () => {
    const result = outcome({
      ...identity('mpn'),
      ...undetermined,
      shownOnly: 'identity_incomplete',
    })
    assert.strictEqual(result.used, 'blank')
    assert.isTrue(result.asked)
  })

  test('an MPN whose manufacturer is blank is shown, not held or provisional, at every level', () => {
    for (const confidence of ['high', 'medium', 'low'] as const) {
      for (const step of ['examine', 'research'] as const) {
        const result = outcome(
          {
            ...identity('mpn'),
            confidence,
            step,
            asks: step === 'examine',
            shownOnly: 'identity_incomplete',
            notImportable: ['unsearched'],
          },
          HOLDING,
        )
        assert.strictEqual(result.used, 'shown', `${step} ${confidence}`)
        assert.strictEqual(result.asked, step === 'examine' && confidence === 'low')
      }
    }
  })
})

describe('rule 3: Examine could not determine the field', () => {
  test('an important field is held, and an identity holds later stages as well as approval', () => {
    assert.deepEqual(outcome(undetermined), {
      used: 'held',
      from: 'agent',
      reasons: [],
      holds: { stages: false, approval: true },
      asked: true,
    })
    const mpn = outcome({ ...identity('mpn'), ...undetermined }, NOTHING_IMPORTANT)
    assert.strictEqual(mpn.used, 'held')
    assert.deepEqual(mpn.holds, { stages: true, approval: true })
  })

  test('a field that is not important is blank, and still asked', () => {
    const result = outcome({ ...undetermined, key: 'condition', field: 'condition' })
    assert.strictEqual(result.used, 'blank')
    assert.isTrue(result.asked)
    assert.strictEqual(outcome(undetermined, NOTHING_IMPORTANT).used, 'blank')
  })
})

describe('rule 4: a Low value under the hold setting', () => {
  test('is held when its field asks and is important', () => {
    const result = outcome({ confidence: 'low' }, HOLDING)
    assert.strictEqual(result.used, 'held')
    assert.deepEqual(result.holds, { stages: false, approval: true })
    assert.isTrue(result.asked)
    assert.deepEqual(outcome({ ...identity('manufacturer'), confidence: 'low' }, HOLDING).holds, {
      stages: true,
      approval: true,
    })
  })

  test('is provisional under the default setting, and asked', () => {
    assert.deepEqual(outcome({ confidence: 'low' }), {
      used: 'provisional',
      from: 'agent',
      reasons: ['low'],
      asked: true,
    })
  })

  test('holds only a Low value: a Medium one stays provisional', () => {
    const result = outcome({ confidence: 'medium' }, HOLDING)
    assert.strictEqual(result.used, 'provisional')
    assert.isFalse(result.asked)
  })

  test('is provisional when its field is not important or does not ask', () => {
    assert.strictEqual(outcome({ confidence: 'low' }, NOTHING_IMPORTANT).used, 'provisional')
    const parameter = outcome({ confidence: 'low', field: 'parameter', ...research }, HOLDING)
    assert.strictEqual(parameter.used, 'provisional')
    assert.isFalse(parameter.asked)
  })
})

describe('rule 5: provisional, with each reason that applies', () => {
  test.each([
    ['Medium', { confidence: 'medium' as const }, ['medium']],
    ['a conflict', { conflict: true }, ['conflict']],
    ['High with no sources on an important field', { sources: 0 }, ['no_sources']],
    [
      'no level to be found',
      { ...identity('mpn'), ...research, confidence: undefined, sources: 0 },
      ['no_sources'],
    ],
    ['a value the edit refuses', { notImportable: ['edit_refuses' as const] }, ['edit_refuses']],
    [
      'an unsearched MPN',
      { ...identity('mpn'), notImportable: ['unsearched' as const] },
      ['unsearched'],
    ],
    ['a shared draft Part', { notImportable: ['shared_draft' as const] }, ['shared_draft']],
    [
      'several at once',
      { confidence: 'medium' as const, conflict: true, notImportable: ['unsearched' as const] },
      ['unsearched', 'medium', 'conflict'],
    ],
  ])('%s', (_name, value, reasons) => {
    const result = outcome(value)
    assert.strictEqual(result.used, 'provisional')
    assert.deepEqual(result.reasons, reasons)
    assert.isFalse(result.asked)
  })

  test('High with no sources is accepted on a field that is not important', () => {
    assert.strictEqual(outcome({ sources: 0 }, NOTHING_IMPORTANT).used, 'accepted')
    assert.strictEqual(outcome({ sources: 0, field: 'description', ...research }).used, 'accepted')
  })

  test('a Low value that cannot be imported as given and is held stays held', () => {
    const result = outcome({ confidence: 'low', notImportable: ['edit_refuses'] }, HOLDING)
    assert.strictEqual(result.used, 'held')
  })
})

describe('rule 6: anything else is accepted', () => {
  test('a High value with sources and no conflict, from either stage', () => {
    assert.deepEqual(outcome({}), { used: 'accepted', from: 'agent', reasons: [], asked: false })
    assert.strictEqual(outcome({ field: 'name', ...research }).used, 'accepted')
  })
})

describe('asked', () => {
  test('only a doubtful field that asks, before the operator gives it', () => {
    assert.isTrue(outcome({ confidence: 'low' }).asked)
    assert.isTrue(outcome(undetermined).asked)
    assert.isFalse(outcome({ confidence: 'medium' }).asked)
    assert.isFalse(outcome({ confidence: 'low', ...research }).asked)
    assert.isFalse(outcome({ confidence: 'low', operator: true }).asked)
  })
})
