import { assert, describe, expect, test } from 'vitest'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { everyEffectPlan, id, supportedState } from '#test/support/effects-run-plan.ts'
import { settledStates, UNSENT } from '#test/support/record-files.ts'
import { outcomesDigest, resolvedPk, stateOf, stepOutcome, writtenRecords } from './outcomes.ts'
import { recordFileTargets, targetKey } from './targets.ts'

const { plan, keys } = everyEffectPlan()

describe('outcomes', () => {
  const written = (changed: Record<string, Partial<SupportedState>>) =>
    writtenRecords(plan, settledStates(plan, changed)).map(targetKey)

  const digestOf = (key: string, changed: Record<string, Partial<SupportedState>> = {}) => {
    const record = recordFileTargets(plan).find((item) =>
      item.steps.some((step) => step.operationKey === key),
    )!
    return outcomesDigest(record, settledStates(plan, changed)).toString('hex')
  }

  test('every way a settled step can end has its own outcome', () => {
    const cases: [Partial<SupportedState>, unknown][] = [
      [
        { certainty: 'confirmed', remotePks: ['7'] },
        { outcome: 'written', pk: '7' },
      ],
      [
        { certainty: 'confirmed', remotePks: ['7'], foundDone: true },
        { outcome: 'already_done', pk: '7' },
      ],
      [
        { rejected: true, refusedFields: ['units', 'name'] },
        { outcome: 'refused', fields: ['name', 'units'] },
      ],
      [
        { certainty: 'unknown', conflict: 'create_not_made' },
        { outcome: 'not_made', said_by: 'operator' },
      ],
      [
        { certainty: 'unknown', conflict: 'record_kept_as_found', remotePks: ['9'] },
        { outcome: 'kept_as_found', pk: '9' },
      ],
      [{ conflict: 'image_present' }, { outcome: 'stopped', reason: 'image_present' }],
      // The tags were sent and their reply lost, then a read found others.
      [
        { conflict: 'tags_conflict', createIntentId: id(5) },
        { outcome: 'stopped', reason: 'tags_conflict', may_have_been_sent: true },
      ],
      [UNSENT, { outcome: 'not_sent' }],
    ]
    for (const [fields, outcome] of cases) {
      assert.deepEqual(stepOutcome(supportedState(fields)), outcome)
    }
  })

  test('an unknown step has no outcome, so no file can tell of it', () => {
    expect(() => stepOutcome(supportedState({ certainty: 'unknown' }))).toThrow(
      'record_file_step_unsettled',
    )
    expect(() => stepOutcome(supportedState({ certainty: 'confirmed' }))).toThrow(
      'record_file_step_unattributed',
    )
    expect(() => stateOf(new Map(), 'missing')).toThrow('record_file_state_missing')
  })

  test('only a record the round wrote to gets a file', () => {
    const existing = `part:144`
    assert.include(written({}), existing)
    const nothing = Object.fromEntries(
      [keys.existingImage, keys.datasheetFill, keys.parameterFill].map((key) => [key, UNSENT]),
    )
    assert.notInclude(written(nothing), existing)
  })

  test('a record kept as found, or that InvenTree says is deleted, gets none', () => {
    const stock = `stockitem:step:${keys.createdStock}`
    const part = `part:step:${keys.createPart}`
    assert.includeMembers(written({}), [stock, part])

    const kept = { conflict: 'record_kept_as_found', certainty: 'unknown' } as const
    assert.notInclude(written({ [keys.createdStock]: kept }), stock)
    assert.notInclude(written({ [keys.createPart]: { recordDeleted: true } }), part)
    assert.notInclude(written({ [keys.existingImage]: { parentDeleted: true } }), 'part:144')
  })

  test('a file its Part held and lost says nothing of the Part itself', () => {
    const attachment = { [keys.createdAttachment]: { recordDeleted: true } }
    assert.include(written(attachment), `part:step:${keys.createPart}`)
  })

  test('only a change to a record’s own steps is due another file', () => {
    const before = digestOf(keys.createPart)

    assert.notStrictEqual(digestOf(keys.createPart, { [keys.parameter]: UNSENT }), before)
    assert.notStrictEqual(
      digestOf(keys.createPart, { [keys.parameter]: { remotePks: ['5'] } }),
      before,
    )
    assert.strictEqual(digestOf(keys.createPart, { [keys.createdStock]: UNSENT }), before)
    assert.strictEqual(
      digestOf(keys.createPart, { [keys.createPart]: { recordDeleted: true } }),
      before,
    )
    const unsent = digestOf(keys.createPart, { [keys.parameter]: UNSENT })
    const since = { ...UNSENT, targetDeleted: true }
    assert.strictEqual(digestOf(keys.createPart, { [keys.parameter]: since }), unsent)
  })

  test('a record a step never made has no ID', () => {
    const states = settledStates(plan, { [keys.createPart]: UNSENT })
    assert.isNull(resolvedPk({ operationKey: keys.createPart }, states))
    assert.strictEqual(resolvedPk({ pk: '4' }, states), '4')
  })
})
